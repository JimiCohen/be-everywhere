import { describe, expect, it } from 'vitest';
import { getProfile } from '../profiles';
import { jpeg, mp4 } from '../validators/test-helpers';
import { ownerVoiceProfile } from '../voice/voice-profile';
import type { ContentBrief } from './brief';
import { fieldPlan, generatePost, generateVariant, GenerateVariantInput, MAX_REPAIRS } from './generate';
import { RecordedLlm } from './llm/recorded.llm';
import { loadPlaybook, playbookRuleIds, playbooksDir } from './playbook';

const source = { masterCaption: 'We planted 1,200 trees in Kenya this spring. Proud of this team.', brandFacts: [] };
const brief: ContentBrief = {
  version: 1,
  summary: 'Spring planting in Kenya',
  facts: ['1,200 trees planted in Kenya this spring'],
  claims: ['Proud of the team'],
  names: ['Kenya'],
  quotes: [],
  numbers: ['1200'],
  links: [],
  mentions: [],
  hashtags: [],
};

const reply = (caption: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ caption, fields: {}, explanation: ['X-2: one tight line under 240.', 'X-4: no hashtags.'], ...extra });
const thReply = (caption: string) =>
  JSON.stringify({ caption, fields: {}, explanation: ['TH-2: one tight paragraph.', 'TH-3: no topic tag needed.'] });
const CLEAN = '{"additions":[]}';

function input(platform: string, over: Partial<GenerateVariantInput> = {}): GenerateVariantInput {
  return {
    platform,
    format: 'text',
    source,
    brief,
    voice: ownerVoiceProfile,
    playbook: loadPlaybook(platform),
    intent: 'value_first',
    media: [],
    options: {},
    ownerFields: {},
    handles: [],
    knownHandles: new Set(),
    siblings: [],
    recentHashes: new Set(),
    ...over,
  };
}

describe('Generation driven by the playbook and the voice profile', () => {
  it('AR-8.1 every generation prompt carries the voice profile and the owner seed rules', async () => {
    const llm = new RecordedLlm([{ stage: 'generate', reply: reply('1,200 trees in Kenya this spring.') }, { stage: 'fidelity', reply: CLEAN }]);
    await generateVariant(input('x'), llm);
    const system = llm.calls[0].messages[0].content;
    expect(system).toContain('Never use the em dash (—)');
    expect(system).toContain('Say "Record Breaker", never "Record Holder"');
    expect(system).toContain('Conversational');
  });

  it('caption rule: one generation per platform from playbooks/<platform>.md, with limits read from the profile', async () => {
    const llm = new RecordedLlm([{ stage: 'generate', reply: reply('1,200 trees in Kenya this spring.') }, { stage: 'fidelity', reply: CLEAN }]);
    await generateVariant(input('x'), llm);
    const system = llm.calls[0].messages[0].content;
    expect(system).toContain('X-7');
    expect(system).toContain('ALL-1');
    expect(system).toContain(`caption: at most ${getProfile('x')!.caption.maxLength!.value} (x-weighted)`);
    expect(llm.calls[0].tag).toBe('x');
  });

  it('AR-8.3 the prompt tells the model never to invent content and includes the brief', async () => {
    const llm = new RecordedLlm([{ stage: 'generate', reply: reply('1,200 trees in Kenya this spring.') }, { stage: 'fidelity', reply: CLEAN }]);
    await generateVariant(input('x'), llm);
    expect(llm.calls[0].messages[0].content).toContain('Never invent content');
    expect(llm.calls[0].messages[1].content).toContain('1,200 trees planted in Kenya this spring');
  });

  it('caption rule: a first-try pass is ready, typed, with the explanation lines', async () => {
    const llm = new RecordedLlm([{ stage: 'generate', reply: reply('1,200 trees in Kenya this spring.') }, { stage: 'fidelity', reply: CLEAN }]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('ready');
    expect(g.attempts).toBe(1);
    expect(g.variant).toMatchObject({ platform: 'x', format: 'text', caption: '1,200 trees in Kenya this spring.', fields: {} });
    expect(g.explanation).toEqual(['X-2: one tight line under 240.', 'X-4: no hashtags.']);
    expect(g.fidelity?.ok).toBe(true);
  });
});

describe('validate in code, then repair (max 3 tries, then needs_attention)', () => {
  it('AR-8.6 an em dash from the model is caught in code and repaired', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya — this spring.') },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('ready');
    expect(g.attempts).toBe(2);
    const repairAsk = llm.calls[1].messages.at(-1)!.content;
    expect(repairAsk).toContain('[AR-8.6]');
    expect(repairAsk).toContain('em dash');
  });

  it('AR-8.6 "Record Holder" is repaired to the owner wording', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('Record Holder energy: 1,200 trees in Kenya.') },
      { stage: 'repair', reply: reply('Record Breaker energy: 1,200 trees in Kenya.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('ready');
    expect(llm.calls[1].messages.at(-1)!.content).toContain('Say "Record Breaker"');
  });

  it(`caption rule: after ${MAX_REPAIRS} failed repairs the variant needs attention, kept whole, never truncated`, async () => {
    const long = '1,200 trees in Kenya this spring. '.repeat(12).trim();
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply(long) },
      { stage: 'repair', reply: reply(long) },
      { stage: 'repair', reply: reply(long) },
      { stage: 'repair', reply: reply(long) },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('needs_attention');
    expect(g.attempts).toBe(1 + MAX_REPAIRS);
    expect(g.variant.caption).toBe(long);
    expect(g.issues.some((i) => i.ruleId === 'X-1' && i.severity === 'block')).toBe(true);
    expect(llm.unused).toEqual([]);
  });

  it('caption rule: a reply that is not the JSON shape is repaired, not used as text', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: 'Here is a caption: trees!' },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('ready');
    expect(llm.calls[1].messages.at(-1)!.content).toContain('ENGINE-FORMAT');
  });

  it('caption rule: explanations need 2 to 3 lines citing real playbook rule IDs', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring.', { explanation: ['X-99: made up rule.'] }) },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    const ask = llm.calls[1].messages.at(-1)!.content;
    expect(ask).toContain('ENGINE-EXPLAIN');
    expect(ask).toContain('X-99');
    expect(g.status).toBe('ready');
  });

  it('caption rule: a field the platform does not have is rejected; owner fields are never written by the model', async () => {
    const plan = fieldPlan('pinterest');
    expect(plan.owner).toEqual(expect.arrayContaining(['board_id', 'link']));
    expect(plan.writable).toEqual(expect.arrayContaining(['title', 'alt_text']));
    expect(plan.writable).not.toContain('board_id');
    expect(fieldPlan('threads').writable).toContain('topic_tag');
    expect(fieldPlan('facebook').writable).toContain('first_comment');

    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring.', { fields: { hashtags_block: '#trees' } }) },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(llm.calls[1].messages.at(-1)!.content).toContain('ENGINE-FIELD');
    expect(g.variant.fields).toEqual({});
  });

  it('PIN-4 owner fields are merged in after generation and skipped by the fidelity check', async () => {
    const pinReply = JSON.stringify({
      caption: '1,200 trees went into the ground in Kenya this spring.',
      fields: { title: 'Tree planting in Kenya', alt_text: 'Rows of young trees in Kenya' },
      explanation: ['PIN-2: keyword first in the title.', 'PIN-5: links to the source page.'],
    });
    const llm = new RecordedLlm([{ stage: 'generate', reply: pinReply }, { stage: 'fidelity', reply: CLEAN }]);
    const g = await generateVariant(
      input('pinterest', {
        format: 'pin',
        source: { ...source, link: 'https://treegens.org/kenya' },
        brief: { ...brief, links: ['https://treegens.org/kenya'] },
        media: [jpeg({ width: 1000, height: 1500, fileName: 'kenya-trees.jpg' })],
        ownerFields: { board_id: '549755885175', link: 'https://treegens.org/kenya' },
      }),
      llm,
    );
    expect(g.variant.fields.board_id).toBe('549755885175');
    expect(g.variant.fields.link).toContain('https://treegens.org/kenya');
    expect(g.fidelity?.findings).toEqual([]);
    expect(llm.calls[0].messages[1].content).toContain('Set by the owner, do not write: board_id, link');
  });

  it('AR-8.3 an invented fact found by the fidelity check is sent back for repair', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring, the biggest planting in Africa.') },
      { stage: 'fidelity', reply: '{"additions":[{"text":"the biggest planting in Africa","kind":"claim","field":"caption"}]}' },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('ready');
    expect(llm.calls[2].messages.at(-1)!.content).toContain('[AR-8.3] caption: "the biggest planting in Africa" is not in the master post');
  });

  it('AR-8.3 / D-023 when fidelity cannot be checked the variant needs attention', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: 'fine' },
      { stage: 'fidelity', reply: 'fine' },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('needs_attention');
    expect(g.issues.map((i) => i.ruleId)).toContain('AR-8.3');
  });

  it('AR-8.3 a fidelity finding on a field name the platform does not have is repaired on the caption', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring, the biggest in Africa.') },
      { stage: 'fidelity', reply: '{"additions":[{"text":"the biggest in Africa","kind":"claim","field":"text"}]}' },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('ready');
    expect(llm.calls[2].messages.at(-1)!.content).toContain('[AR-8.3] caption:');
  });

  it('AR-8.3 an invented fact in a platform field (YouTube title) is repaired too', async () => {
    const yt = (title: string) =>
      JSON.stringify({ caption: '', fields: { title, description: '1,200 trees in Kenya this spring.', tags: 'trees,kenya' }, explanation: ['YT-2: title written for YouTube search.', 'ALL-6: value first, no link.'] });
    const llm = new RecordedLlm([
      { stage: 'generate', reply: yt('1,200 trees in Kenya, a world first') },
      { stage: 'fidelity', reply: '{"additions":[{"text":"a world first","kind":"claim","field":"title"}]}' },
      { stage: 'repair', reply: yt('1,200 trees in Kenya this spring') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(input('youtube', { format: 'short', media: [mp4()] }), llm);
    expect(llm.calls[2].messages.at(-1)!.content).toContain('[AR-8.3] title: "a world first"');
    expect(g.variant.fields.title).toBe('1,200 trees in Kenya this spring');
  });

  it('caption rule: words like UTF-8 in an explanation are not mistaken for rule IDs', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring.', { explanation: ['X-1: stays under the limit, counted in UTF-8 terms.', 'X-4: no hashtags.'] }) },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    expect((await generateVariant(input('x'), llm)).status).toBe('ready');
  });

  it('ALL-3 a handle-map label matches whole words only, and unmatched handles are not shown to the model', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya this spring. @tim_k') },
      { stage: 'repair', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const handles = [{ label: 'Tim', handle: 'tim_k' }];
    const src = { masterCaption: 'We planted 1,200 trees in Kenya this spring. It was time.', brandFacts: [] };
    await generateVariant(input('x', { source: src, handles, knownHandles: new Set(['tim_k']) }), llm);
    expect(llm.calls[0].messages[1].content).not.toContain('@tim_k');
    expect(llm.calls[1].messages.at(-1)!.content).toContain('@tim_k');
  });

  it('caption rule: a later reply that is not JSON does not wipe the last real draft', async () => {
    const long = '1,200 trees in Kenya this spring. '.repeat(12).trim();
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply(long) },
      { stage: 'repair', reply: 'oops' },
      { stage: 'repair', reply: 'oops' },
      { stage: 'repair', reply: 'oops' },
    ]);
    const g = await generateVariant(input('x'), llm);
    expect(g.status).toBe('needs_attention');
    expect(g.variant.caption).toBe(long);
    expect(g.attempts).toBe(4);
  });

  it('caption rule: media problems are not sent to the model: needs attention at once', async () => {
    const llm = new RecordedLlm([{ stage: 'generate', reply: reply('1,200 trees in Kenya this spring.') }]);
    const g = await generateVariant(input('x', { format: 'image', media: [jpeg({ width: 0, height: 0 })] }), llm);
    expect(g.status).toBe('needs_attention');
    expect(g.attempts).toBe(1);
    expect(llm.calls).toHaveLength(1);
  });

  it('X-7 a confirmation (link price) is left to the owner, not repaired away', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', reply: reply('1,200 trees in Kenya. https://treegens.org/kenya') },
      { stage: 'fidelity', reply: CLEAN },
    ]);
    const g = await generateVariant(
      input('x', { intent: 'ask', source: { ...source, link: 'https://treegens.org/kenya' }, brief: { ...brief, links: ['https://treegens.org/kenya'] } }),
      llm,
    );
    expect(g.status).toBe('needs_confirmation');
    expect(g.issues.find((i) => i.ruleId === 'X-7')?.severity).toBe('confirm');
  });

  it('AR-0.2 automatic changes are listed in the explanation with their rule ID', async () => {
    const llm = new RecordedLlm([{ stage: 'generate', reply: thReply('1,200 trees in Kenya this spring #trees #kenya') }, { stage: 'fidelity', reply: CLEAN }]);
    const g = await generateVariant(input('threads'), llm);
    expect(g.variant.caption).toBe('1,200 trees in Kenya this spring');
    expect(g.changes.map((c) => c.ruleId)).toEqual(['TH-3']);
    expect(g.explanation.at(-1)).toMatch(/^TH-3: Hashtags removed \(#trees, #kenya\)/);
  });
});

describe('generatePost: every platform gets its own generation', () => {
  it('ALL-1 later platforms see earlier captions and an identical caption is sent back for repair', async () => {
    const same = '1,200 trees in Kenya this spring.';
    const llm = new RecordedLlm([
      { stage: 'generate', tag: 'x', reply: reply(same) },
      { stage: 'fidelity', tag: 'x', reply: CLEAN },
      { stage: 'generate', tag: 'threads', reply: thReply(same) },
      { stage: 'repair', tag: 'threads', reply: thReply('This spring we got 1,200 trees into the ground in Kenya. Proud of this team.') },
      { stage: 'fidelity', tag: 'threads', reply: CLEAN },
    ]);
    const out = await generatePost(
      [input('x'), input('threads')].map(({ siblings: _s, ...rest }) => rest),
      llm,
    );
    expect(out.map((g) => g.status)).toEqual(['ready', 'ready']);
    expect(llm.calls[2].messages[1].content).toContain(`[x] ${same}`);
    expect(llm.calls[3].messages.at(-1)!.content).toContain('[ALL-1]');
    expect(llm.unused).toEqual([]);
  });

  it('ALL-1 a locked or kept caption counts as already written, so a regenerated platform must not mirror it', async () => {
    const kept = '1,200 trees in Kenya this spring.';
    const llm = new RecordedLlm([
      { stage: 'generate', tag: 'threads', reply: thReply(kept) },
      { stage: 'repair', tag: 'threads', reply: thReply('This spring we got 1,200 trees into the ground in Kenya. Proud of this team.') },
      { stage: 'fidelity', tag: 'threads', reply: CLEAN },
    ]);
    const out = await generatePost([input('threads')].map(({ siblings: _s, ...rest }) => rest), llm, [{ platform: 'x', caption: kept }]);
    expect(out.map((g) => g.status)).toEqual(['ready']);
    expect(llm.calls[0].messages[1].content).toContain(`[x] ${kept}`);
    expect(llm.calls[1].messages.at(-1)!.content).toContain('[ALL-1]');
    expect(llm.unused).toEqual([]);
  });

  it('AR-2.12 a model failure on one platform does not lose the others; a secret still stops the post', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', tag: 'x', reply: reply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', tag: 'x', reply: CLEAN },
    ]);
    const out = await generatePost([input('x'), input('threads')].map(({ siblings: _s, ...rest }) => rest), llm);
    expect(out.map((g) => g.status)).toEqual(['ready', 'needs_attention']);
    expect(out[1].issues[0]).toMatchObject({ ruleId: 'ENGINE-LLM', severity: 'block' });

    const leaky = { ...source, masterCaption: source.masterCaption + ' ghp_abcdefghijklmnopqrstuvwxyz0123456789' };
    await expect(
      generatePost([input('x', { source: leaky })].map(({ siblings: _s, ...rest }) => rest), new RecordedLlm([])),
    ).rejects.toThrow(/GitHub token/);
  });

  it('the playbook directory is found from the code location, or from POSTONCE_PLAYBOOKS_DIR', () => {
    expect(playbooksDir({})).toMatch(/playbooks$/);
    expect(playbooksDir({ POSTONCE_PLAYBOOKS_DIR: '/srv/playbooks' })).toBe('/srv/playbooks');
  });

  it('playbook IDs are read from the playbook text', () => {
    const ids = playbookRuleIds(loadPlaybook('linkedin-page'));
    expect(ids).toEqual(expect.arrayContaining(['ALL-1', 'ALL-12', 'LI-3']));
  });
});
