import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));

import { emailReady } from './email-ready';
import { NoPasswordReset } from './no-reset';

const root = resolve(__dirname, '../../../../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8');
// every service's own settings too (D-197)
const ready = {
  EMAIL_PROVIDER: 'resend', EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'made-up',
  EMAIL_HOST: 'h', EMAIL_PORT: '1', EMAIL_SECURE: 'true', EMAIL_USER: 'u', EMAIL_PASS: 'made-up', SES_REGION: 'r',
};

describe('D-160 the password page never says an email was sent when none can be', () => {
  it('D-160 email counts as ready only with a known service and both sender settings', () => {
    expect(emailReady(ready)).toBe(true);
    expect(emailReady({})).toBe(false);
    expect(emailReady({ ...ready, EMAIL_PROVIDER: 'something-else' })).toBe(false);
    expect(emailReady({ ...ready, EMAIL_FROM_ADDRESS: undefined })).toBe(false);
    expect(emailReady({ ...ready, EMAIL_FROM_NAME: '' })).toBe(false);
  });

  it('D-160 it knows the same services as the backend', () => {
    const backend = file('libraries/nestjs-libraries/src/services/email.service.ts');
    const known = [...backend.matchAll(/case '([a-z]+)':/g)].map(([, name]) => name);
    expect(known.length).toBeGreaterThan(0);
    for (const EMAIL_PROVIDER of known) expect(emailReady({ ...ready, EMAIL_PROVIDER })).toBe(true);
  });

  it('D-160 without email the page says so and offers the way back, and no form', () => {
    const html = renderToStaticMarkup(<NoPasswordReset />);
    expect(html).toMatch(/cannot send email yet/);
    expect(html).toContain('href="/auth/login"');
    expect(html).not.toMatch(/<form|<input/);
    expect(file('apps/frontend/src/app/(app)/auth/forgot/page.tsx')).toContain('emailReady(process.env) ? <Forgot /> : <NoPasswordReset />');
  });
});
