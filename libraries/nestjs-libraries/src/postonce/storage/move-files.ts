import axios from 'axios';
import { createReadStream, existsSync, statSync } from 'fs';
import mime from 'mime-types';
import { join } from 'path';

/** One column of one row that names files on the disk. `waits`: a post whose approval is bound to its addresses and that is not out yet (AR-5.3). */
export interface AddressRow {
  table: string;
  id: string;
  column: string;
  text: string;
  waits: boolean;
}

export interface MoveFilesDeps {
  apply: boolean;
  /** FRONTEND_URL */
  site: string;
  /** the upload folder on this machine */
  folder: string;
  /** null while the app still stores its files on the disk */
  bucket: { signUploadUrl(name: string, type: string): Promise<string>; signDownloadUrl(name: string): Promise<string>; publicUrl(name: string): string } | null;
  rows: () => Promise<AddressRow[]>;
  /** writes only when the row still says what was read */
  replace: (row: AddressRow, text: string) => Promise<boolean>;
  print: (line: string) => void;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The size of what the bucket has under this name, or null when it has nothing. */
const sizeInBucket = async (address: string) => {
  // one byte is enough to be told the size, and the signed address is good for reading only
  const res = await fetch(address, { headers: { range: 'bytes=0-0' } });
  await res.body?.cancel();
  return res.status === 206 ? Number(res.headers.get('content-range')?.split('/').pop()) : null;
};

/**
 * D-212: copies the files that rows name from the disk to the bucket, checks each at its public address, and
 * only then writes the new address into the rows. Says what it would do unless `apply`. Can be run again:
 * what is copied is not copied twice, and what is moved is not found any more. Nothing is deleted from the disk.
 * True when nothing is left to do.
 */
export const moveFiles = async ({ apply, site, folder, bucket, rows, replace, print }: MoveFilesDeps): Promise<boolean> => {
  if (!site || !folder || !existsSync(folder)) {
    print('The upload folder is not on this machine. Run this on the web machine. Nothing was changed.');
    return false;
  }
  const prefix = `${site}/uploads`;
  // exactly the form the disk storage gives its files, so no address can lead out of the folder
  const ours = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/\\d{4}/\\d{2}/\\d{2}/([0-9a-f]+\\.[a-zA-Z0-9]+))(?![a-zA-Z0-9])`, 'g');
  const all = await rows();
  const found = all.map((row) => ({ row, files: [...row.text.matchAll(ours)].map(([, path, name]) => ({ path, name })) })).filter(({ files }) => files.length);

  const names = new Map<string, string>();
  const doubled = new Set<string>();
  for (const { path, name } of found.flatMap(({ files }) => files)) {
    if ((names.get(name) ?? path) !== path) doubled.add(name);
    names.set(name, path);
  }
  const there = new Set([...names].filter(([name, path]) => !doubled.has(name) && existsSync(join(folder, path))).map(([name]) => name));
  const waiting = found.filter(({ row }) => row.waits);
  const lost = found.filter(({ row, files }) => !row.waits && files.some(({ name }) => !there.has(name)));
  const ready = found.filter(({ row, files }) => !row.waits && files.every(({ name }) => there.has(name)));

  print(`${count(there.size, 'file')} on the disk, named in ${count(found.length, 'place')} in the database. ${count(ready.length, 'place')} can be moved now.`);
  if (waiting.length) print(`${count(waiting.length, 'place')} ${waiting.length === 1 ? 'belongs to a post that is' : 'belong to posts that are'} not finished, and the approval is bound to the address. The old address goes on working while the disk is there. Run this again later.`);
  const foreign = all.filter((row) => !found.some((f) => f.row === row));
  if (foreign.length) print(`${count(foreign.length, 'place')} ${foreign.length === 1 ? 'names' : 'name'} an address with /uploads/ that is not one of ours: ${[...new Set(foreign.map((row) => row.table))].join(', ')}. Left as it is.`);
  for (const { row } of lost) print(`Not on the disk, or two files of one name, so left as it is: ${row.table} ${row.id} (${row.column}).`);
  if (waiting.length || lost.length) print('Do not empty the disk: these places still need it. Empty it only when a dry run names none.');
  if (!apply) {
    print('Dry run: nothing was changed. Add --apply to copy the files and move the addresses.');
    return !found.length;
  }
  if (!bucket) {
    print('The app does not store its files in the bucket yet (STORAGE_PROVIDER). Release that first. Nothing was changed.');
    return false;
  }

  const copied = new Set<string>();
  for (const name of there) {
    const file = join(folder, names.get(name)!);
    const { size } = statSync(file);
    if ((await sizeInBucket(await bucket.signDownloadUrl(name))) !== size) {
      const type = mime.lookup(name) || 'application/octet-stream';
      // the bucket asks for the length; the file is read from the disk piece by piece
      const res = await axios.put(await bucket.signUploadUrl(name, type), createReadStream(file), {
        headers: { 'content-type': type, 'content-length': size },
        maxBodyLength: Infinity,
        maxRedirects: 0,
        validateStatus: () => true,
      });
      if (res.status !== 200) {
        print(`The bucket did not take a file (HTTP ${res.status}). Its address stays as it is.`);
        continue;
      }
    }
    const shown = await fetch(bucket.publicUrl(name), { method: 'HEAD' });
    if (!shown.ok || Number(shown.headers.get('content-length')) !== size) {
      print(`The public address of the bucket does not give the file (HTTP ${shown.status}). Its address stays as it is.`);
      continue;
    }
    copied.add(name);
  }

  let moved = 0;
  let changed = 0;
  for (const { row, files } of ready) {
    if (!files.every(({ name }) => copied.has(name))) continue;
    if (await replace(row, row.text.replace(ours, (_all, _path, name) => bucket.publicUrl(name)))) moved++;
    else changed++;
  }
  print(`${count(copied.size, 'file')} in the bucket, ${count(moved, 'place')} moved. The files on the disk were left there.`);
  if (changed) print(`${count(changed, 'place')} changed meanwhile. Run this again.`);
  return moved === found.length;
};
