// Branding (D-060, renamed to Be Everywhere in D-064). Every place a user sees the product name, logo or
// home domain reads it from here. The AGPL licence notices keep the upstream
// Postiz copyright: branding replaces the product name, not the licence.
export const BRAND = {
  name: 'Be Everywhere',
  domain: 'beeverywhere.org',
  url: 'https://beeverywhere.org',
  tagline: 'Post once. Be everywhere, with a native version for every platform.',
  logo: '/be-everywhere-logo.svg',
  // the square mark, 512 x 512: what search engines show as the organisation's logo (D-161)
  icon: '/icon-512.png',
  // 1200 x 630, shown when a link to the site is shared (D-155)
  shareImage: '/be-everywhere-share.png',
  // Operator and contact named on the privacy and terms pages (D-062, D-167).
  operator: 'Treegens Regeneration Inc.',
  operatorForm: 'a Delaware company',
  contactEmail: 'jimi@treegens.org',
  // the code of the version that runs, as the licence asks (D-179)
  sourceUrl: 'https://github.com/JimiCohen/be-everywhere',
} as const;

// Upstream copy (translations, page titles, emails) names the product
// "Postiz", and copy written before D-064 says "PostOnce". Only those
// capitalised product names are swapped: lower-case postiz.com links, POSTIZ_*
// variables, PostOnce* code names and @gitroom/* packages stay as they are.
const UPSTREAM_PRODUCT_NAME = /\b(Postiz|PostOnce)\b/g;

export const brandText = <T>(value: T): T =>
  (typeof value === 'string'
    ? value.replace(UPSTREAM_PRODUCT_NAME, BRAND.name)
    : value) as T;
