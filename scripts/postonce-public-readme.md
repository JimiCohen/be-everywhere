# Be Everywhere: source code

This is the source code of the version of **Be Everywhere** that runs at
[beeverywhere.org](https://beeverywhere.org).

**Be Everywhere is a modified version of
[Postiz](https://github.com/gitroomhq/postiz-app)**, free software made by the
Postiz project. We have been changing it since December 2026. Be Everywhere is
run by Treegens Regeneration Inc. and is not run or endorsed by the Postiz
project.

## Licence

GNU Affero General Public License, version 3: see [LICENSE](LICENSE). Our
changes are under the same licence. There is no warranty. You may read, run,
change and share this code under its terms.

## What we changed

The history of this repository is Postiz's own up to the version we started
from. Every commit after that is one of our releases, so comparing the two
shows every change. Most of our code is in:

- `libraries/nestjs-libraries/src/postonce/`: platform rules, checks, captions,
  scheduling and publishing
- `apps/frontend/src/components/postonce/`: our screens and pages
- `playbooks/`: what we follow for each platform

`PostOnce` is the name the code still uses for Be Everywhere.

Not in here: keys, customers' data and our internal notes. The code and its
tests sometimes name those notes (`docs/`, or a number such as `D-178`).

## Run it

You need Node.js 22, pnpm 10, PostgreSQL, Redis and Temporal.

1. Copy `.env.example` to `.env` and fill in the database, Redis, Temporal and
   the two secrets, `JWT_SECRET` and `ENCRYPTION_KEY`.
2. `pnpm install`
3. `pnpm run prisma-db-push`
4. `pnpm run build`
5. `pnpm run start:prod:backend`, `pnpm run start:prod:orchestrator` and
   `pnpm run start:prod:frontend`

The site itself is built with `Dockerfile.fly` and `fly.toml`. Postiz's own
README, with its documentation, is [README.postiz.md](README.postiz.md).

## Questions

About Be Everywhere, and for a security problem in it: jimi@treegens.org.
About Postiz: its own repository.
