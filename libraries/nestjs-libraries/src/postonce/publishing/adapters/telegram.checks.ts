import type { LookupResult, VerifyResult } from '../adapter';
import type { CheckContext, PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Telegram Bot API. A bot can send but has no method to read a message back
 * (core.telegram.org/bots/api, read 2026-12-16), and the post widget is a
 * script for public channels, not an API. So a lookup is never certain and a
 * sent message is handed to the owner to confirm (AR-2.10).
 */

/**
 * Upstream's provider sends with parse_mode HTML, where a bare &, < or > in
 * plain text makes Telegram refuse the message. Escaping them keeps the text
 * exactly as written.
 */
export const telegramMessage = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function telegramChecks(): PlatformChecks {
  return {
    platform: 'telegram',
    displayName: 'Telegram',
    message: telegramMessage,

    async lookup(_ctx: CheckContext): Promise<LookupResult> {
      return { kind: 'not_found', certain: false, never: true, raw: { code: 'read_not_supported', body: { note: 'The Bot API cannot read messages back' } } };
    },

    async verify(_ctx: CheckContext, messageId: string): Promise<VerifyResult> {
      return {
        kind: 'unverifiable',
        reason: `Telegram accepted the message, but it gives ${BRAND.name} no way to read it back, so ${BRAND.name} cannot confirm it is live.`,
        userHint: 'Open the chat. If the message is there, mark it as posted. If it is not, post it there by hand and mark it as posted, or skip it.',
        raw: { code: 'read_not_supported', body: { messageId } },
      };
    },
  };
}
