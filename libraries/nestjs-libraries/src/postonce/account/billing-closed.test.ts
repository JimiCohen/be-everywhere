import { Test } from '@nestjs/testing';
import type { INestApplication, Type } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const root = process.cwd();
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const files = (folder: string): string[] =>
  readdirSync(join(root, folder), { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${folder}/${f.name}`) : /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) ? [`${folder}/${f.name}`] : []));

describe('D-225 nobody can see a Postiz price or pay here, whatever the settings say', () => {
  let routes: string[];
  let server: INestApplication;
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://made-up@127.0.0.1:1/none');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_made_up');
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk_test_made_up');
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/backend/api/api.module';
    const { ApiModule } = await import(/* @vite-ignore */ file);
    const controllers = Reflect.getMetadata('controllers', ApiModule) as (Type<unknown> & { prototype: object })[];
    // the real controllers behind a real server, with empty stand-ins for everything they use
    server = (await Test.createTestingModule({ imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])], controllers }).useMocker(() => ({})).compile()).createNestApplication({ logger: false });
    await server.listen(0, '127.0.0.1');
    routes = controllers.flatMap((c) => {
      const base = String(Reflect.getMetadata('path', c));
      return Object.getOwnPropertyNames(c.prototype).flatMap((name) => {
        const path = Reflect.getMetadata('path', (c.prototype as Record<string, object>)[name] ?? {});
        return path === undefined ? [] : [`${base}/${path}`.replace(/\/+/g, '/')];
      });
    });
    vi.unstubAllEnvs();
  }, 120000);

  it('D-225 the server has no address that shows a plan, starts a checkout or takes a payment message', () => {
    expect(routes).toContain('/user/delete-account');
    expect(routes.filter((r) => /^\/(billing|stripe|payment)\b|tiers/.test(r))).toEqual([]);
  });

  afterAll(() => server?.close());

  it('D-225 a server that starts with a Stripe key answers "no such address" to all of them', async () => {
    const ask = async (method: string, path: string) => {
      const res = await fetch(`${await server.getUrl()}${path}`, { method });
      return [res.status, (await res.json().catch(() => null))?.message];
    };
    // the server is up and knows its own addresses: this one is there, whatever it answers to a stranger
    expect((await ask('GET', '/user/self'))[1]).not.toMatch(/^Cannot GET/);
    for (const [method, path] of [
      ['GET', '/billing'], ['POST', '/billing/subscribe'], ['POST', '/billing/embedded'], ['GET', '/billing/portal'], ['POST', '/billing/finish-trial'], ['GET', '/billing/check/x'],
      ['POST', '/billing/prorate'], ['POST', '/billing/lifetime'], ['POST', '/stripe'], ['POST', '/payment/stripe'], ['POST', '/payment/revenuecat'], ['GET', '/user/subscription/tiers'],
    ]) {
      expect(await ask(method, path), `${method} ${path}`).toEqual([404, `Cannot ${method} ${path}`]);
    }
  });

  it('D-225 both billing pages answer "not found"', () => {
    for (const page of ['billing/page.tsx', 'billing/lifetime/page.tsx']) {
      const text = read(`apps/frontend/src/app/(app)/(site)/${page}`);
      expect(text).toContain('notFound()');
      expect(text).not.toContain('components/billing');
    }
  });

  it('D-225 no key switches billing on in the app', () => {
    const layouts = files('apps/frontend/src/app').filter((f) => read(f).includes('billingEnabled='));
    expect(layouts).toHaveLength(3);
    for (const f of layouts) expect(read(f)).toContain('billingEnabled={false}');
  });

  it('D-225 what can show a price or a card field is only reached from the closed pages, or where billing is on', () => {
    const users = files('apps/frontend/src').filter((f) => !f.includes('/components/billing/') && /components\/billing\//.test(read(f)));
    expect(users.map((f) => f.split('/').pop()).sort()).toEqual(['billing.after.tsx', 'invoices.component.tsx', 'layout.component.tsx']);
    // nothing opens this one
    expect(files('apps/frontend/src').filter((f) => /new-layout\/billing\.after/.test(read(f)))).toEqual([]);
    expect(read('apps/frontend/src/components/new-layout/layout.component.tsx')).toMatch(/billingEnabled \? \(\s*<FirstBillingComponent \/>/);
    expect(read('apps/frontend/src/components/layout/invoices.component.tsx')).toContain('if (!billingEnabled ||');
  });

  it('D-225 a refusal says what is not possible and offers no billing page', () => {
    const text = read('apps/frontend/src/components/layout/layout.context.tsx');
    expect(text).not.toContain("'/billing");
    expect(text).not.toMatch(/Payment Required|pay now|Move to billing/);
  });
});
