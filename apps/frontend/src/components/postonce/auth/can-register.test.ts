import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { invitationOnly, registrationOpen } from './can-register';
import { INVITE_KEPT, INVITE_STRIP_SCRIPT } from './invitation-code.script';

const root = join(__dirname, '../../../../../..');

describe('Sign-up link follows the server (D-095)', () => {
  it('D-095 with registration closed the login page offers no sign-up link', async () => {
    const ask = vi.fn(async () => ({ register: false }));
    expect(await registrationOpen({ DISABLE_REGISTRATION: 'true' }, ask)).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('D-095 the server can still open it (the first account), and the link shows then', async () => {
    expect(await registrationOpen({ DISABLE_REGISTRATION: 'true' }, async () => ({ register: true }))).toBe(true);
  });

  it('D-095 with registration not disabled the link shows and the server is not asked', async () => {
    const ask = vi.fn();
    expect(await registrationOpen({}, ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('D-156 where nginx holds the lock it refuses sign-up unless POSTONCE_OPEN_REGISTRATION is true, so no page offers it', async () => {
    const ask = vi.fn(async () => ({ register: true }));
    expect(await registrationOpen({ POSTONCE_REGISTRATION_LOCK: 'nginx' }, ask)).toBe(false);
    expect(await registrationOpen({ POSTONCE_REGISTRATION_LOCK: 'nginx', DISABLE_REGISTRATION: 'false' }, ask)).toBe(false);
    expect(await registrationOpen({ POSTONCE_REGISTRATION_LOCK: 'nginx', DISABLE_REGISTRATION: 'true' }, ask)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('D-156 with the nginx lock open, the app decides as before', async () => {
    // D-197: with the site able to send email; without, the server is asked
    const open = { POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true', EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'made-up', EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test' };
    expect(await registrationOpen(open, async () => ({ register: false }))).toBe(true);
    expect(await registrationOpen({ POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true' }, async () => ({ register: false }))).toBe(false);
    expect(await registrationOpen({ ...open, DISABLE_REGISTRATION: 'true' }, async () => ({ register: false }))).toBe(false);
    expect(await registrationOpen({ ...open, DISABLE_REGISTRATION: 'true' }, async () => ({ register: true }))).toBe(true);
  });

  it('D-095 when the server cannot be asked, the link is hidden rather than leading to a closed page', async () => {
    expect(await registrationOpen({ DISABLE_REGISTRATION: 'true' }, async () => { throw new Error('down'); })).toBe(false);
  });
});

describe('D-192 /auth shows the sign-up form to invited people only when an invitation can work', () => {
  const list = { DISABLE_REGISTRATION: 'true', POSTONCE_INVITED_EMAILS: 'ada@example.com' };

  it('D-192 no list, no form', () => {
    expect(invitationOnly({ DISABLE_REGISTRATION: 'true' })).toBe(false);
    expect(invitationOnly({ DISABLE_REGISTRATION: 'true', POSTONCE_INVITED_EMAILS: ' ' })).toBe(false);
  });

  it('D-192 a list while nginx still refuses sign-up shows no form, since it would end in a 403', () => {
    expect(invitationOnly({ ...list, POSTONCE_REGISTRATION_LOCK: 'nginx' })).toBe(false);
  });

  it('D-192 a list with nginx open shows the form', () => {
    const mail = { EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'made-up', EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test' };
    expect(invitationOnly({ ...list, ...mail, POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true' })).toBe(true);
    expect(invitationOnly(list)).toBe(false);
    // D-197: and only while the site can send email
    expect(invitationOnly({ ...list, POSTONCE_OPEN_REGISTRATION: 'true' })).toBe(false);
    expect(invitationOnly({ ...list, POSTONCE_OPEN_REGISTRATION: 'true', ...mail })).toBe(true);
  });

  it('D-192 the home and login pages still say sign-up is closed', async () => {
    const env = { ...list, POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true' };
    expect(await registrationOpen(env, async () => ({ register: false }))).toBe(false);
  });
});

describe('D-196 the invitation code in the page', () => {
  it('D-196 only a well-formed code after "#invite=" is taken', async () => {
    const { codeFromHash } = await import('./invitation-code');
    const code = 'A'.repeat(43);
    expect(codeFromHash(`#invite=${code}`)).toBe(code);
    expect(codeFromHash('')).toBeNull();
    expect(codeFromHash('#other=1')).toBeNull();
    expect(codeFromHash('#invite=short')).toBeNull();
    expect(codeFromHash(`#invite=${code}&x=<script>`)).toBeNull();
  });
});

describe('D-196 no script on the page sees the invitation code in the address', () => {
  const run = (hash: string) => {
    const stored: Record<string, string> = {};
    const replaced: string[] = [];
    const location = { hash, pathname: '/auth', search: '' };
    const history = { replaceState: (_: unknown, __: string, to: string) => { replaced.push(to); location.hash = ''; } };
    const sessionStorage = { setItem: (key: string, value: string) => { stored[key] = value; } };
    new Function('location', 'history', 'sessionStorage', INVITE_STRIP_SCRIPT)(location, history, sessionStorage);
    return { stored, replaced, hash: location.hash };
  };

  it('D-196 the script keeps the code for the tab and takes it out of the address', () => {
    const code = 'A'.repeat(43);
    expect(run(`#invite=${code}`)).toEqual({ stored: { [INVITE_KEPT]: code }, replaced: ['/auth'], hash: '' });
    // something that is not a code is taken out too, and not kept
    expect(run('#invite=<script>')).toEqual({ stored: {}, replaced: ['/auth'], hash: '' });
    // any other fragment is left alone
    expect(run('#pricing')).toEqual({ stored: {}, replaced: [], hash: '#pricing' });
  });

  it('D-196 Next runs it before the app starts, and every analytics script on the page is loaded by the started app', () => {
    const layout = readFileSync(join(root, 'apps/frontend/src/app/(app)/layout.tsx'), 'utf8');
    const head = layout.slice(layout.indexOf('<head>'), layout.indexOf('</head>'));
    expect(head).toMatch(/<Script\s+id="postonce-invitation-code"\s+strategy="beforeInteractive"\s+dangerouslySetInnerHTML=\{\{ __html: INVITE_STRIP_SCRIPT \}\}/);
    // it is the only script that runs before the app starts
    expect(layout.match(/beforeInteractive/g)).toHaveLength(1);
    expect(layout).not.toMatch(/<script/);
    // datafast, the one other script in the layout itself, waits for the started app
    expect(head.slice(head.indexOf('datafa.st') - 400, head.indexOf('datafa.st') + 200)).toContain('strategy="afterInteractive"');
    // Next's own start-up: the scripts first, then the app
    const bootstrap = readFileSync(require.resolve('next/dist/client/app-bootstrap.js', { paths: [join(root, 'apps/frontend')] }), 'utf8');
    expect(bootstrap).toMatch(/loadScriptsInSequence\(self\.__next_s, \(\)=>\{[\s\S]*hydrate\(\);/);
    // nothing else in the frontend asks to run before the app starts, and no page writes a script tag by hand
    const files = (readdirSync(join(root, 'apps/frontend/src'), { recursive: true }) as string[]).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f));
    const early = files.filter((f) => readFileSync(join(root, 'apps/frontend/src', f), 'utf8').includes('beforeInteractive'));
    expect(early).toEqual(['app/(app)/layout.tsx']);
    const byHand = files.filter((f) => /<script[\s>]/.test(readFileSync(join(root, 'apps/frontend/src', f), 'utf8')));
    expect(byHand.filter((f) => !f.includes('json-ld') && !f.startsWith('components/postonce/'))).toEqual([]);
    // an inline script is allowed: the only policy the app sends is about framing
    const config = readFileSync(join(root, 'apps/frontend/next.config.js'), 'utf8');
    expect(config).not.toContain('script-src');
  });
});
