import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';

describe('D-060, D-064 emails name the product Be Everywhere', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('D-060 brands the subject and body before sending, links untouched', async () => {
    // D-197: nothing is sent without a complete mail setup
    process.env.EMAIL_PROVIDER = 'resend';
    process.env.RESEND_API_KEY = 'made-up';
    process.env.EMAIL_FROM_ADDRESS = 'hello@beeverywhere.org';
    process.env.EMAIL_FROM_NAME = 'Be Everywhere';
    process.env.FRONTEND_URL = 'https://beeverywhere.org';
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const service = new EmailService({} as never);
    const sendEmail = vi.fn().mockResolvedValue('sent');
    service.emailService = { ...service.emailService, sendEmail };

    await service.sendEmailSync(
      'owner@example.com',
      'Your Postiz login was changed',
      'See <a href="https://docs.postiz.com">Postiz docs</a>'
    );

    const [, subject, html] = sendEmail.mock.calls[0];
    expect(subject).toBe('Your Be Everywhere login was changed');
    expect(html).toContain('Be Everywhere docs');
    expect(html).toContain('https://docs.postiz.com');
    expect(html).not.toContain('Postiz');
  });
});
