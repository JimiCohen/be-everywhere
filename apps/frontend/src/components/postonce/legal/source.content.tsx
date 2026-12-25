import { FC } from 'react';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import {
  ContactLink,
  LegalLink,
  LegalPage,
  LegalSection,
} from '@gitroom/frontend/components/postonce/legal/legal.page';

// The offer section 13 of the licence asks for (D-178). Not part of
// POSTONCE_LEGAL_PAGES: it holds for as long as the site runs.
export const SourceContent: FC = () => (
  <LegalPage title="Source code" standing>
    <LegalSection title={`What ${BRAND.name} is built on`}>
      <p>
        {BRAND.name} is a modified version of Postiz, free software made by the{' '}
        <LegalLink href="https://github.com/gitroomhq/postiz-app">
          Postiz project
        </LegalLink>{' '}
        and licensed under the{' '}
        <LegalLink href="https://www.gnu.org/licenses/agpl-3.0.html">
          GNU Affero General Public License, version 3
        </LegalLink>
        . Our changes are under the same licence. {BRAND.name} is run by{' '}
        {BRAND.operator} and is not run or endorsed by the Postiz project.
      </p>
    </LegalSection>
    <LegalSection title="Get the source code">
      <p>
        You can download the source code of the version we run, with our
        changes, free of charge at{' '}
        <LegalLink href={BRAND.sourceUrl}>
          {BRAND.sourceUrl.replace('https://', '')}
        </LegalLink>
        . You do not need an account. If you cannot get it there, write to{' '}
        <ContactLink subject="Source code" /> and we send it to you. The licence
        lets you read, run, change and share it.
      </p>
    </LegalSection>
  </LegalPage>
);
