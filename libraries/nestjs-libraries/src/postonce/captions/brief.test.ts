import { describe, expect, it } from 'vitest';
import { briefHash, extractNumbers, getBrief, MemoryBriefCache, normalizeNumber } from './brief';
import { RecordedLlm } from './llm/recorded.llm';

const master = {
  masterCaption:
    'We planted 1,200 trees in Kenya with @treegens this spring. "Every tree is a promise," said Amina Odhiambo. 40% were fruit trees. Report: https://treegens.org/report #climate',
  link: 'https://treegens.org/donate',
  brandFacts: ['Treegens is a nonprofit founded in 2019.'],
};

const reply = JSON.stringify({
  summary: 'Spring tree planting results in Kenya.',
  facts: ['1,200 trees were planted in Kenya this spring', '40% were fruit trees', 'The project was funded by the United Nations', '2,000 trees planted in Kenya'],
  claims: ['Every tree is a promise'],
  names: ['Kenya', 'Amina Odhiambo', 'Treegens', 'Elon Musk'],
  quotes: ['Every tree is a promise', 'Trees save the planet'],
});

describe('Content brief (NEXT step 2): extracted once, cached by hash', () => {
  it('AR-8.3 numbers, links, handles and hashtags are read by code from the source, not by the model', async () => {
    const { brief } = await getBrief(master, new RecordedLlm([{ stage: 'brief', reply }]), new MemoryBriefCache());
    expect(brief.numbers).toEqual(expect.arrayContaining(['1200', '40', '2019']));
    expect(brief.links).toEqual(['https://treegens.org/report', 'https://treegens.org/donate']);
    expect(brief.mentions).toEqual(['treegens']);
    expect(brief.hashtags).toEqual(['climate']);
  });

  it('AR-8.3 the brief keeps only names and quotes that are really in the source', async () => {
    const { brief, dropped } = await getBrief(master, new RecordedLlm([{ stage: 'brief', reply }]), new MemoryBriefCache());
    expect(brief.names).toEqual(['Kenya', 'Amina Odhiambo', 'Treegens']);
    expect(brief.quotes).toEqual(['Every tree is a promise']);
    expect(dropped).toEqual([
      'fact: The project was funded by the United Nations',
      'fact: 2,000 trees planted in Kenya',
      'name: Elon Musk',
      'quote: Trees save the planet',
    ]);
    expect(brief.facts).toEqual(['1,200 trees were planted in Kenya this spring', '40% were fruit trees']);
  });

  it('AR-8.3 a summary that does not trace to the source is dropped, not passed on to generation', async () => {
    const r = JSON.stringify({ ...JSON.parse(reply), summary: 'A record-setting global campaign backed by celebrities.' });
    const { brief, dropped } = await getBrief(master, new RecordedLlm([{ stage: 'brief', reply: r }]), new MemoryBriefCache());
    expect(brief.summary).toBe('');
    expect(dropped).toContain('summary: A record-setting global campaign backed by celebrities.');
  });

  it('NEXT-2 the second call for the same source hits the cache and makes no model call', async () => {
    const cache = new MemoryBriefCache();
    const llm = new RecordedLlm([{ stage: 'brief', reply }]);
    const a = await getBrief(master, llm, cache);
    const b = await getBrief(master, llm, cache);
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(b.hash).toBe(a.hash);
    expect(llm.calls).toHaveLength(1);
  });

  it('NEXT-2 the hash changes with the caption, the link or the brand facts, not with brand fact order', () => {
    const h = briefHash(master);
    expect(briefHash({ ...master, masterCaption: master.masterCaption + '!' })).not.toBe(h);
    expect(briefHash({ ...master, link: undefined })).not.toBe(h);
    expect(briefHash({ ...master, brandFacts: [] })).not.toBe(h);
    expect(briefHash({ ...master, brandFacts: ['b', 'a'] })).toBe(briefHash({ ...master, brandFacts: ['a', 'b'] }));
  });

  it('AR-8.3 a brief reply that is not the expected JSON is an error, never an empty brief', async () => {
    await expect(getBrief(master, new RecordedLlm([{ stage: 'brief', reply: 'no' }]), new MemoryBriefCache())).rejects.toThrow(/brief/);
  });

  it('AR-8.5 a post that contains a token is refused before any brief call reaches the model', async () => {
    const llm = new RecordedLlm([{ stage: 'brief', reply }]);
    const leaky = { ...master, masterCaption: master.masterCaption + ' ghp_abcdefghijklmnopqrstuvwxyz0123456789' };
    await expect(getBrief(leaky, llm, new MemoryBriefCache())).rejects.toThrow(/looks like a GitHub token/);
    expect(llm.calls).toHaveLength(0);
  });
});

describe('number reading used by the brief and the fidelity check', () => {
  it('AR-8.3 reads thousands separators, decimals, percents and currency as plain numbers', () => {
    expect(extractNumbers('1,200 trees, 3.5 km, 40%, $25 and 2x more')).toEqual(['1200', '3.5', '40', '25', '2']);
  });
  it('AR-8.3 ignores digits inside links, hashtags and handles', () => {
    expect(extractNumbers('see https://x.com/a/status/123 #web3 @user42')).toEqual([]);
  });
  it('AR-8.3 normalizes trailing zeros after a decimal point', () => {
    expect(normalizeNumber('3.50')).toBe('3.5');
    expect(normalizeNumber('1.200.000')).toBe('1200000');
  });
});
