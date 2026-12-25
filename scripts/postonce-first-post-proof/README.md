# First post, proven on one Mac with no real platform (D-163)

This folder runs the real app (backend, worker, frontend, Postgres, Redis,
Temporal) and puts a stand-in where Bluesky would be. Nothing leaves the
machine: every connection to a host that is not local is refused and logged.

It proves that a new account can connect Bluesky with an app password, write a
post, approve it, schedule it a minute ahead, and see it published with its
link. It also proves what the person is told when the platform refuses, when
the app password is revoked, when the platform is down, and when a post is
found too late.

It does not prove anything about the real Bluesky. See "What only a real
account can prove" in `reports/first-post/FIRST-POST.md`.

## The two files

- `edge.cjs` is loaded into the backend and the worker with
  `NODE_OPTIONS=--require`. It answers DNS for the stand-in's host names with
  203.0.113.10 (a documentation address, so the app's own guard against
  private addresses still runs and passes), sends those connections to the
  stand-in on 127.0.0.1, and refuses every other host that is not local.
  Each decision is one line in `STANDIN_EDGE_LOG`.
- `standin.cjs` is an HTTPS server that plays a Bluesky server
  (`standin.test`) and the public read side (`public.api.bsky.app`) for one
  made-up account. The word in `STANDIN_MODE_FILE` decides how it answers,
  and can be changed while it runs:
  - `accept`: log in and post normally.
  - `refuse-post`: log in, then refuse the post with a 400.
  - `refuse-login`: say the app password is not valid (401).
  - `busy`: answer 503 to logging in and posting.

## What it needs

Homebrew `postgresql@17`, `redis` and the `temporal` CLI. No Docker.

Every value is made up at run time and kept outside the repository: a random
login password and app password in a scratch folder, a throwaway certificate
authority for the two host names, and a database that is deleted afterwards.
Nothing here reads `.env`, and no real account or key is used.

## Environment

For the app processes (never committed, written to a scratch file):

    DATABASE_URL, REDIS_URL, TEMPORAL_ADDRESS   the local services
    JWT_SECRET                                  random
    ENCRYPTION_KEY                              base64 of 32 random bytes
    FRONTEND_URL, MAIN_URL                      http://localhost:4200
    NEXT_PUBLIC_BACKEND_URL, BACKEND_INTERNAL_URL  http://localhost:3399
    NOT_SECURED=true  IS_GENERAL=true  STORAGE_PROVIDER=local  NODE_ENV=production

For the stand-in and the edge:

    STANDIN_PORT            port of the stand-in on 127.0.0.1
    STANDIN_PDS_HOST        standin.test
    STANDIN_HOSTS           standin.test,public.api.bsky.app
    STANDIN_MODE_FILE       file holding accept | refuse-post | refuse-login | busy
    STANDIN_ACCOUNT_FILE    JSON with the made-up handle, display name and app password
    STANDIN_TLS_KEY, STANDIN_TLS_CERT   certificate for the two host names
    STANDIN_LOG, STANDIN_EDGE_LOG       where each writes one line per request
    NODE_EXTRA_CA_CERTS     the throwaway certificate authority, so the app trusts the stand-in

## Order

1. Start Postgres, Redis and `temporal server start-dev` on spare ports.
2. `pnpm run prisma-db-push` against the local database.
3. Build the backend, the worker and the frontend, one at a time.
4. Start `node standin.cjs`.
5. Start the backend, the worker and the frontend with
   `NODE_OPTIONS="--require <this folder>/edge.cjs"` set.
6. Open http://localhost:4200, sign up, and connect Bluesky with service
   `https://standin.test`, the made-up handle and the made-up app password.
7. Change the word in the mode file to walk each failure.

Afterwards stop every process by its process id and delete the scratch folder.

To stand in for an outage without waiting, stop the worker, schedule a post,
and move its `dueAt` back in the local database (the column is UTC), then
start the worker again.
