// resepti-proxy: turns a recipe screenshot into structured recipe JSON using Claude.
//
// Endpoints (all require the X-Auth-Password header):
//   POST /verify   -> { ok: true }
//   POST /analyze  body { image: "<base64 JPEG>" } -> { recipe: {...} }
//
// The prompt, model and token limit live here, not in the browser, so the
// worker cannot be used as a general-purpose Anthropic API proxy.

const MAX_IMAGE_BASE64_CHARS = 7_000_000; // ~5 MB decoded, the API's per-image limit
const MAX_BODY_BYTES = MAX_IMAGE_BASE64_CHARS + 1024;

const EXTRACT_PROMPT = `Analysoi tämä reseptikuvakaappaus ja palauta reseptin tiedot AINOASTAAN seuraavan JSON-rakenteen mukaisesti. Älä lisää mitään muuta tekstiä vastauksen ympärille.

{
  "title": "reseptin nimi",
  "servings": 4,
  "servingsUnit": "annosta",
  "sections": [
    {
      "name": "osion otsikko tai tyhjä merkkijono",
      "ingredients": [
        { "amount": "400", "unit": "g", "name": "maustamattomia broilerinsuikaleita" }
      ]
    }
  ],
  "instructions": ["Vaihe 1 teksti.", "Vaihe 2 teksti."],
  "notes": "vinkit tai tyhjä merkkijono jos ei vinkkejä",
  "tags": ["pasta", "kana", "arkiruoka"]
}

Tärkeää:
- amount on aina merkkijono (esim. "½", "2-3", "400")
- Jos reseptissä ei ole osioita, käytä yhtä osiota tyhjällä nimellä
- tags: ehdota 2-4 kuvaavaa kategoriaa suomeksi`;

const encoder = new TextEncoder();

const MAX_TEXT = 2000;
const MAX_ITEMS = 100;

// Model output is untrusted: keep only the fields the form uses, with the
// types it expects. Numbers are accepted where text is expected and
// converted, anything else is dropped.
function text(value) {
  if (typeof value === 'string') return value.trim().slice(0, MAX_TEXT);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function textList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(text).filter(Boolean).slice(0, MAX_ITEMS);
}

function normalizeRecipe(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const sections = (Array.isArray(raw.sections) ? raw.sections : [])
    .filter(s => s && typeof s === 'object')
    .slice(0, MAX_ITEMS)
    .map(s => ({
      name: text(s.name),
      ingredients: (Array.isArray(s.ingredients) ? s.ingredients : [])
        .filter(i => i && typeof i === 'object')
        .slice(0, MAX_ITEMS)
        .map(i => ({ amount: text(i.amount), unit: text(i.unit), name: text(i.name) }))
        .filter(i => i.amount || i.unit || i.name),
    }))
    .filter(s => s.name || s.ingredients.length);

  const servings = Number(raw.servings);
  const recipe = {
    title: text(raw.title),
    servings: Number.isFinite(servings) && servings > 0 ? servings : null,
    servingsUnit: text(raw.servingsUnit),
    sections,
    instructions: textList(raw.instructions),
    notes: text(raw.notes),
    tags: [...new Set(textList(raw.tags))].slice(0, 10),
  };

  // An empty answer would clear the form and still look like a success.
  const hasContent = recipe.title || sections.some(s => s.ingredients.length) || recipe.instructions.length;
  return hasContent ? recipe : null;
}

function timingSafeEqual(a, b) {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  // Don't return early on length mismatch: that would leak the secret's length.
  if (aBytes.byteLength !== bBytes.byteLength) {
    return !crypto.subtle.timingSafeEqual(aBytes, aBytes);
  }
  return crypto.subtle.timingSafeEqual(aBytes, bBytes);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const headers = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Auth-Password',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (allowed.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function analyze(request, env, cors) {
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > MAX_BODY_BYTES) return json({ error: 'Kuva on liian suuri' }, 413, cors);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Virheellinen pyyntö' }, 400, cors);
  }

  const image = body?.image;
  if (typeof image !== 'string' || image.length === 0) {
    return json({ error: 'Kuva puuttuu' }, 400, cors);
  }
  if (image.length > MAX_IMAGE_BASE64_CHARS) {
    return json({ error: 'Kuva on liian suuri' }, 413, cors);
  }
  // Base64 JPEG data always starts with "/9j/" (bytes FF D8 FF).
  if (!/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(image)) {
    return json({ error: 'Kuvan pitää olla JPEG' }, 400, cors);
  }

  let upstream;
  try {
    upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: env.MODEL,
        max_tokens: 2048,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: EXTRACT_PROMPT },
          ],
        }],
      }),
    });
  } catch (e) {
    console.error('Anthropic request failed', e);
    return json({ error: 'Analyysipalvelu ei vastannut' }, 502, cors);
  }

  if (!upstream.ok) {
    // Log details for `wrangler tail`, but don't expose them to the client.
    console.error('Anthropic API error', upstream.status, await upstream.text());
    const status = upstream.status === 429 ? 429 : 502;
    return json({ error: 'Analyysi epäonnistui' }, status, cors);
  }

  let data;
  try {
    data = await upstream.json();
  } catch (e) {
    console.error('Anthropic API returned non-JSON', e);
    return json({ error: 'Analyysi epäonnistui' }, 502, cors);
  }
  const answer = data?.content?.find?.(c => c?.type === 'text')?.text;
  const match = typeof answer === 'string' ? answer.match(/\{[\s\S]*\}/) : null;
  let recipe = null;
  try {
    recipe = match ? normalizeRecipe(JSON.parse(match[0])) : null;
  } catch {
    recipe = null;
  }
  if (!recipe) {
    return json({ error: 'Kuvasta ei saatu reseptiä' }, 422, cors);
  }
  return json({ recipe }, 200, cors);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    try {
      return await handle(request, env, cors);
    } catch (e) {
      // Unexpected failure (e.g. the rate limiter): answer with CORS headers
      // so the browser can read the status, and keep details in the logs.
      console.error('Unhandled error', e);
      return json({ error: 'Palvelinvirhe' }, 500, cors);
    }
  },
};

async function handle(request, env, cors) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }
  if (request.method !== 'POST') {
    return json({ error: 'Metodia ei tueta' }, 405, cors);
  }

  // Throttle per client IP before checking the password, so the password
  // can't be brute-forced quickly.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const { success } = await env.RATE_LIMITER.limit({ key: ip });
  if (!success) return json({ error: 'Liian monta pyyntöä, yritä hetken päästä' }, 429, cors);

  if (!env.AUTH_PASSWORD || !env.ANTHROPIC_API_KEY || !env.MODEL) {
    console.error('Worker is missing AUTH_PASSWORD, ANTHROPIC_API_KEY or MODEL');
    return json({ error: 'Palvelin on konfiguroitu väärin' }, 500, cors);
  }

  const password = request.headers.get('X-Auth-Password') || '';
  if (!timingSafeEqual(password, env.AUTH_PASSWORD)) {
    return json({ error: 'Luvaton pyyntö' }, 401, cors);
  }

  const { pathname } = new URL(request.url);
  if (pathname === '/verify') return json({ ok: true }, 200, cors);
  if (pathname === '/analyze') return analyze(request, env, cors);
  return json({ error: 'Ei löydy' }, 404, cors);
}
