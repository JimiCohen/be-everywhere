import { describe, expect, it } from 'vitest';
import { BRAND, brandText } from './branding';

describe('D-060, D-064 branding replaces the upstream product name', () => {
  it('D-064 names the product Be Everywhere on beeverywhere.org', () => {
    expect(BRAND.name).toBe('Be Everywhere');
    expect(BRAND.url).toBe(`https://${BRAND.domain}`);
    expect(BRAND.domain).toBe('beeverywhere.org');
  });

  it('D-060 swaps every Postiz product name in user-facing copy', () => {
    expect(brandText('Postiz Login')).toBe('Be Everywhere Login');
    expect(brandText('Your Postiz login was changed. Postiz team')).toBe(
      'Your Be Everywhere login was changed. Be Everywhere team'
    );
    expect(brandText("Postiz's calendar")).toBe("Be Everywhere's calendar");
  });

  it('D-064 swaps the old PostOnce name in copy, not PostOnce* code names', () => {
    expect(brandText('PostOnce has stopped checking your schedule')).toBe(
      'Be Everywhere has stopped checking your schedule'
    );
    expect(brandText('PostOnceAlert')).toBe('PostOnceAlert');
  });

  it('D-060 leaves links, variables and other words untouched', () => {
    const link = 'See https://docs.postiz.com and POSTIZ_OAUTH_URL';
    expect(brandText(link)).toBe(link);
    expect(brandText('Postizer')).toBe('Postizer');
  });

  it('D-060 passes non-string values through', () => {
    const value = { a: 1 };
    expect(brandText(value)).toBe(value);
    expect(brandText(undefined)).toBeUndefined();
  });
});
