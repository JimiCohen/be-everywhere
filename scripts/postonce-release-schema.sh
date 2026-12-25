#!/bin/sh
# PostOnce release step (D-159): bring the database to this release's schema,
# adding only. `prisma db push` refuses a new unique index on an existing table
# and silently drops an empty column; this applies the same diff, and stops
# before anything that removes or rewrites data.
set -eu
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
