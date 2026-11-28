# Reseptit

Personal recipe book web app. Recipes can be added manually or analyzed with Claude (via a Cloudflare Worker proxy). UI language is **Finnish**; code, comments, commits and PRs are in **English**.

## Structure

- `index.html` + `js/index.js` – recipe list
- `resepti.html` + `js/resepti.js` – single recipe view
- `lisaa.html` + `js/lisaa.js` – add / edit recipe, Claude analysis
- `js/db.js` – data layer; recipes are stored in `localStorage` under `reseptikirja_v1` (per browser/device, no sync)
- `js/auth.js` – stores the Worker URL and password in `localStorage`, verifies them via `/verify`
- `css/style.css` – all styles
- `worker/` – Cloudflare Worker `resepti-proxy` (https://resepti-proxy.mattijkakko.workers.dev/)

No build step, no framework, no npm. Scripts are plain `<script>` tags loaded in order `db.js` → `auth.js` → page script, sharing globals. Keep it that way unless a change is explicitly agreed.

## Worker (`worker/`)

- Endpoints: `POST /verify`, `POST /analyze` (forwards `messages` to the Anthropic Messages API).
- Auth: `X-Auth-Password` header compared to the `AUTH_PASSWORD` secret.
- Secrets: `ANTHROPIC_API_KEY`, `AUTH_PASSWORD` – set with `wrangler secret put`, never committed.
- Deploy is **manual** (`cd worker && npx wrangler deploy`); it is not part of GitHub Actions. A merged PR touching `worker/` is not live until someone deploys it – say so in the PR.
- The model name is hard-coded in `worker/index.js`.

## Workflow

- `main` auto-deploys to GitHub Pages (`.github/workflows/deploy.yml`). **Never push to `main`.** Work in a branch (`feature/…`, `fix/…`, `chore/…`) and open a PR; Matti merges.
- Before starting, check the current state (`git log`, open branches/PRs) instead of assuming earlier plans were carried out.
- Ask before guessing when requirements are unclear.

## Testing

There are no automated tests. To check a change:

```sh
python3 -m http.server 8000   # then open http://localhost:8000
```

Check the affected pages manually, including on a narrow mobile viewport. Note that existing recipes live in the browser's `localStorage`: avoid changes to the stored data format unless they include a migration of `reseptikirja_v1` data.

## Pull requests and review

PR descriptions must stand on their own: what changed, why, how it was tested, and which parts are risky. Reviews are done in a separate Claude session with no access to the authoring conversation, so the PR and this file are all the reviewer gets.

When reviewing, report findings prioritized as **critical / should fix / nit**, and do not push changes to the branch unless asked.

### Review checklist

- Does the change do what the PR says, without breaking add / edit / view / delete?
- Is user-provided or Claude-generated text inserted safely (no unescaped `innerHTML`)?
- Any secrets, keys or passwords in code or commits?
- Worker: auth still enforced on every route, CORS not loosened further, error responses don't leak internals.
- Stored data format unchanged, or migrated?
