import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { profiles } from './index';
import { PlatformProfile } from './profile.schema';
import strategy from './strategy.json';

const dir = __dirname;
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'strategy.json');
const today = new Date().toISOString().slice(0, 10);

type SourcedValue = { value: unknown; source: string; verified: string; status: string; note?: string };
function sourcedValues(o: unknown, out: SourcedValue[] = []): SourcedValue[] {
  if (Array.isArray(o)) o.forEach((v) => sourcedValues(v, out));
  else if (o && typeof o === 'object') {
    const r = o as Record<string, unknown>;
    if ('value' in r && 'source' in r && 'verified' in r) out.push(r as unknown as SourcedValue);
    Object.values(r).forEach((v) => sourcedValues(v, out));
  }
  return out;
}

describe('D-006 platform limits are data with a source', () => {
  it.each(files)('%s parses against the profile schema and is registered', (f) => {
    const json = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const p = PlatformProfile.parse(json);
    expect(f).toBe(`${p.platform}.json`);
    expect(profiles[p.platform]).toBeDefined();
  });

  it.each(files)('%s: every value has an https source and a past verified date', (f) => {
    for (const v of sourcedValues(JSON.parse(readFileSync(join(dir, f), 'utf8')))) {
      expect(v.source).toMatch(/^https:\/\//);
      expect(v.verified <= today).toBe(true);
    }
  });

  it.each(files)('%s: every value not read on an official page says why in a note', (f) => {
    for (const v of sourcedValues(JSON.parse(readFileSync(join(dir, f), 'utf8')))) {
      if (v.status !== 'official') expect(v.note, JSON.stringify(v)).toBeTruthy();
    }
  });

  it('every platform with playbook rules has a profile', () => {
    for (const platform of Object.keys(strategy.prefixes)) expect(profiles[platform], platform).toBeDefined();
  });
});
