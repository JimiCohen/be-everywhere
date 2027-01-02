import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { adaptRequest, approvedNow, buildRequest, canCancel, cancelConfirm, collaboratorWords, composeWords, defaultLocalTime, draftRequest, draftsOf, exampleTable, foldPreview, formatUsd, invitationsToAsk, listRefreshMs, mayBeOut, openedNote, openFirst, rowNote, stateLabel, textOnlyNote, totalUsd, variantStatusLabel, wentOut, withCaption, withSettings, type Draft, type SavedDraft, type ScheduleChannelItem, type ScheduledItem, type SchedulePlan } from './schedule';

const d = (over: Partial<Draft> = {}): Draft => ({ selected: true, caption: '', confirmations: [], locked: false, approvedHash: null, generated: null, ...over });

describe('Schedule screen view model', () => {
  it('D-161: promises a version for each channel only while versions are written for you', () => {
    expect(composeWords(true).intro).toMatch(/write your post once/i);
    expect(composeWords(true).intro).toMatch(/each channel gets its own version/i);
    expect(composeWords(true).placeholder).toMatch(/write it once/i);
    for (const text of Object.values(composeWords(false))) {
      expect(text).not.toMatch(/write (it|your post) once|gets its own version/i);
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
    expect(composeWords(false).intro).toMatch(/write a version for each one/i);
    expect(composeWords(false).placeholder).toMatch(/in its own box/i);
  });

  it('D-161: until the screen knows, it shows the line that holds either way and no hint', () => {
    expect(composeWords(undefined).intro).toBe(composeWords(false).intro);
    expect(composeWords(undefined).placeholder).toBe('');
  });

  it('D-161: both parts of the screen take those words from one place', () => {
    const source = (name: string) => readFileSync(resolve(__dirname, name), 'utf8');
    expect(source('schedule.component.tsx')).toContain('composeWords(status.data?.ai).intro');
    expect(source('master-post.component.tsx')).toContain('composeWords(ai?.ai).placeholder');
    for (const name of ['schedule.component.tsx', 'master-post.component.tsx']) {
      expect(source(name), name).not.toMatch(/Write (it|your post) once/);
    }
  });

  it('X-7: shows X prices to the fraction of a cent and free platforms as free', () => {
    expect(formatUsd(0)).toBe('Free');
    expect(formatUsd(0.02)).toBe('$0.02');
    expect(formatUsd(0.205)).toBe('$0.205');
    expect(formatUsd(0.2)).toBe('$0.20');
  });

  it('AR-2.4: the default time is the next full hour on the wall clock of the chosen zone', () => {
    expect(defaultLocalTime(new Date('2026-12-16T10:20:00Z'), 'Europe/London')).toBe('2026-12-16T11:00');
    expect(defaultLocalTime(new Date('2026-12-16T10:20:00Z'), 'America/New_York')).toBe('2026-12-16T06:00');
  });

  it('AR-5.3: sends only the selected channels, with the text exactly as typed, the yeses given and the approved hash', () => {
    const body = buildRequest(
      {
        a: d({ caption: '  Hello\nthere ', confirmations: ['X-7'], approvedHash: 'h1', locked: true }),
        b: d({ selected: false, caption: 'Not this one' }),
      },
      '2026-12-17T09:30',
      'Europe/London',
      { masterCaption: 'Hello there', mediaIds: [] }
    );
    expect(body).toEqual({
      localTime: '2026-12-17T09:30',
      timeZone: 'Europe/London',
      masterCaption: 'Hello there',
      mediaIds: [],
      variants: [{ integrationId: 'a', caption: '  Hello\nthere ', confirmations: ['X-7'], approvedHash: 'h1', locked: true }],
    });
  });

  it('AR-5.3: an edit after approval drops the approval; the same text keeps it', () => {
    const approved = d({ caption: 'One', approvedHash: 'h1' });
    expect(withCaption(approved, 'One').approvedHash).toBe('h1');
    expect(withCaption(approved, 'Two').approvedHash).toBeNull();
    expect(approvedNow(approved, { contentHash: 'h1' })).toBe(true);
    expect(approvedNow(approved, { contentHash: 'h2' })).toBe(false);
    expect(approvedNow(approved, undefined)).toBe(false);
  });

  it('AR-5.3: a choice on the posting screen travels with its version, and changing one drops the approval', () => {
    const approved = d({ caption: 'One', approvedHash: 'h1', settings: { privacy_level: 'SELF_ONLY' } });
    const changed = withSettings(approved, { privacy_level: 'SELF_ONLY', comment: true });
    expect(changed).toMatchObject({ caption: 'One', approvedHash: null, settings: { privacy_level: 'SELF_ONLY', comment: true } });
    const body = buildRequest({ a: changed }, '2026-12-17T09:30', 'Europe/London', { masterCaption: '', mediaIds: ['m1'] });
    expect(body.variants[0].settings).toEqual({ privacy_level: 'SELF_ONLY', comment: true });
  });

  it('AR-0.3: with a picture or video, the channels that take text only are named before Schedule', () => {
    const c = (name: string, mediaFormats: string[]) => ({ name, mediaFormats }) as never;
    expect(textOnlyNote([c('Clips', ['video']), c('Shop', []), c('News', [])])).toBe(
      'Be Everywhere cannot post pictures or video to Shop and News yet. Take those channels out of this post, or remove the media.'
    );
    expect(textOnlyNote([c('Shop', [])])).toBe('Be Everywhere cannot post pictures or video to Shop yet. Take that channel out of this post, or remove the media.');
    expect(textOnlyNote([c('Clips', ['video'])])).toBeNull();
  });

  it('ALL-1: adapting writes only unlocked channels and passes locked text as already written', () => {
    const body = adaptRequest({ a: d({ caption: 'kept', locked: true }), b: d(), c: d({ selected: false }) }, 'Master', ['m1']);
    expect(body).toEqual({
      masterCaption: 'Master',
      mediaIds: ['m1'],
      channels: [
        { integrationId: 'a', regenerate: false, caption: 'kept' },
        { integrationId: 'b', regenerate: true, caption: '' },
      ],
    });
    const handWritten = adaptRequest({ a: d({ caption: 'my own words' }), b: d({ caption: 'engine text', generated: { caption: 'engine text' } as never }) }, 'Master', []);
    expect(handWritten.channels.map((c) => [c.integrationId, c.regenerate])).toEqual([
      ['a', false],
      ['b', true],
    ]);
    const one = adaptRequest({ a: d({ caption: 'A' }), b: d({ caption: 'B' }) }, 'Master', [], 'b');
    expect(one.channels).toEqual([
      { integrationId: 'a', regenerate: false, caption: 'A' },
      { integrationId: 'b', regenerate: true, caption: 'B' },
    ]);
  });

  it('caption rule: the preview cuts at the fold from the profile and shows the rest after it, never dropping text', () => {
    expect(foldPreview('abcdef', { chars: 3, lines: null })).toEqual({ visible: 'abc', hidden: 'def' });
    expect(foldPreview('l1\nl2\nl3', { chars: null, lines: 2 })).toEqual({ visible: 'l1\nl2', hidden: '\nl3' });
    expect(foldPreview('short', { chars: 125, lines: 2 })).toEqual({ visible: 'short', hidden: '' });
    expect(foldPreview('no fold known', { chars: null, lines: null })).toEqual({ visible: 'no fold known', hidden: '' });
  });

  it('AR-0.2: variant statuses read in plain words', () => {
    expect(variantStatusLabel('ready')).toBe('Ready');
    expect(variantStatusLabel('needs_confirmation')).toMatch(/yes/);
    expect(variantStatusLabel('needs_attention')).toMatch(/fix/);
  });

  it('adds up the price of every channel in the post', () => {
    const plan = { ok: true, problems: [], variants: [{ costUsd: 0.205 }, { costUsd: 0 }, { costUsd: 0.02 }] } as unknown as SchedulePlan;
    expect(totalUsd(plan)).toBe(0.225);
    expect(totalUsd(null)).toBe(0);
  });

  it('AR-2.10: names every state in plain words, and only verified posts read as live', () => {
    expect(stateLabel('verified')).toBe('Live');
    expect(stateLabel('published')).toMatch(/checking/);
    expect(stateLabel('something_new')).toBe('something_new');
  });
});

describe('D-163 the list of posts says where each one stands, without a reload', () => {
  const NOW = new Date('2027-01-15T10:00:00.000Z');
  const row = (over: Partial<ScheduledItem> = {}): ScheduledItem => ({
    id: 'tgt_1',
    state: 'scheduled',
    platformName: 'Bluesky',
    account: { name: 'Shop', picture: null },
    caption: 'Hello',
    dueAt: '2027-01-15T10:01:00.000Z',
    localTime: '2027-01-15T10:01',
    timeZone: 'Europe/London',
    permalink: null,
    collaborators: [],
    costUsd: 0,
    reason: null,
    retry: null,
    mayBeLive: false,
    ...over,
  });

  it('AR-2.8 a post that did not go out says why and links to the place where it can be retried, moved or skipped', () => {
    const note = rowNote(row({ state: 'failed', reason: 'Bluesky rejected the post.' }));
    expect(note).toEqual({ text: 'Bluesky rejected the post.', link: { href: '/postonce/failures?target=tgt_1', label: 'Retry, move or skip it in Failures' } });
    expect(rowNote(row({ state: 'failed', reason: null }))?.text).toBe('Be Everywhere has no reason from Bluesky.');
  });

  it('AR-2.13 a post that needs a check links to the same place, where it can also be marked as posted', () => {
    const note = rowNote(row({ state: 'needs_attention', reason: 'Be Everywhere cannot tell whether Bluesky published this post.' }));
    expect(note?.link).toEqual({ href: '/postonce/failures?target=tgt_1', label: 'Check it in Failures' });
  });

  it('AR-2.9 while Be Everywhere tries again by itself the row says so, instead of only showing a time that has passed', () => {
    const note = rowNote(row({ state: 'scheduled', retry: 'automatic', reason: 'Bluesky had a problem on its side (error 503).' }));
    expect(note).toEqual({ text: 'Bluesky had a problem on its side (error 503). Be Everywhere is trying again by itself.' });
    expect(rowNote(row({ state: 'scheduled', retry: 'automatic', reason: null }))?.text).toBe('Be Everywhere is trying again by itself.');
  });

  it('AR-2.8 after the owner pressed Retry the row says it is trying again now, without the reason of the try before', () => {
    const note = rowNote(row({ state: 'scheduled', retry: 'now', reason: 'The connection to Bluesky needs to be renewed.' }));
    expect(note).toEqual({ text: 'Be Everywhere is trying again now.' });
  });

  it('D-171 only a post that is still waiting can be cancelled, and the question says it cannot be undone', () => {
    for (const state of ['scheduled', 'preflight_passed']) expect(canCancel(row({ state }))).toBe(true);
    for (const state of ['publishing', 'processing', 'published', 'verified', 'failed', 'needs_attention', 'skipped']) expect(canCancel(row({ state }))).toBe(false);
    const ask = cancelConfirm(row({ state: 'scheduled' }));
    expect(ask).toEqual({
      message: 'Be Everywhere will not send this Bluesky post. This cannot be undone. To post it after all, write it again.',
      yes: 'Yes, cancel it',
      no: 'No, keep it',
    });
    expect(stateLabel('skipped')).toBe('Will not be sent');
  });

  it('AR-2.13 when an earlier try may be live, cancelling says so and never suggests to simply write it again', () => {
    const ask = cancelConfirm(row({ state: 'scheduled', mayBeLive: true }));
    expect(ask.message).toBe(
      'Be Everywhere will not try again. This cannot be undone. An earlier try may already be live, and cancelling does not remove it, so check Bluesky before you write it again.',
    );
    expect(rowNote(row({ state: 'skipped', mayBeLive: true }))).toEqual({ text: 'An earlier try may already be live. Check Bluesky before you write it again.' });
  });

  it('AR-2.8 a post that is waiting, live or skipped has nothing to add, and no text uses a long dash', () => {
    for (const state of ['scheduled', 'preflight_passed', 'publishing', 'published', 'verified', 'skipped', 'done_manually']) {
      expect(rowNote(row({ state, reason: 'an old reason from an earlier try' }))).toBeNull();
    }
    for (const state of ['failed', 'needs_attention']) expect(JSON.stringify(rowNote(row({ state })))).not.toMatch(/[\u2013\u2014]/);
  });

  it('IG-9 the invitations are asked for only once the post is seen live, and each answer is in plain words', () => {
    expect(invitationsToAsk(row({ state: 'verified', collaborators: ['grove.friends'] }))).toBe(true);
    expect(invitationsToAsk(row({ state: 'verified' }))).toBe(false);
    for (const state of ['scheduled', 'publishing', 'published', 'failed', 'skipped']) expect(invitationsToAsk(row({ state, collaborators: ['grove.friends'] }))).toBe(false);
    expect(collaboratorWords({ name: 'a', status: 'accepted' }, 'Instagram')).toMatch(/@a accepted/);
    expect(collaboratorWords({ name: 'a', status: 'waiting' }, 'Instagram')).toMatch(/has not accepted yet/);
    expect(collaboratorWords({ name: 'a', status: 'not_listed' }, 'Instagram')).toMatch(/Instagram shows no invitation for @a/);
  });

  it('AR-2.10 the list reloads itself every few seconds while a post is about to go out, going out, or being checked', () => {
    expect(listRefreshMs([row({ dueAt: '2027-01-15T10:01:00.000Z' })], NOW)).toBe(5_000);
    expect(listRefreshMs([row({ dueAt: '2027-01-15T09:58:00.000Z' })], NOW)).toBe(5_000); // due and not picked up yet
    expect(listRefreshMs([row({ retry: 'automatic', dueAt: '2027-01-15T09:00:00.000Z' })], NOW)).toBe(5_000);
    expect(listRefreshMs([row({ retry: 'now', dueAt: '2027-01-15T09:00:00.000Z' })], NOW)).toBe(5_000);
    for (const state of ['publishing', 'processing', 'published']) expect(listRefreshMs([row({ state })], NOW)).toBe(5_000);
  });

  it('AR-2.10 it reloads once a minute while a post is only waiting for a later time, and not at all when nothing can change', () => {
    expect(listRefreshMs([row({ dueAt: '2027-01-16T10:00:00.000Z' })], NOW)).toBe(60_000);
    expect(listRefreshMs([row({ state: 'preflight_passed', dueAt: '2027-01-15T10:10:00.000Z' })], NOW)).toBe(60_000);
    expect(listRefreshMs([row({ state: 'verified' }), row({ state: 'failed' }), row({ state: 'skipped' })], NOW)).toBe(0);
    expect(listRefreshMs([], NOW)).toBe(0);
    expect(listRefreshMs(undefined, NOW)).toBe(0);
    // one post about to go out is enough, whatever the others are
    expect(listRefreshMs([row({ state: 'verified' }), row({ dueAt: '2027-01-15T10:00:30.000Z' })], NOW)).toBe(5_000);
  });
});

describe('D-214 a post whose comment failed is out', () => {
  it('D-214 it reads as failed, and sending it again is sending it a second time', () => {
    expect(wentOut({ state: 'ERROR', releaseId: '123' })).toBe(true);
    expect(wentOut({ state: 'PUBLISHED', releaseId: null })).toBe(true);
    expect(wentOut({ state: 'ERROR', releaseId: null })).toBe(false);
    expect(wentOut({ state: 'QUEUE', releaseId: '123' })).toBe(false);
    expect(wentOut(undefined)).toBe(false);
  });

  it('D-214 both places in the Calendar that warn before a second publication ask it', () => {
    for (const file of ['launches/calendar.tsx', 'new-launch/manage.modal.tsx']) {
      const source = readFileSync(join(__dirname, '../..', file), 'utf8');
      expect(source, file).toMatch(/wentOut\(/);
    }
  });
});

describe('D-216 a failed post of the Calendar asks before it is sent again', () => {
  it('D-216 a failed post without an ID of the platform may be out: nobody knows', () => {
    expect(mayBeOut({ state: 'ERROR', releaseId: null })).toBe(true);
    // this one is out for sure, which has its own words
    expect(mayBeOut({ state: 'ERROR', releaseId: '123' })).toBe(false);
    for (const state of ['PUBLISHED', 'QUEUE', 'DRAFT']) expect(mayBeOut({ state, releaseId: null })).toBe(false);
    expect(mayBeOut(undefined)).toBe(false);
  });

  it('D-216 dragging and saving both ask, in words that do not say it was published', () => {
    for (const file of ['launches/calendar.tsx', 'new-launch/manage.modal.tsx']) {
      const source = readFileSync(join(__dirname, '../..', file), 'utf8');
      expect(source, file).toMatch(/mayBeOut\(/);
      expect(source, file).toContain('This post is marked as failed, but it may be live. Look there before you post it again to');
    }
  });

  it('D-217 the list of channels says so when nothing is ticked and nothing waits', () => {
    const source = readFileSync(join(__dirname, '../..', 'new-launch/manage.modal.tsx'), 'utf8');
    expect(source).toMatch(/!!noneTicked && !ids\.length/);
    expect(source).toMatch(/type === 'draft' \|\|\s*existingPosts\.some\(\(p\) => asItIs\(p\) === 'schedule'\)\s*\? undefined\s*: t\('nothing_will_be_posted', 'Nothing will be posted\.'\)/);
  });
});

describe('D-226 drafts on the Schedule screen', () => {
  const version = { integrationId: 'a', name: 'grove', platformName: 'Bluesky', connected: true, caption: 'Hi', settings: null, locked: false };
  const saved = (over: Partial<SavedDraft> = {}): SavedDraft => ({ id: 'd1', masterCaption: 'Hi', localTime: '2099-01-01T09:00', timeZone: 'UTC', media: [], missingFiles: 0, variants: [version], ...over });
  const plan = (over: object = {}) => ({ ok: true, problems: [], variants: [{ integrationId: 'a', unconfirmed: [], issues: [], ...over }] }) as unknown as SchedulePlan;

  it('D-226 a draft is saved without an approval or a yes, which belong to scheduling', () => {
    const body = draftRequest({ a: d({ caption: 'Hi', confirmations: ['X-7'], approvedHash: 'h' }), b: d({ selected: false }) }, '2099-01-01T09:00', 'UTC', { masterCaption: 'Hi', mediaIds: ['f'] });
    expect(body).toEqual({ localTime: '2099-01-01T09:00', timeZone: 'UTC', masterCaption: 'Hi', mediaIds: ['f'], variants: [{ integrationId: 'a', caption: 'Hi', locked: false }] });
  });

  it('D-226 an opened draft is not approved, and what is gone from it is named', () => {
    const draft = saved({ missingFiles: 2, variants: [version, { ...version, integrationId: 'b', name: 'old', connected: false }] });
    expect(draftsOf(draft)).toMatchObject({ a: { selected: true, caption: 'Hi', approvedHash: null } });
    expect(Object.keys(draftsOf(draft))).toEqual(['a']);
    expect(openedNote(draft)).toMatch(/Bluesky · old.*2 files/);
    expect(openedNote(saved())).toBeNull();
  });

  it('AR-5.3 only a draft whose whole content is in the list can be approved there', () => {
    expect(openFirst(saved(), undefined)).toBeNull();
    expect(openFirst(saved(), plan())).toBeNull();
    expect(openFirst(saved({ media: [{ id: 'f', path: '/f' }] }), plan())).toMatch(/pictures or a video/);
    expect(openFirst(saved({ variants: [] }), undefined)).toMatch(/Pick a channel/);
    expect(openFirst(saved(), plan({ unconfirmed: ['X-7'] }))).toMatch(/asks you a question/);
  });

  it('AR-2.3 the post says which draft it came from, and only then', () => {
    expect(buildRequest({}, '2099-01-01T09:00', 'UTC', { masterCaption: '', mediaIds: [], draftId: 'd1' })).toHaveProperty('draftId', 'd1');
    expect(buildRequest({}, '2099-01-01T09:00', 'UTC', { masterCaption: '', mediaIds: [] })).not.toHaveProperty('draftId');
  });

  it('D-226 the example table names a channel that takes text, quoted', () => {
    const channel = (over: Partial<ScheduleChannelItem>) => ({ name: 'grove', platformName: 'Bluesky', canPublish: true, posting: false, ...over }) as ScheduleChannelItem;
    const table = exampleTable([channel({ platformName: 'TikTok', posting: true }), channel({ name: 'my "grove"' })]);
    expect(table).toMatch(/^date,time,channel,text\r\n\d{4}-\d{2}-\d{2},09:30,"Bluesky: my ""grove""",/);
  });
});
