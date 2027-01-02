import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moveFiles, type AddressRow, type MoveFilesDeps } from './move-files';

const SITE = 'https://beeverywhere.org';
const FOLDER = '/2026/12/25';
const at = (name: string) => `${SITE}/uploads${FOLDER}/${name}`;

/** A bucket that keeps what is put, and gives it back at a signed and at a public address. */
function bucket(over: { publicStatus?: number } = {}) {
  const kept = new Map<string, { body: Buffer; type?: string }>();
  const puts: string[] = [];
  const server: Server = createServer((req, res) => {
    const [, door, name] = req.url!.split('/');
    if (req.method === 'PUT' && door === 'put') {
      // as S3: an upload has to say its length
      if (!req.headers['content-length']) return void res.writeHead(411).end();
      const parts: Buffer[] = [];
      req.on('data', (d) => parts.push(d));
      req.on('end', () => {
        kept.set(name, { body: Buffer.concat(parts), type: req.headers['content-type'] });
        puts.push(name);
        res.writeHead(200).end();
      });
      return;
    }
    const file = kept.get(name);
    if (!file || (door === 'public' && over.publicStatus)) return void res.writeHead(over.publicStatus && file ? over.publicStatus : 404).end();
    if (req.headers.range) return void res.writeHead(206, { 'content-range': `bytes 0-0/${file.body.length}` }).end(file.body.subarray(0, 1));
    res.writeHead(200, { 'content-length': file.body.length }).end(req.method === 'HEAD' ? undefined : file.body);
  });
  return { kept, puts, server, over };
}

describe('D-212 the files on the disk go to the bucket, and their addresses with them', () => {
  let folder: string;
  let b: ReturnType<typeof bucket>;
  let base: string;
  const lines: string[] = [];

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'move-files-'));
    mkdirSync(join(folder, FOLDER), { recursive: true });
    for (const name of ['a1.png', 'b2.mp4']) writeFileSync(join(folder, FOLDER, name), `bytes of ${name}`);
    b = bucket();
    await new Promise<void>((done) => b.server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(b.server.address() as AddressInfo).port}`;
    lines.length = 0;
  });
  afterEach(async () => {
    await new Promise((done) => b.server.close(done));
    rmSync(folder, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const setup = (rows: (AddressRow & { text: string })[], over: Partial<MoveFilesDeps> = {}) => {
    const deps: MoveFilesDeps = {
      apply: true,
      site: SITE,
      folder,
      bucket: {
        signUploadUrl: async (name) => `${base}/put/${name}`,
        signDownloadUrl: async (name) => `${base}/get/${name}`,
        publicUrl: (name) => `${base}/public/${name}`,
      },
      rows: async () => structuredClone(rows),
      replace: async (row, text) => {
        const found = rows.find((r) => r.table === row.table && r.id === row.id && r.column === row.column && r.text === row.text);
        if (found) found.text = text;
        return !!found;
      },
      print: (line) => lines.push(line),
      ...over,
    };
    return { rows, go: () => moveFiles(deps) };
  };
  const media = (text: string, id = 'm1'): AddressRow => ({ table: 'media', id, column: 'path', text, waits: false });

  it('D-212 without --apply nothing is copied and nothing is written', async () => {
    const { rows, go } = setup([media(at('a1.png'))], { apply: false });
    expect(await go()).toBe(false);
    expect(b.puts).toEqual([]);
    expect(rows[0].text).toBe(at('a1.png'));
    expect(lines.join('\n')).toMatch(/1 file.*1 place/s);
    expect(lines.join('\n')).toMatch(/Dry run: nothing was changed/);
  });

  it('D-212 every address in a row is moved, words around it stay, and the file is the same', async () => {
    const image = JSON.stringify([{ id: 'm1', path: at('a1.png'), thumbnail: at('b2.mp4') }, { path: 'https://elsewhere.test/uploads/2026/12/25/a1.png' }]);
    const { rows, go } = setup([media(at('a1.png')), { table: 'post', id: 'p1', column: 'image', text: image, waits: false }]);
    expect(await go()).toBe(true);
    expect(rows[0].text).toBe(`${base}/public/a1.png`);
    expect(JSON.parse(rows[1].text)).toEqual([{ id: 'm1', path: `${base}/public/a1.png`, thumbnail: `${base}/public/b2.mp4` }, { path: 'https://elsewhere.test/uploads/2026/12/25/a1.png' }]);
    expect(b.kept.get('a1.png')).toEqual({ body: Buffer.from('bytes of a1.png'), type: 'image/png' });
    expect(b.kept.get('b2.mp4')!.type).toBe('video/mp4');
  });

  it('D-212 a second run copies nothing again and changes nothing', async () => {
    const { rows, go } = setup([media(at('a1.png'))]);
    await go();
    const after = structuredClone(rows);
    // one row of a post that was waiting, for a file that is there already
    rows.push(media(at('a1.png'), 'm2'));
    expect(await go()).toBe(true);
    expect(b.puts).toEqual(['a1.png']);
    expect(rows[0]).toEqual(after[0]);
    expect(rows[1].text).toBe(`${base}/public/a1.png`);
  });

  it('AR-5.3 a post that is approved and not out yet keeps its addresses, because the approval is bound to them', async () => {
    const { rows, go } = setup([media(at('a1.png')), { table: 'post', id: 'p1', column: 'image', text: JSON.stringify([{ path: at('b2.mp4') }]), waits: true }]);
    expect(await go()).toBe(false);
    expect(rows[0].text).toBe(`${base}/public/a1.png`);
    expect(rows[1].text).toContain(at('b2.mp4'));
    expect(lines.join('\n')).toMatch(/1 place belongs to a post that is not finished/);
    expect(lines.join('\n')).toMatch(/Do not empty the disk/);
  });

  it('D-212 a file that is not on the disk keeps its address and is named', async () => {
    const { rows, go } = setup([media(at('a1.png')), media(at('c3.png'), 'gone')]);
    expect(await go()).toBe(false);
    expect(rows[1].text).toBe(at('c3.png'));
    expect(lines.join('\n')).toMatch(/media gone/);
  });

  it('D-212 when the public address does not give the file, no row is changed', async () => {
    b.over.publicStatus = 403;
    const { rows, go } = setup([media(at('a1.png'))]);
    expect(await go()).toBe(false);
    expect(rows[0].text).toBe(at('a1.png'));
    expect(lines.join('\n')).toMatch(/public address.*403/i);
  });

  it('D-212 an address in another form is left and counted, so nobody believes all is moved', async () => {
    const { rows, go } = setup([media('https://old.test/uploads/2026/12/25/a1.png')]);
    expect(await go()).toBe(true);
    expect(rows[0].text).toBe('https://old.test/uploads/2026/12/25/a1.png');
    expect(lines.join('\n')).toMatch(/1 place names an address with \/uploads\/ that is not one of ours: media/);
  });

  it('D-212 a row that somebody changed meanwhile is left and said', async () => {
    const { go } = setup([media(at('a1.png'))], { replace: async () => false });
    expect(await go()).toBe(false);
    expect(lines.join('\n')).toMatch(/changed meanwhile/);
  });

  it('D-212 two files of one name in two folders are not put on top of each other', async () => {
    mkdirSync(join(folder, '2026/12/26'), { recursive: true });
    writeFileSync(join(folder, '2026/12/26/a1.png'), 'another');
    const { rows, go } = setup([media(at('a1.png')), media(`${SITE}/uploads/2026/12/26/a1.png`, 'm2')]);
    expect(await go()).toBe(false);
    expect(b.puts).toEqual([]);
    expect(rows[0].text).toBe(at('a1.png'));
  });

  it('D-212 it does nothing before the app uses the bucket, or where the disk is not', async () => {
    const early = setup([media(at('a1.png'))], { bucket: null });
    expect(await early.go()).toBe(false);
    expect(lines.join('\n')).toMatch(/STORAGE_PROVIDER/);
    const elsewhere = setup([media(at('a1.png'))], { folder: join(folder, 'missing') });
    expect(await elsewhere.go()).toBe(false);
    expect(lines.join('\n')).toMatch(/web machine/);
    expect(b.puts).toEqual([]);
  });
});
