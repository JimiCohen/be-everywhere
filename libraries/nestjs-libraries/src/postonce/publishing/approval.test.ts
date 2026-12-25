import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from './adapter';
import { approvalHash, approvedContentOf } from './approval';
import { FakeClock, SchedulerHarness } from './testing/harness';
import { MemoryPublishingStore, newTarget } from './testing/memory.store';
import { RecordingPublishAdapter } from './testing/recording.adapter';

const DUE = '2027-01-15T09:00:00.000Z';
let store: MemoryPublishingStore;
let adapter: RecordingPublishAdapter;
let h: SchedulerHarness;

beforeEach(() => {
  store = new MemoryPublishingStore();
  adapter = new RecordingPublishAdapter();
  h = new SchedulerHarness(store, new AdapterRegistry([adapter]), new FakeClock(new Date(DUE)));
});

const approved = (id: string) => newTarget({ id, approvalStatus: 'approved', approvedContentHash: 'hash_approved' });

describe('AR-5.3 approval is bound to a content hash', () => {
  const base = { text: 'Hello & welcome', media: [{ ref: 'media_1', alt: 'a dog' }], settings: { who_can_reply_post: 'everyone' } };

  it('AR-5.3 the same content always gives the same hash, whatever the key order', () => {
    expect(approvalHash(base)).toBe(approvalHash({ settings: { who_can_reply_post: 'everyone' }, media: [{ alt: 'a dog', ref: 'media_1' }], text: 'Hello & welcome' }));
  });

  it('AR-5.3 any edit to text, media order, alt text or settings changes the hash', () => {
    const h0 = approvalHash(base);
    expect(approvalHash({ ...base, text: 'Hello & welcome!' })).not.toBe(h0);
    expect(approvalHash({ ...base, media: [{ ref: 'media_1', alt: 'a cat' }] })).not.toBe(h0);
    expect(approvalHash({ ...base, media: [] })).not.toBe(h0);
    expect(approvalHash({ ...base, settings: { who_can_reply_post: 'following' } })).not.toBe(h0);
    expect(
      approvalHash({ ...base, media: [{ ref: 'b' }, { ref: 'c' }] }),
    ).not.toBe(approvalHash({ ...base, media: [{ ref: 'c' }, { ref: 'b' }] }));
  });

  it('AR-5.3 a stored post maps to approved content by media ID, so a normalised file swap is not an edit', () => {
    const row = { content: 'Hi', image: JSON.stringify([{ id: 'm1', path: '/uploads/a.png', alt: 'x' }]), settings: '{"a":1}' };
    const swapped = { ...row, image: JSON.stringify([{ id: 'm1', path: '/uploads/a-normalised.jpg', alt: 'x' }]) };
    expect(approvalHash(approvedContentOf(row))).toBe(approvalHash(approvedContentOf(swapped)));
    expect(approvalHash(approvedContentOf(row))).not.toBe(approvalHash(approvedContentOf({ ...row, content: 'Hi!' })));
    expect(approvalHash(approvedContentOf(row))).not.toBe(approvalHash(approvedContentOf({ ...row, settings: '{"a":2}' })));
  });

  it('AR-5.3 an unchanged approved post publishes', async () => {
    store.add(approved('t1'));
    expect((await h.engine.publish('t1')).status).toBe('published');
    expect(adapter.publishCalls[0].approvedContentHash).toBe('hash_approved');
  });

  it('AR-5.3 an edit after approval is refused at the claim, the platform is not called, the owner is alerted', async () => {
    store.add(approved('t1'));
    adapter.currentHash = 'hash_edited';
    expect((await h.engine.publish('t1')).status).toBe('needs_attention');
    expect(adapter.publishCalls).toHaveLength(0);
    expect(adapter.totalPosts()).toBe(0);
    const last = store.attempts.at(-1)!;
    expect(last.outcome).toBe('refused');
    expect(last.reason).toMatch(/changed after you approved it/);
    expect(store.alerts.some((a) => a.targetId === 't1' && a.channel === 'email')).toBe(true);
    expect(store.alerts.some((a) => a.targetId === 't1' && a.channel === 'push')).toBe(true);
  });

  it('AR-5.3 race: an edit that lands between the claim check and the send is refused by the adapter, nothing is posted', async () => {
    store.add(approved('t1'));
    adapter.hashAtSend = 'hash_edited_during_claim';
    const r = await h.engine.publish('t1');
    expect(r.status).toBe('failed');
    expect(adapter.totalPosts()).toBe(0);
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(store.alerts.some((a) => a.targetId === 't1')).toBe(true);
  });

  it('AR-5.3 an approved target on an adapter that cannot check content is refused, never sent unchecked', async () => {
    const blind = new RecordingPublishAdapter('x', 'X');
    (blind as { contentHash?: unknown }).contentHash = undefined;
    const hx = new SchedulerHarness(store, new AdapterRegistry([blind]), new FakeClock(new Date(DUE)));
    store.add({ ...approved('t2'), platform: 'x' });
    expect((await hx.engine.publish('t2')).status).toBe('needs_attention');
    expect(blind.publishCalls).toHaveLength(0);
  });

  it('AR-5.3 an approved target without an approval hash is refused, never sent unchecked', async () => {
    store.add(newTarget({ id: 't4', approvalStatus: 'approved', approvedContentHash: null }));
    expect((await h.engine.publish('t4')).status).toBe('needs_attention');
    expect(adapter.publishCalls).toHaveLength(0);
  });

  it('AR-5.3 a target with no approval step is not hash-checked', async () => {
    store.add(newTarget({ id: 't3' }));
    adapter.currentHash = 'anything';
    expect((await h.engine.publish('t3')).status).toBe('published');
  });
});

describe('AR-2.10 platforms that cannot be read back', () => {
  it('AR-2.10 an unverifiable post is never marked verified: it waits for the owner with its link stored', async () => {
    adapter.unverifiable = true;
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    const t = store.targets.get('t1')!;
    expect(t.state).toBe('needs_attention');
    expect(t.verifiedAt).toBeNull();
    expect(t.permalink).toBe(`https://example.test/${t.externalId}`);
    expect(store.alerts.some((a) => a.targetId === 't1')).toBe(true);
    // the owner confirms from the Failure centre
    expect(await h.engine.markDoneManually('org_1', 't1', 'user:owner')).toBe(true);
    expect(store.targets.get('t1')!.state).toBe('done_manually');
    expect(adapter.totalPosts()).toBe(1);
  });

  it('AR-2.10 a permalink returned by the publish call is stored on the target', async () => {
    const withLink = new RecordingPublishAdapter();
    withLink.publish = async (req) => ({ kind: 'published', externalId: `e_${req.targetId}`, permalink: 'https://bsky.app/profile/did/post/1', raw: { httpStatus: 200 } });
    withLink.liveOnVerify = false;
    const hl = new SchedulerHarness(store, new AdapterRegistry([withLink]), new FakeClock(new Date(DUE)));
    store.add(newTarget({ id: 't4' }));
    await hl.engine.publish('t4');
    const t = store.targets.get('t4')!;
    expect(t.state).toBe('published');
    expect(t.permalink).toBe('https://bsky.app/profile/did/post/1');
    expect(t.verifiedAt).toBeNull();
  });
});
