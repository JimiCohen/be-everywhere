#!/bin/sh
# PostOnce release step (D-159): bring the database to this release's schema,
# adding only. `prisma db push` refuses a new unique index on an existing table
# and silently drops an empty column; this applies the same diff, and stops
# before anything that removes or rewrites data.
set -eu

# PostOnce (D-196): without the owner's workspace ID every workspace, the
# owner's own included, gets the guest caps (uploads off, X off, 5 channels).
# Checked first, so nothing is changed by a release that would do that.
if [ -z "${POSTONCE_OWNER_WORKSPACE_ID:-}" ]; then
  echo "Release: REFUSED. POSTONCE_OWNER_WORKSPACE_ID is not set. Set it to the owner's workspace ID as a Fly secret, then release again."
  exit 1
fi

# PostOnce (D-197): the mail settings come all together or not at all. With
# only some of them the site says it sends email and sends none. And sign-up
# must not be open while the site cannot send email, or people get accounts
# they cannot get back into. Names only, never a value.
MAIL_SET=""
MAIL_MISSING=""
# what each service cannot send without, as in postonce/auth/mail-ready.ts
case "${EMAIL_PROVIDER:-}" in
  ""|resend) MAIL_KEYS="RESEND_API_KEY" ;;
  nodemailer) MAIL_KEYS="EMAIL_HOST" ;;
  ses) MAIL_KEYS="" ;;
  *)
    echo "Release: REFUSED. EMAIL_PROVIDER names a mail service this site does not know, so it would send nothing. Use resend, nodemailer or ses, or unset it."
    exit 1
    ;;
esac
for KEY in EMAIL_PROVIDER EMAIL_FROM_ADDRESS EMAIL_FROM_NAME $MAIL_KEYS; do
  eval "VALUE=\${$KEY:-}"
  if [ -n "$VALUE" ]; then MAIL_SET="$MAIL_SET $KEY"; else MAIL_MISSING="$MAIL_MISSING $KEY"; fi
done
if [ -n "$MAIL_SET" ] && [ -n "$MAIL_MISSING" ]; then
  echo "Release: REFUSED. Only some mail settings are set. Missing:$MAIL_MISSING. Set all of them or none, then release again."
  exit 1
fi
if [ "${POSTONCE_OPEN_REGISTRATION:-}" = "true" ] && [ -n "$MAIL_MISSING" ]; then
  echo "Release: REFUSED. Sign-up is open (POSTONCE_OPEN_REGISTRATION) but the site cannot send email, so nobody could reset a password. Missing:$MAIL_MISSING. Set the mail settings or close sign-up, then release again."
  exit 1
fi

# PostOnce (D-212): with the bucket switched on, every upload fails unless all
# of its settings are there. The address goes in front of every file name.
if [ "${STORAGE_PROVIDER:-local}" = "cloudflare" ]; then
  BUCKET_MISSING=""
  # D-215: another address than Cloudflare's goes with the names that
  # `fly storage create` gives its secrets. Only a company that the privacy
  # page names for it (postonce/legal/privacy.content.tsx).
  case "${STORAGE_ENDPOINT:-}" in
    "") BUCKET_KEYS="CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_ACCESS_KEY CLOUDFLARE_SECRET_ACCESS_KEY CLOUDFLARE_BUCKETNAME CLOUDFLARE_BUCKET_URL CLOUDFLARE_REGION" ;;
    https://fly.storage.tigris.dev|https://t3.storage.dev) BUCKET_KEYS="AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY BUCKET_NAME CLOUDFLARE_BUCKET_URL" ;;
    *)
      echo "Release: REFUSED. STORAGE_ENDPOINT is not an address this site knows. Use https://fly.storage.tigris.dev, or unset it for Cloudflare."
      exit 1
      ;;
  esac
  for KEY in $BUCKET_KEYS; do
    eval "VALUE=\${$KEY:-}"
    if [ -z "$VALUE" ]; then BUCKET_MISSING="$BUCKET_MISSING $KEY"; fi
  done
  if [ -n "$BUCKET_MISSING" ]; then
    echo "Release: REFUSED. Files go to the bucket (STORAGE_PROVIDER) but its settings are not all there. Missing:$BUCKET_MISSING. Set them, then release again."
    exit 1
  fi
  case "$CLOUDFLARE_BUCKET_URL" in
    https://*/|https://*.r2.dev|https://*.r2.dev/*) BUCKET_URL_OK="" ;;
    https://*) BUCKET_URL_OK="yes" ;;
    *) BUCKET_URL_OK="" ;;
  esac
  if [ -z "$BUCKET_URL_OK" ]; then
    echo "Release: REFUSED. CLOUDFLARE_BUCKET_URL must start with https://, end without a slash, and not be an r2.dev address, which Cloudflare limits."
    exit 1
  fi
fi

SCHEMA=./libraries/nestjs-libraries/src/database/prisma/schema.prisma
SQL=$(pnpm dlx prisma@6.5.0 migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel "$SCHEMA" --script)

if ! printf '%s\n' "$SQL" | grep -Eq '^(ALTER|CREATE|DROP)'; then
  echo "Schema: nothing to change."
  exit 0
fi

if printf '%s\n' "$SQL" | grep -Eiq 'DROP |TRUNCATE|DELETE |RENAME |ALTER COLUMN|SET NOT NULL'; then
  echo "Schema: REFUSED. This release would remove or rewrite data:"
  printf '%s\n' "$SQL" | grep -Ei 'DROP |TRUNCATE|DELETE |RENAME |ALTER COLUMN|SET NOT NULL'
  exit 1
fi

echo "Schema: applying"
printf '%s\n' "$SQL" | grep -Ev '^--'
printf '%s\n' "$SQL" | pnpm dlx prisma@6.5.0 db execute --stdin --url "$DATABASE_URL"
