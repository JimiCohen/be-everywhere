import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'child_process';
import { format } from 'util';
import { readFileSync } from 'fs';
import { join } from 'path';
import jwt from 'jsonwebtoken';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { MAIL_SERVICES, mailMissing, mailReady } from './mail-ready';
import { invitationPasses } from './invitations';
import { passwordResetLink, printResetLink, RESET_LINK_MINUTES } from './reset-link';
import { printInvitationLinks } from './invitation-link';

const root = join(__dirname, '../../../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const SECRET = 'made-up-test-secret';
const sign = (value: object, options: { expiresIn: number }) => jwt.sign(value, SECRET, options as never);
const mail = { EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'made-up', EMAIL_FROM_ADDRESS: 'hello@example.test', EMAIL_FROM_NAME: 'Test' };

describe('D-197 nobody is locked out: a forgotten password can be reset by email', () => {
  it('D-197 the site can send email only with a known service, that service’s own settings and a sender', () => {
    expect(mailReady(mail)).toBe(true);
    expect(mailMissing({})).toEqual(['EMAIL_PROVIDER']);
    expect(mailMissing({ ...mail, EMAIL_PROVIDER: 'something-else' })).toEqual(['EMAIL_PROVIDER']);
    expect(mailMissing({ ...mail, RESEND_API_KEY: '' })).toEqual(['RESEND_API_KEY']);
    expect(mailMissing({ ...mail, EMAIL_FROM_ADDRESS: undefined, EMAIL_FROM_NAME: undefined })).toEqual(['EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME']);
  });

  it('D-197 the services are the backend’s own, and each setting it needs is one its provider reads', () => {
    const service = read('libraries/nestjs-libraries/src/services/email.service.ts');
    for (const [name, needs] of Object.entries(MAIL_SERVICES)) {
      expect(service, name).toContain(`case '${name}':`);
      const file = { resend: 'resend.provider.ts', nodemailer: 'node.mailer.provider.ts', ses: 'ses.provider.ts' }[name]!;
      const provider = read(`libraries/nestjs-libraries/src/emails/${file}`);
      const all = needs({ EMAIL_USER: 'u', SES_ACCESS_KEY: 'k' });
      // AWS_REGION is read by the AWS library itself, not by our file
      for (const key of all.flat().filter((key) => key !== 'AWS_REGION')) expect(provider, `${name} ${key}`).toContain(key);
    }
    expect(service.match(/case '/g)).toHaveLength(Object.keys(MAIL_SERVICES).length);
  });

  it('D-197 a mail setup that sends is not called missing: a mail server on defaults, SES with AWS’s own region', () => {
    const sender = { EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test' };
    expect(mailReady({ ...sender, EMAIL_PROVIDER: 'nodemailer', EMAIL_HOST: 'mail.example.test' })).toBe(true);
    expect(mailMissing({ ...sender, EMAIL_PROVIDER: 'nodemailer' })).toEqual(['EMAIL_HOST']);
    expect(mailMissing({ ...sender, EMAIL_PROVIDER: 'nodemailer', EMAIL_HOST: 'h', EMAIL_USER: 'u' })).toEqual(['EMAIL_PASS']);
    expect(mailReady({ ...sender, EMAIL_PROVIDER: 'ses', AWS_REGION: 'r' })).toBe(true);
    expect(mailReady({ ...sender, EMAIL_PROVIDER: 'ses', SES_REGION: 'r' })).toBe(true);
    expect(mailMissing({ ...sender, EMAIL_PROVIDER: 'ses' })).toEqual(['SES_REGION']);
    expect(mailMissing({ ...sender, EMAIL_PROVIDER: 'ses', SES_REGION: 'r', SES_ACCESS_KEY: 'made-up' })).toEqual(['SES_SECRET_ACCESS_KEY']);
  });

  it('D-197 the page and the server use one rule', () => {
    expect(read('apps/frontend/src/components/postonce/auth/email-ready.ts')).toContain('export const emailReady = mailReady;');
  });

  it('D-197 the link opens the reset page, names one account, and works for 20 minutes', () => {
    const now = new Date('2027-01-15T09:00:00Z');
    vi.useFakeTimers({ now });
    const link = passwordResetLink('user_1', sign, { FRONTEND_URL: 'https://site.test/' }, now);
    vi.useRealTimers();
    expect(link.startsWith('https://site.test/auth/forgot/')).toBe(true);
    const token = link.split('/auth/forgot/')[1];
    const said = jwt.verify(token, SECRET, { clockTimestamp: now.getTime() / 1000 }) as { id: string; type: string; expires: string; exp: number; iat: number };
    expect(said).toMatchObject({ id: 'user_1', type: 'forgot', expires: '2027-01-15T09:20:00.000Z' });
    expect(said.exp - said.iat).toBe(RESET_LINK_MINUTES * 60);
    expect(() => jwt.verify(token, SECRET, { clockTimestamp: now.getTime() / 1000 + RESET_LINK_MINUTES * 60 + 1 })).toThrow();
  });

  it('D-197 the email carries that same link, only for an account that signs in with a password', () => {
    const auth = read('apps/backend/src/services/auth/auth.service.ts');
    const forgot = auth.slice(auth.indexOf('async forgot('), auth.indexOf('async forgotReturn('));
    expect(forgot).toContain('const resetLink = passwordResetLink(');
    expect(forgot).toContain('href="${resetLink}"');
    expect(forgot).toContain('user.providerName !== Provider.LOCAL');
  });
});

describe('D-197 half the mail settings are no email at all', () => {
  let EmailService: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/nestjs-libraries/services/email.service';
    ({ EmailService } = await import(/* @vite-ignore */ file));
  }, 120000);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const sender = (env: Record<string, string>) => {
    for (const key of ['EMAIL_PROVIDER', 'RESEND_API_KEY', 'EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME']) vi.stubEnv(key, env[key] ?? '');
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const service = new EmailService({});
    const sendEmail = vi.fn(async (...message: string[]) => message.length);
    service.emailService.sendEmail = sendEmail;
    return { service, sendEmail, said };
  };
  const LINK = 'https://site.test/auth/forgot/a-made-up-token';

  it.each([
    ['a sender and no service', { EMAIL_FROM_ADDRESS: mail.EMAIL_FROM_ADDRESS, EMAIL_FROM_NAME: mail.EMAIL_FROM_NAME }],
    ['a service and a sender without its key', { ...mail, RESEND_API_KEY: '' }],
    ['a service with its key and no sender', { EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'made-up' }],
    ['a service this site does not know', { ...mail, EMAIL_PROVIDER: 'something-else' }],
  ])('D-197 with %s nothing is sent, the link reaches no log, and no account waits for an email', async (_, env) => {
    const { service, sendEmail, said } = sender(env);
    expect(service.hasProvider()).toBe(false);
    await service.sendEmailSync('ada@example.test', 'Reset your password', `<a href="${LINK}">here</a>`);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(said.mock.calls)).not.toContain('a-made-up-token');
  });

  it('D-197 with all of them the email is sent', async () => {
    const { service, sendEmail } = sender(mail);
    expect(service.hasProvider()).toBe(true);
    await service.sendEmailSync('ada@example.test', 'Reset your password', `<a href="${LINK}">here</a>`);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][2]).toContain(LINK);
  });
});

describe('D-197 the link through the server that accepts it', () => {
  let AuthService: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/backend/services/auth/auth.service';
    ({ AuthService } = await import(/* @vite-ignore */ file));
  }, 120000);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const server = (sessionsValidAfter: Date | null = null) => {
    vi.stubEnv('JWT_SECRET', SECRET);
    const users = { getUserById: vi.fn(async () => ({ id: 'user_1', sessionsValidAfter })), updatePassword: vi.fn(async () => ({ id: 'user_1' })) };
    return { auth: new AuthService(users, {}, {}, {}, {}), users };
  };
  const tokenOf = (link: string) => link.split('/auth/forgot/')[1];

  it('D-197 a fresh link sets the new password of the account it names', async () => {
    const { auth, users } = server();
    const token = tokenOf(passwordResetLink('user_1', sign, { FRONTEND_URL: 'https://site.test' }));
    expect(await auth.forgotReturn({ token, password: 'a-new-password', repeatPassword: 'a-new-password' })).toEqual({ id: 'user_1' });
    expect(users.updatePassword).toHaveBeenCalledWith('user_1', 'a-new-password');
  });

  it('D-197 asking for a reset emails that link to a password account, and nothing to any other', async () => {
    vi.stubEnv('JWT_SECRET', SECRET);
    vi.stubEnv('FRONTEND_URL', 'https://site.test');
    // D-199: the count of reset emails per address needs a counter
    const cache = ioRedis as unknown as Record<string, unknown>;
    cache.incr = async () => 1;
    cache.expire = async () => 1;
    const sendEmailSync = vi.fn(async () => undefined);
    const users = (user: unknown) => ({ getUserByEmail: async () => user });
    await new AuthService(users({ id: 'user_1', email: 'ada@example.test', providerName: 'LOCAL' }), {}, { sendEmailSync }, {}, {}).forgot('ada@example.test');
    const [to, , html] = sendEmailSync.mock.calls[0] as unknown as string[];
    expect(to).toBe('ada@example.test');
    const token = /href="https:\/\/site\.test\/auth\/forgot\/([^"]+)"/.exec(html)![1];
    expect(jwt.verify(token, SECRET)).toMatchObject({ id: 'user_1', type: 'forgot' });
    await new AuthService(users({ id: 'user_2', email: 'bob@example.test', providerName: 'GOOGLE' }), {}, { sendEmailSync }, {}, {}).forgot('bob@example.test');
    await new AuthService(users(null), {}, { sendEmailSync }, {}, {}).forgot('nobody@example.test');
    expect(sendEmailSync).toHaveBeenCalledTimes(1);
    delete cache.incr;
    delete cache.expire;
  });

  it('D-197 the time written in the link ends it too, not only the token’s own expiry', async () => {
    const { auth, users } = server();
    // a token that is still valid for an hour, with a written time that has passed
    const token = jwt.sign({ id: 'user_1', type: 'forgot', expires: new Date(Date.now() - 1000).toISOString() }, SECRET, { expiresIn: 3600 });
    expect(await auth.forgotReturn({ token, password: 'a-new-password', repeatPassword: 'a-new-password' })).toBe(false);
    expect(users.updatePassword).not.toHaveBeenCalled();
  });

  it('D-197 after 20 minutes it sets nothing', async () => {
    const { auth, users } = server();
    const made = new Date();
    const token = tokenOf(passwordResetLink('user_1', sign, {}, made));
    vi.useFakeTimers({ now: made.getTime() + (RESET_LINK_MINUTES + 1) * 60000 });
    expect(await auth.forgotReturn({ token, password: 'a-new-password', repeatPassword: 'a-new-password' })).toBe(false);
    expect(users.updatePassword).not.toHaveBeenCalled();
  });

  it('D-197 it works once: a password chosen after the link was made ends it', async () => {
    const token = tokenOf(passwordResetLink('user_1', sign, {}));
    const { auth, users } = server(new Date(Date.now() + 5000));
    expect(await auth.forgotReturn({ token, password: 'a-new-password', repeatPassword: 'a-new-password' })).toBe(false);
    expect(users.updatePassword).not.toHaveBeenCalled();
  });

  it('D-197 choosing a password signs out every session of the account', () => {
    const users = read('libraries/nestjs-libraries/src/database/prisma/users/users.repository.ts');
    const update = users.slice(users.indexOf('updatePassword(id: string'), users.indexOf('updatePassword(id: string') + 420);
    expect(update).toContain('sessionsValidAfter: new Date()');
    expect(update).toContain('providerName: Provider.LOCAL');
  });

  it('D-197 sign-up opened to everyone is shut again while the site cannot send email', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', 'false');
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    const orgs = (count: number) => ({ ownsSuspendedWorkspace: async () => false, getCount: async () => count });
    const users = { addressHasAccount: async () => false };
    expect(await new AuthService(users, orgs(1), {}, {}, {}).canRegister('LOCAL', 'ada@example.test')).toBe(false);
    // the first account of a new site is still made
    expect(await new AuthService(users, orgs(0), {}, {}, {}).canRegister('LOCAL', 'ada@example.test')).toBe(true);
    Object.entries(mail).forEach(([key, value]) => vi.stubEnv(key, value));
    expect(await new AuthService(users, orgs(1), {}, {}, {}).canRegister('LOCAL', 'ada@example.test')).toBe(true);
  });
});

describe('D-197 sign-up cannot open while the site cannot send email', () => {
  const open = { POSTONCE_OPEN_REGISTRATION: 'true', POSTONCE_INVITED_EMAILS: 'ada@example.test' };

  it('D-197 an invitation passes only when a forgotten password could be reset', () => {
    expect(invitationPasses('ada@example.test', true, { ...open, ...mail })).toBe(true);
    expect(invitationPasses('ada@example.test', true, open)).toBe(false);
    expect(invitationPasses('ada@example.test', true, { ...open, ...mail, RESEND_API_KEY: '' })).toBe(false);
  });

  // the release step itself, run with made-up settings; it must stop before it reaches the database
  const release = (env: Record<string, string>) => {
    const run = spawnSync('sh', ['scripts/postonce-release-schema.sh'], {
      cwd: root, encoding: 'utf8', timeout: 20000,
      env: { PATH: '/usr/bin:/bin', POSTONCE_OWNER_WORKSPACE_ID: 'made-up', ...env },
    });
    return { status: run.status, said: run.stdout.split('\n')[0], failed: run.stderr };
  };

  it('D-197 a release with sign-up open and no way to send email stops first', () => {
    const none = release({ POSTONCE_OPEN_REGISTRATION: 'true' });
    expect(none.status).toBe(1);
    expect(none.said).toMatch(/^Release: REFUSED\. Sign-up is open .* Missing: EMAIL_PROVIDER EMAIL_FROM_ADDRESS EMAIL_FROM_NAME RESEND_API_KEY\./);
  });

  it('D-197 a release with only some of the mail settings stops first, and names what is missing without a value', () => {
    const half = release({ EMAIL_PROVIDER: 'resend', EMAIL_FROM_ADDRESS: 'made-up-sender@example.test' });
    expect(half.status).toBe(1);
    expect(half.said).toBe('Release: REFUSED. Only some mail settings are set. Missing: EMAIL_FROM_NAME RESEND_API_KEY. Set all of them or none, then release again.');
    expect(release({ RESEND_API_KEY: 'made-up' }).said).toMatch(/Only some mail settings are set\. Missing: EMAIL_PROVIDER EMAIL_FROM_ADDRESS EMAIL_FROM_NAME\./);
  });

  it('D-197 with all of them, or none and sign-up shut, the mail check lets the release go on', () => {
    // it goes on to the database step and stops there, on the database address this run does not have
    for (const env of [{ ...mail, POSTONCE_OPEN_REGISTRATION: 'true' }, {}, { EMAIL_PROVIDER: 'nodemailer', EMAIL_HOST: 'h', EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test' }]) {
      const run = release(env as Record<string, string>);
      expect(run.said).toBe('');
      expect(run.failed).toMatch(/DATABASE_URL/);
    }
  });

  it('D-197 the release check knows the other services too, and refuses a name it does not know', () => {
    const sender = { EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test' };
    expect(release({ ...sender, EMAIL_PROVIDER: 'nodemailer' }).said).toMatch(/Only some mail settings are set\. Missing: EMAIL_HOST\./);
    expect(release({ ...sender, EMAIL_PROVIDER: 'sendgrid' })).toMatchObject({ status: 1, said: expect.stringMatching(/^Release: REFUSED\. EMAIL_PROVIDER names a mail service this site does not know/) });
    // a key of Resend left behind does not count against another service
    expect(release({ ...sender, EMAIL_PROVIDER: 'nodemailer', EMAIL_HOST: 'h', RESEND_API_KEY: 'made-up' }).said).toBe('');
  });

  it('D-197 a page does not offer sign-up the server would refuse for want of email', async () => {
    const file = '@gitroom/frontend/components/postonce/auth/can-register';
    const { registrationOpen } = await import(/* @vite-ignore */ file);
    const ask = vi.fn(async () => ({ register: false }));
    expect(await registrationOpen({ POSTONCE_OPEN_REGISTRATION: 'true' }, ask)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(await registrationOpen({ POSTONCE_OPEN_REGISTRATION: 'true', ...mail }, ask)).toBe(true);
    // a site without our settings is as upstream: open, without asking
    expect(await registrationOpen({}, ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('D-197 the web log keeps the page of a reset or activation link and not its token', () => {
    const nginx = read('var/docker/nginx.conf');
    const map = /map \$uri \$postonce_logged_uri \{([^}]*)\}/.exec(nginx)![1];
    const rules = [...map.matchAll(/~(\S+)\s+(\S+);/g)].map(([, pattern, logged]) => ({ pattern: new RegExp(pattern), logged }));
    const logged = (uri: string) => rules.find((rule) => rule.pattern.test(uri))?.logged ?? uri;
    expect(logged('/auth/forgot/eyJhbGciOi.made-up.token')).toBe('/auth/forgot/-');
    expect(logged('/auth/activate/eyJhbGciOi.made-up.token')).toBe('/auth/activate/-');
    expect(logged('/auth/forgot')).toBe('/auth/forgot');
    expect(logged('/auth/login')).toBe('/auth/login');
    expect(nginx).toMatch(/log_format\s+postonce '[^']*\$postonce_logged_uri/);
    expect(nginx).not.toMatch(/log_format\s+postonce '[^']*\$uri"/);
  });

  it('D-197 the page shows no invitation form, and the links command says why, while email is missing', () => {
    const lines: string[] = [];
    printInvitationLinks({ ...open, JWT_SECRET: SECRET, FRONTEND_URL: 'https://site.test' }, (line) => lines.push(line));
    expect(lines).toContain('Not usable yet: the site cannot send email. Missing: EMAIL_PROVIDER.');
    expect(read('apps/frontend/src/components/postonce/auth/can-register.ts')).toContain("env.DISABLE_REGISTRATION === 'true' && invitationsOn(env) && mailReady(env)");
  });
});

describe('D-197 the operator’s way in while email is down', () => {
  const run = async (user: { id: string } | null) => {
    const lines: string[] = [];
    await printResetLink('Ada@Example.test', { find: async () => user, sign, env: { FRONTEND_URL: 'https://site.test' }, print: (line) => lines.push(line) });
    return lines;
  };

  it('D-197 it prints one link for an account that signs in with a password, and changes nothing', async () => {
    const lines = await run({ id: 'user_1' });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('20 minutes and once');
    expect(lines[2]).toBe('Account user_1.');
    expect((jwt.verify(lines[1].split('/auth/forgot/')[1], SECRET) as { id: string }).id).toBe('user_1');
  });

  it('D-197 it says so when the account has not confirmed its address', async () => {
    expect((await run({ id: 'user_1', activated: false } as never))[3]).toMatch(/has not confirmed its address/);
  });

  it('D-197 it makes nothing for an address without such an account', async () => {
    expect(await run(null)).toEqual(['No account signs in with a password under this address. Nothing was made.']);
  });

  it('D-197 the command is registered, looks only among password accounts, and writes to the screen only', () => {
    const command = read('apps/commands/src/tasks/reset.link.ts');
    expect(command).toContain("command: 'postonce:reset-link <email>'");
    expect(command).toContain('this._usersService.getUserByEmail(address)');
    // one way out: the screen. No log, file, email or change
    expect(command.match(/console\.\w+\(/g)).toEqual(['console.log(']);
    expect(command).not.toMatch(/sendEmail|update|Logger|writeFile|appendFile|fetch\(/);
    expect(read('apps/commands/src/command.module.ts')).toContain('    ResetLink,');
    const users = read('libraries/nestjs-libraries/src/database/prisma/users/users.repository.ts');
    expect(users.slice(users.indexOf('async getUserByEmail('), users.indexOf('async getUserByEmail(') + 500)).toContain('providerName: Provider.LOCAL');
  });
});

describe('D-197 the tab of the sign-up page', () => {
  it('D-197 it does not say Register while sign-up is shut or by invitation', () => {
    const page = read('apps/frontend/src/app/(app)/auth/page.tsx');
    const meta = page.slice(page.indexOf('export const metadata'), page.indexOf('};', page.indexOf('export const metadata')));
    expect(meta).toContain('title: BRAND.name,');
    expect(meta).not.toMatch(/Register/);
  });
});

describe('D-198 asking for a reset tells nobody who has an account', () => {
  let AuthController: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/backend/api/routes/auth.controller';
    ({ AuthController } = await import(/* @vite-ignore */ file));
  }, 120000);

  const controller = (forgot: () => Promise<unknown>) => {
    const made = Object.create(AuthController.prototype);
    made._authService = { forgot: vi.fn(forgot) };
    return made;
  };

  it('D-198 the answer is the same for an account, for none, and when the send fails, and does not wait for the email', async () => {
    const answers = [
      await controller(async () => undefined).forgot({ email: 'ada@example.test' }),
      await controller(async () => false).forgot({ email: 'nobody@example.test' }),
      await controller(async () => { throw new Error('the mail service is down'); }).forgot({ email: 'ada@example.test' }),
      // an email that never finishes sending holds nobody up
      await controller(() => new Promise(() => undefined)).forgot({ email: 'ada@example.test' }),
    ];
    for (const answer of answers) expect(answer).toEqual({ forgot: true });
  });

  it('D-198 a request that fails writes one fixed line with the kind of error, and never the address, the link or the error’s words', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    class DatabaseAway extends Error {}
    const made = controller(async () => { throw new DatabaseAway('no connection for ada@example.test at https://site.test/auth/forgot/a-made-up-token'); });
    expect(await made.forgot({ email: 'ada@example.test' })).toEqual({ forgot: true });
    await new Promise((done) => setImmediate(done));
    try {
      expect(said.mock.calls).toEqual([['PostOnce sign-in: a password reset request failed: DatabaseAway']]);
    } finally {
      said.mockRestore();
    }
  });

  it('D-198 the kind of an error is a plain name or nothing more than "Error"', async () => {
    const { errorKind } = await import('./reset-link');
    expect(errorKind(new TypeError('x'))).toBe('TypeError');
    expect(errorKind('ada@example.test')).toBe('Error');
    expect(errorKind(null)).toBe('Error');
    const odd = new Error('x');
    Object.defineProperty(odd, 'constructor', { value: { name: 'ada@example.test' } });
    expect(errorKind(odd)).toBe('Error');
  });

  it('D-198 an email that could not be sent is logged with what the service said and no address', async () => {
    const file = '@gitroom/nestjs-libraries/services/email.service';
    const { EmailService } = await import(/* @vite-ignore */ file);
    Object.entries(mail).forEach(([key, value]) => vi.stubEnv(key, value));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      const service = new EmailService({});
      // a mail service names the recipient it refused
      service.emailService.sendEmail = async () => { throw new Error('MessageRejected: Email address is not verified: ada@example.test, <Ada@Example.Test>'); };
      const sending = service.sendEmailSync('ada@example.test', 'Reset your password', 'a message');
      await vi.runAllTimersAsync();
      await sending;
      const lines = [...log.mock.calls, ...error.mock.calls].map((call) => format(...call));
      expect(lines.filter((line) => line.startsWith('Email attempt'))).toHaveLength(3);
      expect(lines).toContain('Email failed after 3 attempts: MessageRejected: Email address is not verified: [address], <[address]>');
      expect(lines.join('\n')).not.toMatch(/example\.test/i);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  it('D-198 an address with an apostrophe or written with %40 is taken out whole, and a very long text is cut first', async () => {
    const { mailFailure } = await import('./mail-ready');
    expect(mailFailure(new Error("550 no mailbox mary.o'neil@example.test here"))).toBe('550 no mailbox [address] here');
    expect(mailFailure('refused: to=ada%40example.test')).toBe('refused: [address]');
    const long = mailFailure('x'.repeat(200000) + ' ada@example.test');
    expect(long).toHaveLength(300);
    expect(long).not.toContain('@');
  });

  it('D-198 the page says the same for every address, only where a link can exist, and gives the 20 minutes', async () => {
    const file = '@gitroom/frontend/components/postonce/auth/reset-sent';
    const { RESET_SENT, RESET_NOT_ASKED, afterResetRequest } = await import(/* @vite-ignore */ file);
    expect(RESET_SENT).toBe("If this address has an account that signs in with a password, we've sent it a link to reset the password. It works for 20 minutes.");
    // "sent" only after the server took the request
    expect(afterResetRequest(200)).toEqual({ sent: true, error: null });
    expect(afterResetRequest(201)).toEqual({ sent: true, error: null });
    for (const status of [400, 403, 500, 502, null]) expect(afterResetRequest(status)).toEqual({ sent: false, error: RESET_NOT_ASKED });
    expect(afterResetRequest(429)).toEqual({ sent: false, error: 'Too many attempts from this address. Wait a few minutes and try again.' });
    const page = read('apps/frontend/src/components/auth/forgot.tsx');
    expect(page).toContain("t('postonce_reset_sent', RESET_SENT)");
    expect(page).not.toMatch(/We have send you|we_have_send_you/);
    // the page shows the sentence through that one decision, also when the request itself fails
    expect(page).toMatch(/\(answer\) => answer\.status,\s+\(\) => null\s+\);\s+const result = afterResetRequest\(status\);\s+if \(!result\.sent\) \{/);
    expect(page.match(/setState\(true\)/g)).toHaveLength(1);
  });
});
