# history dashboard

Fast single-page viewer for the cross-agent session archive. Stack: Vite + Preact +
Tailwind, ~15 KB gz, no Appwrite SDK (hand-rolled REST), native `DecompressionStream`
for transcripts, line-diff view reconstructed from transcript tool-calls.

## Build & run

```bash
npm install
export VITE_APPWRITE_ENDPOINT=https://your-appwrite/v1
export VITE_APPWRITE_PROJECT=your-project
npm run build          # static output in dist/
npm run dev            # local dev server on :5173
```

## Deploy

From the repo root: `./deploy.sh` (builds and pushes a tarball to Appwrite Sites,
then activates it). A git `pre-push` hook runs it automatically whenever pushed
commits touch `dashboard/`. Requires `APPWRITE_API_KEY` in the environment
(`~/.hermes/.env` on the author's machine) and the `appwrite` CLI.

## Auth model

The site talks to Appwrite directly as a logged-in Appwrite user (email/password
session cookie, `credentials: "include"`). Tables/buckets are `read("users")` —
nothing is public. Application-type users do **not** work (their sessions are
ignored); use a regular user.

## Share links

Per-session public links: `https://history.nokrit.com/#/s/<token>` where `<token>` is a
32-hex-char capability secret. Guests see a read-only snapshot of one session — nothing
else in the archive is enumerable or public.

- **Create:** open a chat → `share` → pick expiry (1h / 1 day / 7 days / 30 days / none) →
  the dashboard uploads a point-in-time snapshot JSON and creates the control row.
- **Expiry** is enforced **server-side** by the resolver function (Appwrite 2.x has no
  row/file `$expireAt` — the function is why it exists). Revocation = delete the row
  (instant); the dashboard's `shares` panel does this.
- Shares are **frozen at creation**: later re-syncs of the source session do not update
  an existing link. Re-share to refresh.

Fixed IDs (provisioned by `share/setup.mjs`, idempotent — run once with `APPWRITE_API_KEY`):
database `shares`, table `shares`, bucket `share-snapshots` (all `("users")` perms),
function `share-resolver` (runtime node-22, `execute("any")`, scopes `rows.read` +
`files.read`). Guests reach data **only** through the function; the function reads the
table/bucket with its injected key.

Gotchas: the executions REST takes the payload in the `body` field (not `data`); the
node-22 runtime has no `res.status()` — return native `Response` objects; `req.bodyJson`
throws on empty bodies.

## Notes for your own instance

- Register the site's origin as a web **platform** in your Appwrite project (CORS).
- Schema expected: databases `pi` and `hermes`, each with `sessions` / `messages` /
  `artifacts` tables and `*-sessions` / `*-artifacts` storage buckets — exactly what
  `pi-extension/setup.mjs` and `hermes-plugin/setup.py` provision.
- Appwrite ≥2.6 TablesDB REST: bulk upsert is `PUT /rows`; queries use the expanded
  `{"method","attribute","values"}` form; equality is `equal` (not `eq`); list pages
  cap at 100.
