import { describe, expect, it, vi } from 'vitest';
import { registrationOpen } from './can-register';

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
    const open = { POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true' };
    expect(await registrationOpen(open, async () => ({ register: false }))).toBe(true);
    expect(await registrationOpen({ ...open, DISABLE_REGISTRATION: 'true' }, async () => ({ register: false }))).toBe(false);
    expect(await registrationOpen({ ...open, DISABLE_REGISTRATION: 'true' }, async () => ({ register: true }))).toBe(true);
  });

  it('D-095 when the server cannot be asked, the link is hidden rather than leading to a closed page', async () => {
    expect(await registrationOpen({ DISABLE_REGISTRATION: 'true' }, async () => { throw new Error('down'); })).toBe(false);
  });
});
