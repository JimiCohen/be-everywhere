import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { missingChoice } from './posting-screens';
import { TikTokPosting, type TikTokPostingOptions } from './tiktok-posting.component';

/** What TikTok answers for a public account, once the app is audited. */
const options = (over: Partial<TikTokPostingOptions> = {}): TikTokPostingOptions => ({
  nickname: 'Owner Nick',
  username: 'owner',
  privacyOptions: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
  allowedPrivacy: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
  audited: true,
  commentDisabled: false,
  duetDisabled: false,
  stitchDisabled: false,
  maxDurationSec: 180,
  ...over,
});
const unaudited = (over: Partial<TikTokPostingOptions> = {}) => options({ audited: false, allowedPrivacy: ['SELF_ONLY'], ...over });

type Choices = Record<string, unknown>;
const nothing = (): void => undefined;
const screen = (choices: Choices = {}, o = options()) => renderToStaticMarkup(<TikTokPosting options={{ ...o }} choices={choices} onChange={nothing} />);
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,])/g, '$1');

/** Every element of the screen, with the plain components in it called, so a control can be used without a browser. */
function elements(node: ReactNode): ReactElement<Record<string, never>>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<Record<string, never>>(child)) return [];
    if (typeof child.type === 'function') return elements((child.type as (p: unknown) => ReactNode)(child.props));
    return [child, ...elements((child.props as { children?: ReactNode }).children)];
  });
}
/** What the draft's choices become when a control is used. */
function use(name: string, value: string | boolean, choices: Choices = {}, o = options()): Choices {
  let next = choices;
  const control = elements(<TikTokPosting options={{ ...o }} choices={choices} onChange={(c) => (next = c)} />).find((e) => (e.props as { name?: string }).name === name);
  if (!control) throw new Error(`no control ${name}`);
  (control.props as unknown as { onChange: (e: unknown) => void }).onChange({ target: { value, checked: value } });
  return next;
}
const tag = (html: string, name: string) => new RegExp(`<(?:input|select)[^>]*name="${name}"[^>]*>`).exec(html)?.[0] ?? '';

describe('TT-7 the posting screen TikTok asks for', () => {
  it('TT-7 it shows whose account the video goes to', () => {
    expect(words(screen())).toContain('Owner Nick (@owner)');
  });

  it('TT-7 the audience is the list TikTok gave, with nothing chosen beforehand', () => {
    const html = screen();
    const offered = [...html.matchAll(/<option([^>]*)value="([^"]*)"([^>]*)>/g)];
    expect(offered.map(([, , value]) => value)).toEqual(['', 'PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY']);
    expect(offered.filter((o) => /selected/.test(o[0])).map(([, , value]) => value)).toEqual(['']);
    expect(missingChoice('tiktok', {})).toBe('Choose who can view this video.');
    expect(use('privacy_level', 'MUTUAL_FOLLOW_FRIENDS')).toEqual({ privacy_level: 'MUTUAL_FOLLOW_FRIENDS' });
    // an audience TikTok adds later is still offered, never hidden
    expect(screen({}, options({ privacyOptions: ['SOMETHING_NEW'], allowedPrivacy: ['SOMETHING_NEW'] }))).toContain('value="SOMETHING_NEW"');
  });

  it('TT-7 comment, duet, stitch, the AI label and the disclosure are all off until the person turns them on', () => {
    const html = screen();
    for (const name of ['comment', 'duet', 'stitch', 'video_made_with_ai', 'disclose']) {
      expect(tag(html, name), name).toContain('type="checkbox"');
      expect(tag(html, name), name).not.toMatch(/checked|disabled/);
      expect(use(name, true), name).toEqual({ [name]: true });
    }
  });

  it('TT-7 a switch that is off in the account itself is greyed out and says why', () => {
    const html = screen({}, options({ commentDisabled: true, duetDisabled: true, stitchDisabled: true }));
    for (const name of ['comment', 'duet', 'stitch']) expect(tag(html, name), name).toContain('disabled');
    expect(words(html).match(/Turned off in the settings of this TikTok account/g)).toHaveLength(3);
  });

  it('TT-7 commercial content: the two kinds show only when the disclosure is on, in the words of TikTok', () => {
    expect(screen()).not.toContain('name="brand_organic_toggle"');
    const text = words(screen({ disclose: true }));
    expect(text).toContain('You are promoting yourself or your own business. This content will be classified as Brand Organic.');
    expect(text).toContain('You are promoting another brand or a third party. This content will be classified as Branded Content.');
    expect(text).toContain('You need to indicate if your content promotes yourself, a third party, or both.');
    expect(missingChoice('tiktok', { privacy_level: 'SELF_ONLY', disclose: true })).toBe('You need to indicate if your content promotes yourself, a third party, or both.');
    expect(missingChoice('tiktok', { privacy_level: 'SELF_ONLY', disclose: true, brand_organic_toggle: true })).toBeNull();
    expect(missingChoice('tiktok', { privacy_level: 'SELF_ONLY' })).toBeNull();
  });

  it('TT-7 the label the video will get is said before it is posted', () => {
    const everyone = { privacy_level: 'PUBLIC_TO_EVERYONE', disclose: true };
    const own = words(screen({ ...everyone, brand_organic_toggle: true }));
    expect(own).toContain("Your video will be labeled as 'Promotional content'");
    expect(own).not.toContain('Paid partnership');
    for (const both of [false, true]) {
      const text = words(screen({ ...everyone, brand_organic_toggle: both, brand_content_toggle: true }));
      expect(text).toContain("Your video will be labeled as 'Paid partnership'");
      expect(text).not.toContain('Promotional content');
    }
  });

  it('TT-7 branded content and "Only me" exclude each other, whichever is chosen first', () => {
    const privateFirst = screen({ privacy_level: 'SELF_ONLY', disclose: true });
    expect(tag(privateFirst, 'brand_content_toggle')).toContain('disabled');
    expect(words(privateFirst)).toContain('Branded content visibility cannot be set to private.');
    const brandedFirst = screen({ disclose: true, brand_content_toggle: true });
    expect(/<option[^>]*value="SELF_ONLY"[^>]*>/.exec(brandedFirst)?.[0]).toMatch(/disabled/);
    expect(brandedFirst).toContain('title="Branded content visibility cannot be set to private."');
    // and one already ticked can always be taken back
    expect(tag(screen({ privacy_level: 'SELF_ONLY', disclose: true, brand_content_toggle: true }), 'brand_content_toggle')).not.toContain('disabled');
  });

  it('TT-7 turning the disclosure off takes both kinds with it, so none comes back unseen', () => {
    expect(use('disclose', false, { privacy_level: 'SELF_ONLY', disclose: true, brand_organic_toggle: true, brand_content_toggle: true })).toEqual({ privacy_level: 'SELF_ONLY', disclose: false });
  });

  it('TT-7 the consent line is the one TikTok words, and names the branded content policy only for branded content', () => {
    const music = "By posting, you agree to TikTok's Music Usage Confirmation.";
    const branded = "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation.";
    expect(words(screen())).toContain(music);
    expect(words(screen({ disclose: true, brand_organic_toggle: true }))).toContain(music);
    expect(words(screen({ disclose: true, brand_content_toggle: true }))).toContain(branded);
    expect(words(screen({ disclose: true, brand_organic_toggle: true, brand_content_toggle: true }))).toContain(branded);
    const html = screen({ disclose: true, brand_content_toggle: true });
    expect(html).toContain('href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"');
    expect(html).toContain('href="https://www.tiktok.com/legal/page/global/bc-policy/en"');
    // nothing but the Approve button may come after it
    expect(words(html).trim()).toMatch(/Music Usage Confirmation\.$/);
  });

  it('TT-7 it says that the video can take a few minutes to show, and how long it may be', () => {
    const text = words(screen());
    expect(text).toMatch(/may take a few minutes for the content to process and be visible on your profile/);
    expect(text).toContain('up to 180 seconds');
  });
});

describe('TT-7 an app TikTok has not audited can only post privately', () => {
  it('TT-7 the screen says so plainly, and what the account needs for it', () => {
    const text = words(screen({}, unaudited()));
    expect(text).toContain('TikTok has not audited Be Everywhere yet, so it can only post videos that only you can see.');
    expect(text).toContain('Your TikTok account must be set to private when the post goes out.');
    expect(words(screen())).not.toMatch(/audited/);
  });

  it('TT-7 only "Only me" can be chosen, and it still has to be chosen', () => {
    const html = screen({}, unaudited());
    const enabled = [...html.matchAll(/<option[^>]*>/g)].map(([o]) => o).filter((o) => !/disabled/.test(o));
    expect(enabled).toHaveLength(2);
    expect(enabled[0]).toMatch(/value="" selected|selected="" value=""|value=""/);
    expect(enabled[1]).toContain('value="SELF_ONLY"');
  });

  it('TT-7 branded content waits for the audit too, because it cannot be private', () => {
    const html = screen({ disclose: true }, unaudited());
    expect(tag(html, 'brand_content_toggle')).toContain('disabled');
    expect(words(html)).toContain('Branded content visibility cannot be set to private.');
    expect(tag(html, 'brand_organic_toggle')).not.toContain('disabled');
  });
});

describe('TT-7 the screen as a whole', () => {
  it('no text uses a long dash', () => {
    for (const o of [options(), unaudited()]) expect(screen({ disclose: true, brand_content_toggle: true }, o)).not.toMatch(/[\u2013\u2014]/);
  });

  it('a platform without a posting screen has nothing missing', () => {
    expect(missingChoice('bluesky', undefined)).toBeNull();
  });
});
