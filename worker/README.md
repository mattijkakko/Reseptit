# resepti-proxy

Cloudflare Worker that turns a recipe screenshot into recipe JSON with Claude.
See the header of `index.js` for the endpoints.

## Local development

The production worker only allows `https://mattijkakko.github.io` (CORS), so
a page served from `localhost` cannot use it. Do **not** add `localhost` to
`ALLOWED_ORIGINS` in `wrangler.toml`. Run a local worker instead:

```sh
cd worker
cp .dev.vars.example .dev.vars   # made-up values; .dev.vars is git-ignored
npx wrangler dev                 # http://localhost:8787
```

In another terminal, from the repository root:

```sh
python3 -m http.server 8000      # http://localhost:8000
```

Log in with worker address `http://localhost:8787` and the `AUTH_PASSWORD`
from `.dev.vars`. Use a separate browser profile or clear the saved login
afterwards, because the address is stored in `localStorage`.

With the made-up `ANTHROPIC_API_KEY`, login, CORS, rate limiting and input
validation work, but `/analyze` with a valid image fails with 502 at the
Anthropic call. That is expected. To test real analysis, put your own key in
`.dev.vars` (never commit it); it is billed to that key.

Values in `.dev.vars` override `[vars]` from `wrangler.toml` locally only;
they are never deployed.

## Deploy and secrets

Deployed by `.github/workflows/deploy-worker.yml` on pushes to `main` that
touch `worker/`. Secrets stay in Cloudflare across deploys:

```sh
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put AUTH_PASSWORD
```
