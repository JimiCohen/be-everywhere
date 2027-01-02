import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import { BadBody, RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';

/**
 * D-080 (AR-2.3): PostOnce writes an upstream `Post` row for every target it publishes. Upstream's
 * calendar, "post now", public API and missed-posts sweep can all start upstream's post workflow
 * for any row, DRAFT or not. These tests prove that workflow never sends a PostOnce row: every
 * version loads its posts through `getPost` or `getPostsList` before publishing, and both treat
 * a PostOnce row as absent.
 */

const OWNED = 'post_owned_by_postonce';
const row = (id: string) => ({ id, state: 'QUEUE', deletedAt: null, parentPostId: null, intervalInDays: null, publishDate: new Date() });

function activity() {
  const stateChanges: string[] = [];
  const postService = {
    getPostById: async (id: string) => row(id),
    getPostsRecursively: async (id: string) => [row(id)],
    changeState: async (id: string) => {
      stateChanges.push(id);
    },
  };
  const postOnce = { ownsUpstreamPost: async (id: string) => id === OWNED };
  // D-169: what leaves an activity is encrypted; not what this test looks at
  const integrationService = { encryptTokens: (integration: unknown) => integration };
  const a = new PostActivity(
    postService as never,
    null as never,
    null as never,
    integrationService as never,
    null as never,
    null as never,
    null as never,
    null as never,
    postOnce as never
  );
  return { a, stateChanges };
}

describe('D-080 upstream workflows never publish a PostOnce row', () => {
  it('getPost treats a PostOnce row as missing, even when the calendar queued it', async () => {
    const { a } = activity();
    expect(await a.getPost('org', OWNED)).toBe(false);
    expect(await a.getPost('org', 'post_upstream')).toMatchObject({ id: 'post_upstream' });
  });

  it('getPostsList returns nothing to publish for a PostOnce row', async () => {
    const { a } = activity();
    expect(await a.getPostsList('org', OWNED)).toEqual([]);
    expect(await a.getPostsList('org', 'post_upstream')).toHaveLength(1);
  });

  it('a stopped workflow does not mark the PostOnce row as failed or published', async () => {
    const { a, stateChanges } = activity();
    await a.changeState(OWNED, 'ERROR', 'No Post');
    await a.changeState('post_upstream', 'ERROR', 'No Post');
    expect(stateChanges).toEqual(['post_upstream']);
  });

  it('every post workflow version loads its posts through the guarded activities before publishing', () => {
    const dir = resolve(__dirname, '../../../../../apps/orchestrator/src/workflows');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith('.ts')) files.push(join(d, e.name));
      }
    };
    walk(dir);
    const publishing = files.filter((f) => /await postSocial(Pending)?\(/.test(readFileSync(f, 'utf8')));
    expect(publishing.length).toBeGreaterThan(5);
    for (const f of publishing) {
      const src = readFileSync(f, 'utf8');
      const load = Math.min(...['await getPost(', 'await getPostsList('].map((c) => src.indexOf(c)).filter((i) => i >= 0));
      const send = src.search(/await postSocial(Pending)?\(/);
      expect(Number.isFinite(load) && load < send, f).toBe(true);
      // the loaded list is what gets published: an empty list stops the workflow
      expect(src.includes('getPostsList('), f).toBe(true);
    }
  });
});

/** The workflow sends a comment again after every failure it does not know, up to five times; `bad_body` ends it. */
describe('D-214 a comment of the Calendar is not sent again when nobody knows whether it arrived', () => {
  const commenting = (over: { comment?: () => Promise<unknown>; prepare?: () => Promise<unknown>; suspended?: () => Promise<boolean> }) => {
    const sent: string[] = [];
    const a = new PostActivity(
      { updateTags: over.prepare ?? (async (_org: string, posts: unknown) => posts), updateMedia: async () => [] } as never,
      null as never,
      { getSocialIntegration: () => ({ editor: 'normal', comment: async (_id: string, postId: string) => (sent.push(postId), over.comment ? over.comment() : [{ id: 'c1' }]) }) } as never,
      { decryptTokens: async (integration: unknown) => integration } as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      { isSuspended: over.suspended ?? (async () => false) } as never
    );
    const channel = { organizationId: 'org', internalId: 'i', token: 'secret-token', providerIdentifier: 'mastodon' };
    const end = a.postComment('p1', undefined, channel as never, [{ id: 'c1', content: 'A comment', settings: '{}', image: '[]' }] as never).catch((err) => err);
    return { sent, end };
  };
  const dropped = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

  it('D-214 a dropped connection ends it, and the person is told to look first', async () => {
    for (const err of [dropped('ECONNRESET'), dropped('UND_ERR_HEADERS_TIMEOUT'), new SyntaxError('Unexpected end of JSON input'), 'odd']) {
      const { end, sent } = commenting({ comment: () => Promise.reject(err) });
      expect(await end).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/The comment may be live, so look there/) });
      expect(JSON.stringify(await end)).not.toContain('secret-token');
      expect(sent).toEqual(['p1']);
    }
  });

  it('D-214 what the platform said itself stays as it is: a refusal, and a login that has to be renewed', async () => {
    for (const err of [new BadBody('mastodon', '{}', '{}', 'Too long'), new RefreshToken('mastodon', '{}', '{}', 'Expired')]) {
      expect(await commenting({ comment: () => Promise.reject(err) }).end).toBe(err);
    }
  });

  it('D-214 trouble before the platform is asked may be tried again: nothing was sent', async () => {
    const away = new Error('database away');
    const { end, sent } = commenting({ prepare: () => Promise.reject(away) });
    expect(await end).toBe(away);
    expect(sent).toEqual([]);
  });

  it('D-194 a comment of a suspended workspace is not sent, also when that cannot be read', async () => {
    for (const suspended of [async () => true, async () => Promise.reject(new Error('database away'))]) {
      const { end, sent } = commenting({ suspended });
      expect(await end).toBeInstanceOf(Error);
      expect(sent).toEqual([]);
    }
  });

  it('D-214 a comment that goes well gives its answer', async () => {
    expect(await commenting({}).end).toEqual([{ id: 'c1' }]);
  });
});
