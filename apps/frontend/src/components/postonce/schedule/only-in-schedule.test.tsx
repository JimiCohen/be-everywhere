import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OnlyInSchedule } from './only-in-schedule';

const text = (integrations: Parameters<typeof OnlyInSchedule>[0]['integrations']) => renderToStaticMarkup(<OnlyInSchedule integrations={integrations} />);

describe('D-206 the Calendar composer says where the left out channels are', () => {
  it('names them and leads to Schedule', () => {
    const html = text([{ name: 'Eco Champions', onlyInSchedule: true }, { name: 'Treegens' }, { name: 'Old', onlyInSchedule: true, disabled: true }]);
    expect(html).toContain('Eco Champions: write this post in');
    expect(html).toContain('href="/postonce/schedule"');
    expect(html).not.toMatch(/Treegens|Old/);
  });

  it('says nothing when no channel is left out', () => {
    expect(text([{ name: 'Treegens' }])).toBe('');
  });
});
