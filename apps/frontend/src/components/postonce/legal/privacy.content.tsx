import { FC } from 'react';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import {
  ContactLink,
  LegalLink,
  LegalList,
  LegalPage,
  LegalSection,
} from '@gitroom/frontend/components/postonce/legal/legal.page';

// Every statement here describes what the code does today (D-062, D-167).
// Change it when the code or a setting changes: a new tracker, processor,
// storage place or data type needs a line. What each platform asks this page
// to say is listed in D-167.
// The release step takes no storage address but these two (D-215).
const bucket = () => {
  if (process.env.STORAGE_PROVIDER !== 'cloudflare') return null;
  return process.env.STORAGE_ENDPOINT
    ? { name: 'Tigris', policy: 'https://www.tigrisdata.com/docs/legal/privacy-policy/' }
    : { name: 'Cloudflare', policy: 'https://www.cloudflare.com/privacypolicy/' };
};

export const PrivacyContent: FC = () => (
  <LegalPage title="Privacy Policy">
    <LegalSection title="Who we are">
      <p>
        {BRAND.name} ({BRAND.url}) is run by {BRAND.operator},{' '}
        {BRAND.operatorForm}. It lets you write a post once and publishes a
        version of it to each social platform you connect. This policy says what
        we collect, why, who gets to see it, and how to have it deleted. It
        covers everyone who uses the site, with or without an account. Questions
        go to <ContactLink />.
      </p>
    </LegalSection>

    <LegalSection title="What we collect">
      <LegalList>
        <li>
          <strong>Your account:</strong> your name, email address, workspace
          name, time zone and password, and the IP address and browser you
          signed up with. The password is stored in a form nobody can read back,
          us included.
        </li>
        <li>
          <strong>Connected channels:</strong> the channel&apos;s ID, name,
          handle and profile picture, and the access token or app password that
          lets us post for you. Tokens and app passwords are encrypted before
          they are saved.
        </li>
        <li>
          <strong>Your content:</strong> your posts, comments, pictures and
          videos, your schedule, the version for each platform, and your tags,
          saved handles and voice settings.
        </li>
        <li>
          <strong>Comments on a shared preview:</strong> the name you give and
          what you write, also if you have no account. We store both, and
          everyone who has the link can see them.
        </li>
        <li>
          <strong>Results from platforms:</strong> the ID and link of each
          published post, its status, and any error the platform returns. When
          you open the statistics of a channel or a post, we ask the platform
          for numbers such as views and likes and keep the answer for up to an
          hour.
        </li>
        <li>
          <strong>Posting to TikTok:</strong> before a post, we ask TikTok what
          your account can choose, such as who can view a video and how long it
          may be. We do not store that answer, only the choices you make.
        </li>
        <li>
          <strong>People you look up:</strong> when you search for an account to
          tag, we keep its name, handle and picture so the next search is
          faster.
        </li>
        <li>
          <strong>Server records:</strong> the IP address, browser, page and
          time of each request, to keep the service safe and find faults. They
          are erased each time the server restarts. Error messages also go to
          our hosting company&apos;s log, which it keeps for a limited time.
        </li>
      </LegalList>
    </LegalSection>

    <LegalSection title="How we use it">
      <p>
        Only to run {BRAND.name} for you: to sign you in, prepare your posts,
        publish them at the time you chose, show you what happened, and keep the
        service safe. If a post fails, the app shows it and says why. We send
        email only about your account: a link to choose a new password or to
        confirm your address, an invitation to a workspace, and notices about
        your account, your channels and your posts. Most notices can be turned
        off in your settings.
      </p>
      <p>
        We do not sell your data, we do not show ads, and we do not use
        advertising or analytics trackers. We do not use your content, or
        anything a platform gives us, to train AI models.
      </p>
    </LegalSection>

    <LegalSection title="Who gets to see it">
      <LegalList>
        <li>
          <strong>The platforms you connect.</strong> Your posts, pictures and
          videos go to the platforms you choose, which handle them under their
          own privacy policies.
        </li>
        <li>
          <strong>Our hosting company.</strong> {BRAND.name} runs on Fly.io
          servers in the United States (Virginia). {' '}
          {bucket()
            ? `Your data is stored there, wherever you live, and so are copies of files uploaded before we moved them to ${bucket()?.name}.`
            : 'Your data and your files are stored there, wherever you live.'}
        </li>
        {bucket() ? (
          <li>
            <strong>{bucket()?.name}, to store your files.</strong> The pictures and
            videos you upload, the versions we make of them for each platform
            and the profile pictures of your channels are stored with{' '}
            <LegalLink href={bucket()?.policy}>{bucket()?.name}</LegalLink>
            , which may keep them in another country than yours.
          </li>
        ) : null}
        <li>
          <strong>A mail service, only to send you email.</strong> The emails
          above are sent through{' '}
          <LegalLink href="https://resend.com/legal/privacy-policy">Resend</LegalLink>
          , which gets your email address and the text of the message. While
          email is switched off, nothing is sent to it.
        </li>
        <li>
          <strong>An AI service, only if you ask for a draft.</strong> When AI
          drafting is switched on and you use it, we send the text of your post,
          your notes and facts about it, saved handles and your voice settings
          to{' '}
          <LegalLink href="https://openrouter.ai/privacy">OpenRouter</LegalLink>
          , which passes them to the company that runs the AI model. We ask it
          to use only providers that do not collect what we send. We never send
          your passwords or access tokens. While drafting is switched off,
          nothing is sent.
        </li>
        <li>
          <strong>Anyone who has the address.</strong> Each picture or video you
          upload gets a long, random web address, because the platforms fetch it
          from there. Anyone who has that exact address can open it. The same
          goes for a preview you share: anyone with the link can read the post
          and the comments on it.
        </li>
      </LegalList>
      <p>We share data with anyone else only if the law requires it.</p>
    </LegalSection>

    <LegalSection title="Google and YouTube">
      <p>
        {BRAND.name} uses YouTube API Services for its YouTube features. If you
        connect a YouTube channel, we read your Google account ID, name and
        picture, and your channel&apos;s ID, name, handle and picture, we publish
        the videos you schedule, and we read back whether each one is live. If
        you connect a Google Business Profile, we also read your email address.
        We read the statistics you open. We store the access and refresh tokens,
        encrypted, with your Google account ID, the channel&apos;s ID, name,
        handle and picture, and the link of each video we published. We keep
        statistics for up to an hour. We share none of it with anyone except our
        hosting company{bucket() ? ` and ${bucket()?.name}, which stores the pictures and videos` : ''}.
      </p>
      <p>
        {BRAND.name}&apos;s use and transfer of information received from Google
        APIs adheres to the{' '}
        <LegalLink href="https://developers.google.com/terms/api-services-user-data-policy">
          Google API Services User Data Policy
        </LegalLink>
        , including the Limited Use requirements. Google handles your data under
        the{' '}
        <LegalLink href="https://policies.google.com/privacy">
          Google Privacy Policy
        </LegalLink>
        .
      </p>
      <p>
        To end our access, remove the channel in {BRAND.name}, which asks Google
        to end it and erases the token here. If another channel uses the same
        Google account, our access stays until you remove that one too. You can also remove {BRAND.name} on the{' '}
        <LegalLink href="https://security.google.com/settings/security/permissions">
          Google security settings page
        </LegalLink>
        . If you only do the second, write to us and we erase what we stored.
      </p>
    </LegalSection>

    <LegalSection title="Cookies and your browser">
      <p>
        We use cookies only to keep you signed in and to remember choices such
        as your workspace, language and colours. Your browser also keeps a few
        notes for the app: the first page you opened here and the site that sent
        you, the page to return to after signing in, your time zone, and the
        name you give when you comment on a preview, so you do not have to type
        it again. We use no tracking or advertising cookies.
      </p>
    </LegalSection>

    <LegalSection title="How long we keep it">
      <LegalList>
        <li>
          Your account, channels and content: until you delete them as described
          below.
        </li>
        <li>
          The record of a job that publishes a post or renews a channel&apos;s
          access, which can hold the text of the post or the channel&apos;s
          details with its encrypted tokens: until a day after the job ends.
          Deleting the channel or your account ends its jobs.
        </li>
        <li>
          Backups: our servers are backed up every day and each backup is erased
          after 5 days. What you delete can stay in a backup for up to 5 days.
        </li>
      </LegalList>
    </LegalSection>

    <LegalSection id="deleting-your-data" title="Deleting your data">
      <LegalList>
        <li>
          <strong>Ask us.</strong> Write to{' '}
          <ContactLink subject="Delete my data" /> from the email address of
          your account. You do not need to sign in, and you can ask without
          having an account. We erase your data as soon as we can, and at the
          latest within 7 days, and tell you when it is done.
        </li>
        <li>
          <strong>Delete your account</strong> in Settings, Delete Account. We
          erase your name, email address and password, and your workspace with
          its posts, comments, pictures, videos, schedule, settings, and
          channels with their access tokens. An empty account record stays,
          without your name or email address. So do comments you wrote in
          someone else&apos;s workspace, without your name, and the names of
          people you looked up to tag. A workspace that has another owner stays
          with that owner, with what you added to it.
        </li>
        <li>
          <strong>Remove one channel</strong> with Delete in the channel&apos;s
          menu. We erase its picture and handle and its access token or app
          password straight away. On X, Mastodon, TikTok, YouTube and Google
          Business Profile we also ask the platform to end our access, unless
          another channel still uses the same sign-in. On the others, and whenever that request
          fails, the app tells you to remove {BRAND.name} in that platform&apos;s
          own settings. Posts waiting for that channel are not published. A record of
          its posts stays stored until you delete your account or ask us to erase
          it. So do its name, its ID and the ID of the account you connected it
          with, except on YouTube and Google Business Profile, where we erase
          those three as well.
        </li>
        <li>
          <strong>Delete one post or picture</strong> in the app and it is no
          longer shown there. It is erased when you delete your account or ask
          us. The same goes for a video cover you replaced.
        </li>
      </LegalList>
      <p>What is already published stays on the platforms. Delete it there.</p>
      <p>
        <strong>Older data.</strong> Before this page was published, deleting an
        account hid its posts and files instead of erasing them, and an earlier
        copy of a channel&apos;s picture or a video&apos;s cover stayed stored
        after a new one replaced it. A channel removed before this page was
        published may still have its picture, its handle and its access token,
        encrypted, in our database. A record of a post that failed, or of a
        publishing job that was waiting, before then may hold an access token
        that is not encrypted. If this may be you, write to us and we erase it.
      </p>
    </LegalSection>

    <LegalSection title="Your choices">
      <p>
        Wherever you live, you can ask for a copy of your data, have it
        corrected, object to how we use it, or have it deleted. Write to{' '}
        <ContactLink />. We answer within 30 days. You can also complain to the
        data protection authority where you live.
      </p>
    </LegalSection>

    <LegalSection title="Security">
      <p>
        All traffic uses HTTPS, access tokens are encrypted, the disks are
        encrypted, and the database cannot be reached from the public internet.
        No system is perfectly secure. If we learn of a breach that affects you,
        we will tell you. If you find a weakness, please write to{' '}
        <ContactLink subject="Security" />.
      </p>
    </LegalSection>

    <LegalSection title="Children">
      <p>
        {BRAND.name} is not meant for anyone under 18, and we do not knowingly
        collect data from children.
      </p>
    </LegalSection>

    <LegalSection title="Changes">
      <p>
        If we change this policy we update the date at the top. If the change
        matters, we say so in the app before it takes effect.
      </p>
    </LegalSection>
  </LegalPage>
);
