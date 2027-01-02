import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FILES_OFF } from '@gitroom/nestjs-libraries/postonce/composer/media.pick';
import { FilesOff } from './files-off';

const html = (calendar: boolean) => renderToStaticMarkup(<FilesOff text={FILES_OFF} calendar={calendar} />);

describe('D-210 Schedule says that it cannot send files yet', () => {
  it('D-210 the owner is sent to the Calendar', () => {
    expect(html(true)).toContain('Pictures and video cannot be sent from Schedule yet.');
    expect(html(true)).toContain('href="/launches"');
  });

  it('D-210 a workspace without the Calendar is not sent there', () => {
    expect(html(false)).toContain('Pictures and video cannot be sent from Schedule yet.');
    expect(html(false)).not.toContain('Calendar');
  });
});
