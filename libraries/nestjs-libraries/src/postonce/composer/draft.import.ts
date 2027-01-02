import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/** Posts in a table (CSV, D-226): one row is one post of text, for one channel or several. */

export const IMPORT_ROWS = 200;
const COLUMNS = ['date', 'time', 'channel', 'text'] as const;
type Column = (typeof COLUMNS)[number];

export interface ImportChannel {
  id: string;
  name: string;
  platformName: string;
  /** the platform takes a post without a picture or video */
  textAlone: boolean;
}

export interface ImportRow {
  /** the line in the table, the heading being 1 */
  row: number;
  when: string;
  channels: string[];
  caption: string;
  errors: string[];
  /** worth knowing, and no reason to leave the row out */
  notes: string[];
  /** what the row says, when it could be read */
  post: { localTime: string; integrationIds: string[] } | null;
}

/** The cells of a CSV file (RFC 4180): commas, semicolons or tabs between them, as the heading shows. Null when a quote is never closed. */
function cellsOf(csv: string): string[][] | null {
  const text = csv.replace(/^\uFEFF/, '');
  const heading = text.split(/\r\n|\r|\n/, 1)[0];
  const separator = [',', ';', '\t'].sort((a, b) => heading.split(b).length - heading.split(a).length)[0];
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) {
      rows[rows.length - 1].push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      rows[rows.length - 1].push(cell);
      cell = '';
      rows.push([]);
    } else cell += c;
  }
  rows[rows.length - 1].push(cell);
  return quoted ? null : rows;
}

/** "9:05", "09:05:00" or "9:05 PM" as 24 hours; null when it is none of them. */
function timeOf(value: string): string | null {
  const [, h, m, half] = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?$/i.exec(value) ?? [];
  if (!h) return null;
  const hour = half ? (Number(h) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(h);
  if (hour > 23 || Number(m) > 59 || (half && (Number(h) < 1 || Number(h) > 12))) return null;
  return `${String(hour).padStart(2, '0')}:${m}`;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The channel a cell names: by its name, its platform, or both as the Schedule screen writes them. */
function channelOf(name: string, channels: ImportChannel[]): ImportChannel | string {
  const exact = channels.filter((c) => same(`${c.platformName} · ${c.name}`, name) || same(`${c.platformName}: ${c.name}`, name));
  const found = exact.length ? exact : channels.filter((c) => same(c.name, name) || same(c.platformName, name));
  if (found.length === 1) return found[0];
  if (!found.length) return `"${name}" is not one of your channels.`;
  return `"${name}" fits more than one of your channels. Write ${found.map((c) => `"${c.platformName}: ${c.name}"`).join(' or ')}.`;
}

/** Reads the table. A row with an error says so; nothing is guessed and nothing is left out without a word. */
export function readTable(csv: string, channels: ImportChannel[]): { problems: string[]; rows: ImportRow[] } {
  const none = (problem: string) => ({ problems: [problem], rows: [] });
  // a file saved in an older encoding: the browser puts this character in place of each letter it cannot read
  if (csv.includes('\uFFFD')) return none('Some letters in this file cannot be read. Save the table again as "CSV UTF-8", then choose it again.');
  const cells = cellsOf(csv);
  if (!cells) return none('A quotation mark in this file is opened and never closed, so its rows cannot be told apart.');
  const heading = cells[0].map((c) => c.trim().toLowerCase());
  const missing = COLUMNS.filter((c) => !heading.includes(c));
  if (missing.length) return none(`The first line must name the columns ${COLUMNS.join(', ')}. Missing: ${missing.join(', ')}.`);
  const twice = COLUMNS.filter((c) => heading.indexOf(c) !== heading.lastIndexOf(c));
  if (twice.length) return none(`This column is there twice: ${twice.join(', ')}.`);
  const filled = cells.map((row, n) => ({ row, n: n + 1 })).filter(({ row, n }) => n > 1 && row.some((c) => c.trim()));
  if (!filled.length) return none('There is no post in this table.');
  if (filled.length > IMPORT_ROWS) return none(`This table has ${filled.length} posts. ${BRAND.name} takes up to ${IMPORT_ROWS} at a time, so split it.`);

  const unused = heading.filter((c, i) => c && !(COLUMNS as readonly string[]).includes(c) && filled.some(({ row }) => row[i]?.trim()));
  const seen = new Map<string, number>();
  const rows = filled.map(({ row, n }): ImportRow => {
    const get = (column: Column) => row[heading.indexOf(column)] ?? '';
    const errors: string[] = [];
    const [date, time] = [get('date').trim(), get('time').trim()];
    const clock = timeOf(time);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.push(date ? `"${date}" can be read in more than one way. Write the date as year-month-day, like 2027-03-31.` : 'The date is missing.');
    if (!clock) errors.push(time ? `"${time}" is not a time. Write it like 09:30.` : 'The time is missing.');
    if (row.slice(heading.length).some((c) => c.trim())) errors.push('This row has more cells than the heading. Put a text with a comma in quotation marks.');
    const caption = get('text');
    if (!caption.trim()) errors.push('The text is missing.');
    if (caption.length > 10_000) errors.push('The text is longer than 10,000 characters.');

    // a name may hold the sign that stands between names, so the whole cell is tried first
    const cell = get('channel').trim();
    const whole = channelOf(cell, channels);
    const named = typeof whole === 'string' ? cell.split(/[;|]/).map((c) => c.trim()).filter(Boolean) : [cell];
    if (!named.length) errors.push('The channel is missing.');
    const found: ImportChannel[] = [];
    for (const name of named) {
      const channel = channelOf(name, channels);
      if (typeof channel === 'string') errors.push(channel);
      else if (!channel.textAlone) errors.push(`${channel.platformName} needs a picture or a video, and a table holds text only. Write this post on the Schedule screen.`);
      else if (found.includes(channel)) errors.push(`${channel.name} is in this row twice.`);
      else found.push(channel);
    }
    if (named.length > 20) errors.push('One post can go to 20 channels at most.');
    for (const c of found) {
      const key = JSON.stringify([date, clock, c.id, caption]);
      const first = seen.get(key);
      if (first) errors.push(`The same post for ${c.name} is in row ${first}.`);
      else seen.set(key, n);
    }
    return {
      row: n,
      when: `${date} ${clock ?? time}`.trim(),
      channels: found.length ? found.map((c) => `${c.platformName} · ${c.name}`) : named,
      caption,
      errors,
      notes: [],
      post: errors.length ? null : { localTime: `${date}T${clock}`, integrationIds: found.map((c) => c.id) },
    };
  });
  return { problems: unused.length ? [`Not used, because a table takes only ${COLUMNS.join(', ')}: ${unused.join(', ')}.`] : [], rows };
}
