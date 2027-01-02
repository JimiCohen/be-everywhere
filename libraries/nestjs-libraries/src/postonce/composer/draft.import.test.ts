import { describe, expect, it } from 'vitest';
import { IMPORT_ROWS, readTable, type ImportChannel } from './draft.import';

const channels: ImportChannel[] = [
  { id: 'm', name: 'treegens', platformName: 'Mastodon', textAlone: true },
  { id: 'b', name: 'treegens', platformName: 'Bluesky', textAlone: true },
  { id: 'l', name: 'Jimi; Cohen', platformName: 'LinkedIn', textAlone: true },
  { id: 'i', name: 'grove', platformName: 'Instagram', textAlone: false },
];
const read = (csv: string) => readTable(csv, channels);
const head = 'date,time,channel,text\n';
const row = (line: string) => read(head + line).rows[0];

describe('D-226 posts from a table', () => {
  it('D-226 a good row gives its time, channels and the text exactly as written', () => {
    const { problems, rows } = read(`${head}2099-03-31,9:05,Mastodon; Bluesky,"Hello, ""friends"".\nSecond line"`);
    expect(problems).toEqual([]);
    expect(rows).toEqual([{ row: 2, when: '2099-03-31 09:05', channels: ['Mastodon · treegens', 'Bluesky · treegens'], caption: 'Hello, "friends".\nSecond line', errors: [], notes: [], post: { localTime: '2099-03-31T09:05', integrationIds: ['m', 'b'] } }]);
  });

  it('D-226 semicolons, tabs, a byte order mark, Windows line ends and another order of columns are read too', () => {
    expect(read('\uFEFFText;Channel;Time;Date\r\nHi, all;Mastodon;21:00;2099-01-02\r\n').rows[0].post).toEqual({ localTime: '2099-01-02T21:00', integrationIds: ['m'] });
    expect(read('date\ttime\tchannel\ttext\n2099-01-02\t9:00 PM\tBluesky\tHi').rows[0].post).toEqual({ localTime: '2099-01-02T21:00', integrationIds: ['b'] });
  });

  it('D-226 every row is listed, and each says all that is wrong with it', () => {
    const { rows } = read(`${head}31/03/2099,25:00,Nobody,\n2099-03-31,09:00,Mastodon,Good\n,,,\n2099-03-31,,,Text`);
    expect(rows.map((r) => r.row)).toEqual([2, 3, 5]);
    expect(rows[0].errors).toHaveLength(4);
    expect(rows[0].errors.join(' ')).toMatch(/2027-03-31.*not a time.*not one of your channels|2027-03-31.*not a time.*text is missing/s);
    expect(rows[1].errors).toEqual([]);
    expect(rows[2].errors).toEqual(['The time is missing.', 'The channel is missing.']);
  });

  it('D-226 a name that fits two channels is not guessed, and the platform with the name settles it', () => {
    expect(row('2099-01-02,09:00,treegens,Hi').errors[0]).toContain('"Mastodon: treegens" or "Bluesky: treegens"');
    expect(row('2099-01-02,09:00,bluesky: Treegens,Hi').post?.integrationIds).toEqual(['b']);
    expect(row('2099-01-02,09:00,Jimi; Cohen,Hi').post?.integrationIds).toEqual(['l']);
  });

  it('D-226 a platform that needs a picture is refused in plain words', () => {
    expect(row('2099-01-02,09:00,Instagram,Hi').errors[0]).toMatch(/needs a picture or a video/);
  });

  it('AR-2.3 the same post twice in one table is an error on the second', () => {
    const { rows } = read(`${head}2099-01-02,09:00,Mastodon,Hi\n2099-01-02,9:00,Mastodon,Hi`);
    expect(rows.map((r) => r.errors)).toEqual([[], ['The same post for treegens is in row 2.']]);
  });

  it('D-226 a text with a comma and no quotation marks is an error and not cut', () => {
    expect(row('2099-01-02,09:00,Mastodon,Hi, all').errors[0]).toMatch(/more cells than the heading/);
  });

  it('D-226 a column that is not used is named, and a file that cannot be read says why', () => {
    expect(read('date,time,channel,text,picture\n2099-01-02,09:00,Mastodon,Hi,a.png').problems[0]).toMatch(/picture/);
    expect(read('date,time,text\nx').problems[0]).toMatch(/Missing: channel/);
    expect(read(`${head}2099-01-02,09:00,Mastodon,"Hi`).problems[0]).toMatch(/never closed/);
    expect(read(`${head}2099-01-02,09:00,Mastodon,caf\uFFFD`).problems[0]).toMatch(/CSV UTF-8/);
    expect(read(head).problems[0]).toMatch(/no post/);
    expect(read('').problems[0]).toMatch(/first line/);
    expect(read(head + '2099-01-02,09:00,Mastodon,Hi\n'.repeat(IMPORT_ROWS + 1))).toMatchObject({ rows: [], problems: [expect.stringMatching(/split it/)] });
  });
});
