import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NoChannelsArt } from './no-channels.art';

const root = resolve(__dirname, '../../../../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('D-160 the empty channel list shows no platform this site cannot post to', () => {
  const art = renderToStaticMarkup(<NoChannelsArt />);

  it('D-160 the drawing holds simple shapes only: no picture, link or words that could name a platform', () => {
    expect(art).toMatch(/^<svg\b/);
    expect(art).not.toMatch(/<image|<use|href|<text|<title/i);
    const shapes = [...art.matchAll(/<(circle|path|rect)\b/g)];
    expect(shapes.length).toBeGreaterThan(0);
    expect(shapes.length).toBeLessThanOrEqual(6);
  });

  it('D-160 it is decoration: the words under it carry the meaning (AR-7.4)', () => {
    expect(art).toContain('aria-hidden="true"');
  });

  it('D-160 one drawing serves dark and light: every colour comes from the theme', () => {
    for (const [, , colour] of art.matchAll(/ (fill|stroke)="([^"]*)"/g)) {
      expect(['none', 'currentColor']).toContain(colour);
    }
    const theme = file('apps/frontend/tailwind.config.cjs');
    const classes = [...art.matchAll(/class="([^"]*)"/g)].map(([, c]) => c).join(' ');
    expect(classes).toMatch(/text-|fill-/);
    for (const [, name] of classes.matchAll(/\b(?:text|fill|stroke)-([a-zA-Z]+)/g)) {
      expect(theme).toContain(`${name}: 'var(--`);
    }
  });

  it('D-160 the channel list uses it, and no longer upstream\'s drawings with Instagram, Facebook and Reddit', () => {
    const list = file('apps/frontend/src/components/launches/launches.component.tsx');
    expect(list).toContain('<NoChannelsArt />');
    expect(list).not.toMatch(/no-channels(-colors)?\.svg/);
  });
});
