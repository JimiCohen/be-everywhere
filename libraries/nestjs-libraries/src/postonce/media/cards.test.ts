import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getProfile } from '../profiles';
import sharp from 'sharp';
import { cardMarkup, documentFromPictures, pdfPageCount, quoteCard } from './cards';
import { probeMedia } from './ffmpeg';
import { Fixture, makeFixtures, removeTempDirs } from './test-fixtures';

let fixtures: Fixture[];
let out: string;
const fx = (name: string) => fixtures.find((f) => f.name === name)!.path;
const pictures = () => fixtures.filter((f) => f.kind === 'image' && f.name !== 'noise-large.jpg').map((f) => f.path);

afterAll(() => removeTempDirs(fixtures, out));

beforeAll(async () => {
  fixtures = await makeFixtures();
  out = mkdtempSync(join(tmpdir(), 'postonce-cards-'));
}, 120_000);

describe('quote cards (ALL-13)', () => {
  it('ALL-13 text-only for Instagram becomes a checked JPEG card at the recommended size', async () => {
    const r = await quoteCard('Post once. Every platform gets a native version.', 'instagram', 'image', out);
    expect(r.status).toBe('ready');
    const p = await probeMedia(r.path!);
    expect(p.info).toMatchObject({ mime: 'image/jpeg', width: 1080, height: 1350 });
    expect(r.changes[0]).toMatchObject({ ruleId: 'ALL-13' });
    expect(r.changes[0].description).toMatch(/word for word/);
  }, 30_000);

  it('ALL-13 text too long for a readable card is refused whole, never shortened', async () => {
    const r = await quoteCard('word '.repeat(600), 'instagram', 'image', out);
    expect(r.status).toBe('needs_attention');
    expect(r.issues[0].message).toMatch(/too long.*nothing is cut/);
    expect(r.path).toBeUndefined();
  }, 60_000);

  it('ALL-13 no card for empty text or for a format that takes no picture', async () => {
    expect((await quoteCard('   ', 'instagram', 'image', out)).status).toBe('needs_attention');
    const r = await quoteCard('hello', 'tiktok', 'video', out);
    expect(r.status).toBe('needs_attention');
    expect(r.issues[0].message).toMatch(/does not take a picture/);
  }, 60_000);

  it('ALL-13 markup in the text is drawn as text, not read as markup', async () => {
    expect(cardMarkup('5 < 7 & <b>x</b>', '#fff')).toBe('<span foreground="#fff">5 &lt; 7 &amp; &lt;b&gt;x&lt;/b&gt;</span>');
    // the card font is already bold, so if "<b>x</b>" were read as markup it would draw exactly like "x"
    const tagged = await quoteCard('<b>x</b>', 'instagram', 'image', out);
    const plain = await quoteCard('x', 'instagram', 'image', out);
    const pixels = async (p: string) => (await sharp(p).raw().toBuffer()).toString('base64');
    expect(await pixels(tagged.path!)).not.toBe(await pixels(plain.path!));
  }, 30_000);

  it('ALL-13 invisible control characters are refused, not dropped', async () => {
    const r = await quoteCard('hello\u0000world', 'instagram', 'image', out);
    expect(r.issues[0].message).toMatch(/control characters/);
  }, 60_000);
});

describe('LinkedIn document carousel (AR-4.11, LI-12)', () => {
  it('AR-4.11 six pictures make a six-page PDF within the profile limits', async () => {
    const six = pictures().slice(0, 6);
    expect(six).toHaveLength(6);
    const r = await documentFromPictures(six, 'linkedin', 'document', out);
    expect(r.status).toBe('ready');
    const pdf = readFileSync(r.path!);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfPageCount(pdf)).toBe(6);
    const fmt = getProfile('linkedin')!.formats.document!;
    expect(pdf.length).toBeLessThanOrEqual(fmt.images!.maxBytes!.value);
    expect(6).toBeLessThanOrEqual(fmt.maxPages!.value);
    expect(r.changes.map((c) => c.ruleId)).toContain('LI-12');
    expect(r.issues).toEqual([]);
  }, 60_000);

  it('LI-12 pages are 1080 wide and taller when most pictures are portrait', async () => {
    const r = await documentFromPictures([fx('portrait-3x4.jpg'), fx('tall.png'), fx('square.webp')], 'linkedin', 'document', out);
    expect(r.status).toBe('ready');
    expect(readFileSync(r.path!).toString('latin1')).toMatch(/\/MediaBox \[0 0 1080 1350\]/);
  }, 30_000);

  it('LI-12 fewer than five pages is a warning, not a block', async () => {
    const r = await documentFromPictures([fx('square.webp'), fx('wide.jpg')], 'linkedin', 'document', out);
    expect(r.status).toBe('ready');
    expect(r.issues).toEqual([expect.objectContaining({ ruleId: 'LI-12', severity: 'warn' })]);
  }, 30_000);

  it('AR-4.11 a video page, or a platform that takes no PDF, is refused', async () => {
    const v = await documentFromPictures([fx('square.webp'), fx('landscape.mp4')], 'linkedin', 'document', out);
    expect(v.issues[0].message).toMatch(/video/);
    const x = await documentFromPictures([fx('square.webp')], 'x', 'image', out);
    expect(x.issues[0].message).toMatch(/does not take a PDF/);
  }, 30_000);

  it('AR-4.11 the page count reads both the page objects and the page tree, and distrusts a mismatch', () => {
    // a minimal hand-written PDF (not from pdfkit) with two pages
    const two = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF');
    expect(pdfPageCount(two)).toBe(2);
    const lying = Buffer.from(two.toString('latin1').replace('/Count 2', '/Count 3'));
    expect(pdfPageCount(lying)).toBe(-1);
  });
});
