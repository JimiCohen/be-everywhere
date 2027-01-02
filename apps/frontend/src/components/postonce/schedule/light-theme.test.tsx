import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const folder = join(__dirname, '..');
const files = (readdirSync(folder, { recursive: true } as never) as unknown as string[]).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'));

/** The colours of Tailwind 3 used for problems, warnings and "Approved". */
const COLOURS: Record<string, string> = { 'red-700': '#b91c1c', 'yellow-800': '#854d0e', 'green-800': '#166534', 'amber-800': '#92400e' };
const light = (hex: string) =>
  [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('D-207 the light theme can be read (WCAG AA)', () => {
  it('D-207 the pale colours are for the dark theme only, each with a dark one beside it', () => {
    for (const file of files) {
      const source = readFileSync(join(folder, file), 'utf8');
      for (const [found, before] of source.matchAll(/(\S*)text-(?:red|yellow|green|amber)-400/g)) expect(before, `${file}: ${found}`).toMatch(/dark:$/);
      for (const [, name] of source.matchAll(/text-((?:red|yellow|green|amber)-\d+) dark:/g)) expect(Object.keys(COLOURS), file).toContain(name);
    }
  });

  it('D-207 those colours have a contrast of 4.5 on a white card and on the grey page', () => {
    for (const [name, colour] of Object.entries(COLOURS)) for (const under of ['#ffffff', '#f0f2f4']) expect(contrast(colour, under), `${name} on ${under}`).toBeGreaterThan(4.5);
  });

  it('D-207 every second button has an edge: on the light theme it is white on white', () => {
    for (const file of files) {
      const source = readFileSync(join(folder, file), 'utf8');
      for (const [tag] of source.matchAll(/<Button\s+(?:key=\{action\}\s+)?secondary[\s\S]*?>\s*\n/g)) expect(tag, file).toMatch(/className="border border-textItemBlur/);
    }
  });
});
