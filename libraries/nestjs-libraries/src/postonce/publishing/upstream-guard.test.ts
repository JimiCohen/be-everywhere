import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';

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
