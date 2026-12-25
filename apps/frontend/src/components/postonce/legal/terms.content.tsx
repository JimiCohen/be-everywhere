import { FC } from 'react';
import Link from 'next/link';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import {
  ContactLink,
  LegalLink,
  LegalList,
  LegalPage,
  LegalSection,
} from '@gitroom/frontend/components/postonce/legal/legal.page';

// Every statement about the product describes what the code does today (D-167)
export const TermsContent: FC = () => (
  <LegalPage title="Terms of Service">
    <LegalSection title="The deal">
      <p>
        These terms cover your use of {BRAND.name} ({BRAND.url}), run by{' '}
        {BRAND.operator}, {BRAND.operatorForm}. By creating an account you agree
        to them. If you don&apos;t agree, please don&apos;t use {BRAND.name}.
        You must be at least 18.
      </p>
    </LegalSection>

    <LegalSection title={`What ${BRAND.name} does`}>
      <p>
        You write a post once, with a version for each platform you connect, and{' '}
        {BRAND.name} publishes each version at the time you choose. It may
        change, add or remove features over time.
      </p>
    </LegalSection>

    <LegalSection title="Your content">
      <LegalList>
        <li>
          You own what you post. You give us permission to store, adapt and
          publish it only as needed to run {BRAND.name} for you.
        </li>
        <li>
          You are responsible for what you publish, including that you have the
          right to use it and that it follows the law and each platform&apos;s
          rules.
        </li>
        <li>
          When AI drafting is switched on, you can ask it for a version of your
          post for each platform. It is built never to add facts, numbers,
          quotes or links that are not in what you wrote, but it can make
          mistakes. Read each version before you schedule it: you decide what is
          published.
        </li>
      </LegalList>
    </LegalSection>

    <LegalSection title="Connected platforms">
      <p>
        When you connect a platform you also agree to that platform&apos;s own
        terms. {BRAND.name} uses YouTube API Services: by connecting YouTube you
        agree to be bound by the{' '}
        <LegalLink href="https://www.youtube.com/t/terms">
          YouTube Terms of Service
        </LegalLink>
        . Platforms can change their rules, limit what apps may do, or be
        unavailable. When a post can&apos;t be published, the app shows it and
        says why, but we can&apos;t guarantee that every post will go out.
      </p>
    </LegalSection>

    <LegalSection title="Fair use">
      <p>
        Don&apos;t use {BRAND.name} to send spam, mislead people, break the law,
        harass anyone, or get around a platform&apos;s limits. Don&apos;t try to
        break into the service or other people&apos;s accounts. We may suspend
        accounts that do.
      </p>
    </LegalSection>

    <LegalSection title="Open source">
      <p>
        {BRAND.name} is a modified version of Postiz, open-source software
        licensed under the GNU Affero General Public License v3.0. You can get
        the source code of the version we run, free of charge. The{' '}
        <Link className="underline" href="/source">
          source code page
        </Link>{' '}
        says how. These terms do not limit what that licence allows you to do
        with the code.
      </p>
    </LegalSection>

    <LegalSection title="Ending your account">
      <p>
        You can delete your account at any time in Settings. What is erased and
        what stays is described in the{' '}
        <Link className="underline" href="/privacy#deleting-your-data">
          Privacy Policy
        </Link>
        . We may close an account that breaks these terms, and will tell you why
        where we can.
      </p>
    </LegalSection>

    <LegalSection title="No warranty, limited liability">
      <p>
        Some laws give consumers rights that a contract cannot take away.
        Nothing in these terms limits those rights. Beyond them, and to the
        extent the law allows, {BRAND.name} is provided as it is, without
        warranties, and {BRAND.operator} is not liable for indirect or
        consequential losses, lost profits, or posts that were not published,
        published late, or published differently than you expected. We do not
        exclude liability for fraud, intent, gross negligence, death or injury.
      </p>
    </LegalSection>

    <LegalSection title="Changes and contact">
      <p>
        If we change these terms we update the date at the top. If the change
        matters, we say so in the app before it takes effect. Questions go to{' '}
        <ContactLink />.
      </p>
    </LegalSection>
  </LegalPage>
);
