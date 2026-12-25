import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...rest }: { href: string; children: unknown; onClick?: () => void }) => (
    <a href={href} data-closes={onClick ? 'yes' : 'no'} {...rest}>
      {children as never}
    </a>
  ),
}));

import { FirstPostStep } from './first-post.step';

const root = resolve(__dirname, '../../../../../..');
const nothing = (): void => undefined;

describe('D-160 the first-run window leads to Schedule', () => {
  const html = renderToStaticMarkup(<FirstPostStep onBack={nothing} onOpen={nothing} onClose={nothing} />);
  const words = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('D-160 its main button opens Schedule and closes the window', () => {
    expect(html).toMatch(/<a href="\/postonce\/schedule" data-closes="yes"[^>]*>Open Schedule<\/a>/);
  });

  it('D-160 it says text only (D-093) and does not promise a drafted version while the AI key is missing', () => {
    expect(words).toMatch(/publishes text today, not pictures or video/i);
    expect(words).not.toMatch(/\bdraft|\bAI\b/i);
    expect(words).not.toMatch(/[\u2013\u2014]/);
  });

  it('D-160 the window no longer plays a Postiz video or names one', () => {
    const modal = readFileSync(resolve(root, 'apps/frontend/src/components/onboarding/onboarding.modal.tsx'), 'utf8');
    expect(modal).toContain('<FirstPostStep');
    expect(modal).toContain('onOpen={modals.closeAll}');
    expect(modal).not.toMatch(/youtube|Watch Tutorial|Learn How to Use Postiz/i);
  });
});
