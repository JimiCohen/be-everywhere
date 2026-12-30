import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { missingChoice } from './posting-screens';
import { InstagramPosting, type InstagramPostingOptions } from './instagram-posting.component';

const options: InstagramPostingOptions = { username: 'owner.handle', maxCollaborators: 3, used: 3, limit: 50 };
const nothing = (): void => undefined;
const words = (choices: Record<string, unknown> = {}, o = options) =>
  renderToStaticMarkup(<InstagramPosting options={{ ...o }} choices={choices} onChange={nothing} />)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,])/g, '$1');

/** every element of the screen, so that its box can be typed in without a browser */
const elements = (node: ReactNode): ReactElement<Record<string, unknown>>[] =>
  Array.isArray(node) ? node.flatMap(elements) : isValidElement<Record<string, unknown>>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];

describe('IG-9 collaborators on the Schedule screen', () => {
  it('IG-9 it says who can be invited, that they must accept, and what happens with a wrong name', () => {
    const text = words();
    expect(text).toMatch(/Up to 3 Instagram usernames, with or without @/);
    expect(text).toMatch(/must be public/);
    expect(text).toMatch(/shows on their profile only after they accept/);
    expect(text).toMatch(/does not accept one of the names, nothing is posted/);
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });

  it('IG-9 it shows the names as they will be invited', () => {
    expect(words({ collaborators: '@Grove.Friends tree_club' })).toContain('Will be invited: @grove.friends, @tree_club');
  });

  it('IG-9 what is typed is kept as it is, next to the other choices', () => {
    let now: Record<string, unknown> = {};
    const screen = InstagramPosting({ options: { ...options }, choices: { other: 1 }, onChange: (c) => (now = c) }) as ReactElement;
    const box = elements(screen).find((e) => e.props.name === 'collaborators')!;
    (box.props.onChange as (e: unknown) => void)({ target: { value: '@Grove.Friends, ' } });
    expect(now).toEqual({ other: 1, collaborators: '@Grove.Friends, ' });
  });

  it('IG-9 one name too many is said at once', () => {
    expect(words({ collaborators: 'a, b, c, d' })).toContain('Instagram takes at most 3 on a post. You named 4.');
  });

  it('IG-9 a name Instagram cannot have, and the own account, are never shown as "will be invited"', () => {
    const wrong = words({ collaborators: '@tree_club instagram.com/friend' });
    expect(wrong).toContain('&quot;instagram.com/friend&quot; is not an Instagram username.');
    expect(wrong).not.toContain('Will be invited');
    const own = words({ collaborators: '@Owner.Handle' });
    expect(own).toContain('@owner.handle is your own account.');
    expect(own).not.toContain('Will be invited');
  });

  it('IG-9 the daily count shows only when Instagram gave it', () => {
    expect(words()).toContain('3 of 50');
    expect(words({}, { ...options, used: null, limit: null })).not.toContain('24 hours');
  });

  it('IG-9 a post without collaborators can be approved', () => {
    expect(missingChoice('instagram', undefined)).toBeNull();
  });
});
