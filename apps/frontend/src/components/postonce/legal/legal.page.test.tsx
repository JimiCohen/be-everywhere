import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));

import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { LEGAL_UPDATED, LegalLinks, legalPagesOn, legalPagesState } from './legal.page';
import { PrivacyContent } from './privacy.content';
import { SourceContent } from './source.content';
import { TermsContent } from './terms.content';

const setting = (value?: string) => {
  if (value === undefined) delete process.env.POSTONCE_LEGAL_PAGES;
  else process.env.POSTONCE_LEGAL_PAGES = value;
};

const pages = () => [renderToStaticMarkup(<PrivacyContent />), renderToStaticMarkup(<TermsContent />)];

describe('D-062, D-154 privacy and terms stay drafts until the owner approves them', () => {
  afterEach(() => setting(undefined));

  it('D-062 they are off unless the owner turns them on', () => {
    setting(undefined);
    expect(legalPagesState()).toBe('off');
    expect(legalPagesOn()).toBe(false);
    setting('yes');
    expect(legalPagesState()).toBe('off');
  });

  it('D-062 "draft" shows them for the owner to read, marked as a draft that is not in force', () => {
    setting('draft');
    expect(legalPagesState()).toBe('draft');
    expect(legalPagesOn()).toBe(true);
    for (const html of pages()) {
      expect(html).toMatch(/Draft/);
      expect(html).toMatch(/not in force/i);
    }
  });

  it('D-062 "true" is the owner’s approval: shown without the draft notice', () => {
    setting('true');
    expect(legalPagesState()).toBe('on');
    expect(legalPagesOn()).toBe(true);
    for (const html of pages()) {
      expect(html).not.toMatch(/not in force/i);
    }
  });

  it('D-156 both are marked as English and read left to right, whatever the app is set to', () => {
    setting('draft');
    for (const html of pages()) {
      expect(html).toMatch(/^<div lang="en" dir="ltr"/);
    }
  });

  it('D-062 no em dash or en dash in either text', () => {
    setting('draft');
    for (const html of pages()) {
      expect(html).not.toMatch(/[\u2013\u2014]|&mdash;|&ndash;/);
    }
  });
});

const root = join(__dirname, '../../../../../..');
const file = (path: string) => readFileSync(join(root, path), 'utf8');
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');
const privacy = () => words(renderToStaticMarkup(<PrivacyContent />));
const terms = () => words(renderToStaticMarkup(<TermsContent />));

describe('D-167 the pages say who runs the site and how to reach them', () => {
  it('D-167 the company and the mailbox are the ones the owner named', () => {
    expect(BRAND.operator).toBe('Treegens Regeneration Inc.');
    expect(BRAND.contactEmail).toBe('jimi@treegens.org');
    for (const text of [privacy(), terms()]) {
      expect(text).toContain('Treegens Regeneration Inc., a Delaware company');
      expect(text).toContain(BRAND.contactEmail);
      expect(text).not.toMatch(/Inc\.\./);
    }
  });

  it('D-167 nothing on either page is waiting to be filled in', () => {
    setting('true');
    for (const text of [privacy(), terms()]) {
      expect(text).not.toMatch(/waiting for review|\[|TODO|TBD|lorem ipsum/);
    }
    setting(undefined);
  });
});

describe('D-167 the privacy page says what the app and its settings do today', () => {
  const fly = file('fly.toml');

  it('D-167 "no analytics": the libraries that report their own use are told not to, on the server that runs the app', () => {
    expect(privacy()).toMatch(/do not .*advertising or analytics trackers/i);
    const env = fly.slice(fly.indexOf('[env]'), fly.indexOf('[processes]'));
    for (const line of [
      'COPILOTKIT_TELEMETRY_DISABLED = "true"',
      'MASTRA_TELEMETRY_DISABLED = "1"',
      'DO_NOT_TRACK = "1"',
    ]) {
      expect(env).toContain(line);
    }
  });

  it('D-167, D-197 a failed post is shown in the app; the emails we send and the service that sends them are named', () => {
    expect(privacy()).toMatch(/if a post fails, the app shows it/i);
    expect(privacy()).toMatch(/We send email only about your account/);
    expect(privacy()).toMatch(/sent through\s+Resend\s*, which gets your email address and the text of the message/);
    expect(file('apps/frontend/src/components/postonce/legal/privacy.content.tsx')).toContain('<LegalLink href="https://resend.com/legal/privacy-policy">Resend</LegalLink>');
    expect(privacy()).not.toMatch(/we do not send email/i);
    expect(`${privacy()} ${terms()}`).not.toMatch(/tell you by email|email alerts/i);
  });

  it('D-215 with the settings of live the page names Tigris, and its date is not older than the switch', () => {
    for (const name of ['STORAGE_PROVIDER', 'STORAGE_ENDPOINT']) vi.stubEnv(name, new RegExp(`^\\s*${name} = "(.*)"$`, 'm').exec(fly)?.[1] ?? '');
    expect(privacy()).toMatch(/Tigris, to store your files/);
    expect(privacy()).not.toMatch(/your files are stored there/);
    expect(Date.parse(`${LEGAL_UPDATED} UTC`)).toBeGreaterThanOrEqual(Date.parse('2 January 2027 UTC'));
    vi.unstubAllEnvs();
  });

  it('D-167 files are said to be where they are stored', () => {
    // the page follows the setting, and the setting is the one in fly.toml
    const provider = /^\s*STORAGE_PROVIDER = "(local|cloudflare)"$/m.exec(fly)?.[1];
    expect(provider).toBeTruthy();
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    expect(privacy()).not.toMatch(/cloudflare/i);
    expect(privacy()).toMatch(/Your data and your files are stored there/);
    vi.stubEnv('STORAGE_PROVIDER', 'cloudflare');
    expect(privacy()).toMatch(/Cloudflare, to store your files/);
    expect(privacy()).not.toMatch(/your files are stored there/);
    expect(privacy()).toMatch(/hosting company and Cloudflare, which stores/);
    expect(privacy()).not.toMatch(/tigris/i);
    // D-215: the storage company of Fly, named only while the files go there
    vi.stubEnv('STORAGE_ENDPOINT', 'https://fly.storage.tigris.dev');
    expect(privacy()).toMatch(/Tigris, to store your files/);
    expect(privacy()).toMatch(/before we moved them to Tigris/);
    expect(privacy()).toMatch(/hosting company and Tigris, which stores/);
    expect(privacy()).not.toMatch(/cloudflare/i);
    expect(renderToStaticMarkup(<PrivacyContent />)).toContain('href="https://www.tigrisdata.com/docs/legal/privacy-policy/"');
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    expect(privacy()).not.toMatch(/tigris|cloudflare/i);
    vi.unstubAllEnvs();
    expect(fly).toContain('primary_region = "iad"');
    expect(privacy()).toMatch(/Fly\.io servers in the United States \(Virginia\)/);
  });

  it('D-167 anyone with the exact address can open an upload or a shared preview, and the page says so', () => {
    expect(privacy()).toMatch(/anyone who has that exact address can open it/i);
    expect(privacy()).toMatch(/anyone with the link can read/i);
  });

  it('D-167 nothing deleted is said to be gone that may still be there', () => {
    const text = privacy();
    // the release and the switch can come later than the day this was written
    expect(text).toMatch(/A channel removed before this page was published may still have its picture, its handle/);
    expect(text).not.toMatch(/25 December 2026 may/);
    expect(text).toMatch(/may still/i);
    expect(text).toMatch(/up to 5 days/);
    expect(text).not.toMatch(/scrambled|cannot be turned back/i);
  });

  it('D-167 what deleting an account does is what the code does (D-168)', () => {
    expect(privacy()).toMatch(/We erase your name, email address and password/);
    expect(file('libraries/nestjs-libraries/src/database/prisma/users/users.service.ts')).toContain(
      'this._accountErase.eraseWorkspace(org.id)'
    );
  });
});

describe('D-167 what the platforms ask for before they approve an app', () => {
  it('D-167 the way to have data deleted has its own address, a mail link and a time', () => {
    const html = renderToStaticMarkup(<PrivacyContent />);
    expect(html).toContain('id="deleting-your-data"');
    expect(html).toContain(
      `href="mailto:${BRAND.contactEmail}?subject=Delete%20my%20data"`
    );
    // "as soon as we can" for every platform; 7 days is the longest Google allows for YouTube data
    expect(privacy()).toMatch(/as soon as we can, and at the latest within 7 days/);
    expect(privacy()).toMatch(/do not need to sign in/i);
  });

  it('D-167 Google and YouTube: the API is named, their policies are linked, access can be removed', () => {
    const html = renderToStaticMarkup(<PrivacyContent />);
    expect(words(html)).toContain('YouTube API Services');
    expect(words(html)).toContain('Limited Use');
    for (const link of [
      'https://policies.google.com/privacy',
      'https://developers.google.com/terms/api-services-user-data-policy',
      'https://security.google.com/settings/security/permissions',
    ]) {
      expect(html).toContain(`href="${link}"`);
    }
    // the terms have to bind people to YouTube's own
    expect(renderToStaticMarkup(<TermsContent />)).toContain(
      'href="https://www.youtube.com/t/terms"'
    );
  });

  it('D-167 both are linked from the sign-in pages once they are public, and only then', () => {
    expect(file('apps/frontend/src/app/(app)/auth/layout.tsx')).toContain('<LegalLinks');
    for (const value of [undefined, 'draft']) {
      setting(value);
      expect(renderToStaticMarkup(<LegalLinks />)).not.toMatch(/"\/(privacy|terms)"/);
    }
    setting('true');
    const html = renderToStaticMarkup(<LegalLinks />);
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
    // a 44 px target each (AR-7.4)
    expect(html.match(/min-h-\[44px\]/g)).toHaveLength(3);
    setting(undefined);
  });
});

describe('D-177 what the review of 25 December 2026 found missing on the pages', () => {
  it('D-177 the terms leave the rights that the law gives consumers in place', () => {
    expect(terms()).toMatch(/Nothing in these terms limits those rights/);
    expect(terms()).toMatch(/to the extent the law allows, Be Everywhere is provided as it is/);
    expect(terms()).toMatch(/do not exclude liability for fraud, intent, gross negligence, death or injury/);
  });

  it('D-177 someone who comments on a shared preview is told that the name is stored and shown', () => {
    expect(privacy()).toMatch(/the name you give and what you write, also if you have no account\. We store both/);
    expect(privacy()).toMatch(/everyone who has the link can see them/);
  });

  it('D-177 a removed channel keeps its ID and name, and the page says so (D-176)', () => {
    expect(privacy()).toMatch(/erase its picture and handle/);
    expect(privacy()).toMatch(/A record of its posts stays stored .* So do its name, its ID and the ID of the account you connected it with, except on YouTube and Google Business Profile, where we erase those three as well\./);
    expect(privacy()).not.toMatch(/name and picture and a record/);
  });

  it('D-177 a video cover that was replaced is erased with the account, not before', () => {
    expect(privacy()).toMatch(/same goes for a video cover you replaced/);
  });

  it('D-177 the job that renews a channel’s access is named next to the publishing job', () => {
    expect(privacy()).toMatch(/publishes a post or renews a channel's access/);
  });

  it('D-177 the Google section names everything that is read and stored', () => {
    const text = privacy();
    const google = text.slice(text.indexOf('YouTube API Services'), text.indexOf('Limited Use'));
    for (const item of ['your Google account ID, name and picture', "channel's ID, name, handle and picture", 'access and refresh tokens, encrypted', 'up to an hour']) {
      expect(google).toContain(item);
    }
  });

  it('D-177 what the page says about the AI providers is what the request asks for', () => {
    expect(privacy()).toMatch(/only providers that do not collect what we send/);
    expect(file('libraries/nestjs-libraries/src/postonce/captions/llm/openrouter.client.ts')).toContain(
      "provider: { data_collection: 'deny' }"
    );
  });
});

describe('D-185 the page says where removing a channel ends our access', () => {
  it('D-185 it names every platform that is asked, and no other', () => {
    const dir = 'libraries/nestjs-libraries/src/integrations/social';
    // each of them has the call in its provider
    for (const name of ['x', 'mastodon', 'tiktok', 'youtube', 'gmb']) expect(file(`${dir}/${name}.provider.ts`), name).toMatch(/async revokeAccess\(/);
    expect(privacy()).toContain('On X, Mastodon, TikTok, YouTube and Google Business Profile we also ask the platform to end our access, unless another channel still uses the same sign-in.');
  });

  it('D-185 what TikTok says about the account before a post is read, not stored', () => {
    expect(privacy()).toMatch(/TikTok .*who can view a video.* We do not store that answer, only the choices you make/);
  });
});

describe('D-178 the source code is offered whether or not the legal pages are on', () => {
  const source = () => renderToStaticMarkup(<SourceContent />);

  it('D-178 the page says what the site is built on, under which licence, and that the code costs nothing', () => {
    for (const value of [undefined, 'draft', 'true']) {
      setting(value);
      expect(words(source())).toMatch(/modified version of Postiz/);
      expect(words(source())).toMatch(/GNU Affero General Public License/);
      expect(words(source())).toMatch(/free of charge/);
      expect(source()).toContain(`href="mailto:${BRAND.contactEmail}?subject=Source%20code"`);
      // it is in force today, whatever the other two are
      expect(source()).not.toMatch(/not in force/i);
      expect(source()).not.toMatch(/[\u2013\u2014]|&mdash;|&ndash;/);
    }
    setting(undefined);
  });

  it('D-179 the code is a download that needs no account, and the script that publishes it uses the same address', () => {
    expect(BRAND.sourceUrl).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w-]+$/);
    expect(source()).toContain(`href="${BRAND.sourceUrl}"`);
    expect(words(source())).toMatch(/download .*free of charge/);
    const script = file('scripts/postonce-publish-source.sh');
    expect(script).toContain(`REPO=${BRAND.sourceUrl}.git`);
    // our own notes stay here
    expect(script).toMatch(/PRIVATE="handoff reports research docs \.claude CLAUDE\.md /);
    // the public README says whose work this is and that it was changed
    const readme = file('scripts/postonce-public-readme.md').replace(/\s+/g, ' ');
    expect(readme).toMatch(/modified version of \[Postiz\]/);
    expect(readme).toMatch(/since December 2026/);
    expect(readme).toMatch(/GNU Affero General Public License, version 3/);
    expect(readme).toContain(BRAND.contactEmail);
  });

  it('D-178 it links to the other two pages only while they are public', () => {
    for (const value of [undefined, 'draft']) {
      setting(value);
      expect(source()).not.toMatch(/"\/(privacy|terms)"/);
    }
    setting('true');
    expect(source()).toContain('href="/privacy"');
    setting(undefined);
  });

  it('D-178 the offer is on the sign-in pages, in the app and in the terms', () => {
    setting(undefined);
    expect(renderToStaticMarkup(<LegalLinks />)).toContain('href="/source"');
    expect(file('apps/frontend/src/components/layout/settings.component.tsx')).toContain('<SourceLink />');
    expect(renderToStaticMarkup(<TermsContent />)).toContain('href="/source"');
    expect(terms()).toMatch(/free of charge/);
  });
});
