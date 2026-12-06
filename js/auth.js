const _AUTH_PW_KEY  = 'reseptikirja_pw';
const _AUTH_URL_KEY = 'reseptikirja_worker';
const DEFAULT_WORKER_URL = 'https://resepti-proxy.mattijkakko.workers.dev';

function getWorkerUrl() { return (localStorage.getItem(_AUTH_URL_KEY) || '').replace(/\/$/, ''); }
function getPassword()  { return localStorage.getItem(_AUTH_PW_KEY) || ''; }

function _saveAuth(url, pw) {
  localStorage.setItem(_AUTH_URL_KEY, url.replace(/\/$/, ''));
  localStorage.setItem(_AUTH_PW_KEY, pw);
}

function clearAuth() {
  localStorage.removeItem(_AUTH_PW_KEY);
  localStorage.removeItem(_AUTH_URL_KEY);
}

// Turns a failed worker response into a readable Finnish message. Older
// worker versions returned the upstream error object in `error`, so only a
// string is shown as-is.
function workerErrorMessage(status, data) {
  if (status === 429) return 'Liian monta pyyntöä. Yritä hetken päästä uudelleen.';
  const err = data && data.error;
  if (typeof err === 'string' && err) return err;
  if (err && typeof err.message === 'string' && err.message) return err.message;
  if (status >= 500) return `Palvelinvirhe (HTTP ${status}). Yritä myöhemmin uudelleen.`;
  return `HTTP ${status}`;
}

// Returns { ok: true } or { ok: false, unauthorized, message }. Throws on a
// network error (including a CORS rejection).
async function _checkAuth(url, pw) {
  const r = await fetch(`${url}/verify`, {
    method: 'POST',
    headers: { 'X-Auth-Password': pw },
  });
  if (r.ok) return { ok: true };
  if (r.status === 401) return { ok: false, unauthorized: true, message: 'Väärä salasana.' };
  const data = await r.json().catch(() => ({}));
  return { ok: false, unauthorized: false, message: workerErrorMessage(r.status, data) };
}

// Shared by all pages (auth.js is loaded before every page script).
function toast(msg, duration = 3000) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('show'), duration);
}

async function requireAuth() {
  const url = getWorkerUrl();
  const pw  = getPassword();
  if (url && pw) {
    // Recipes live in localStorage, so only a definite 401 locks the user out.
    // Rate limits, server errors and network failures keep the saved login.
    let res;
    try {
      res = await _checkAuth(url, pw);
    } catch {
      res = { ok: false, unauthorized: false, message: 'Palvelimeen ei saatu yhteyttä.' };
    }
    if (res.ok) return;
    if (!res.unauthorized) {
      toast(res.message.replace(/[.!?]?$/, '.') + ' Kuvan analysointi ei ehkä toimi.', 6000);
      return;
    }
  }
  await new Promise(resolve => _showLogin(resolve));
}

function _showLogin(onSuccess) {
  const overlay = document.createElement('div');
  overlay.className = 'login-overlay';
  overlay.innerHTML = `
    <div class="login-card">
      <div class="login-logo">Reseptikirja</div>
      <p class="login-sub">Kirjaudu sisään jatkaaksesi</p>
      <div class="field">
        <label for="l-url">Worker-osoite</label>
        <input id="l-url" type="url" placeholder="https://resepti-proxy.käyttäjä.workers.dev" autocomplete="url">
      </div>
      <div class="field">
        <label for="l-pw">Salasana</label>
        <input id="l-pw" type="password" placeholder="••••••••" autocomplete="current-password">
      </div>
      <p id="l-err" class="login-err" hidden></p>
      <button id="l-btn" class="btn btn-primary" style="width:100%;margin-top:4px">Kirjaudu</button>
    </div>
  `;
  document.body.appendChild(overlay);

  const urlEl = overlay.querySelector('#l-url');
  const pwEl  = overlay.querySelector('#l-pw');
  const btn   = overlay.querySelector('#l-btn');
  const errEl = overlay.querySelector('#l-err');

  urlEl.value = getWorkerUrl() || DEFAULT_WORKER_URL;

  async function tryLogin() {
    const url = urlEl.value.trim().replace(/\/$/, '');
    const pw  = pwEl.value;
    if (!url || !pw) { _showErr('Täytä molemmat kentät.'); return; }

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    errEl.hidden = true;

    try {
      const res = await _checkAuth(url, pw);
      if (res.ok) {
        _saveAuth(url, pw);
        overlay.remove();
        onSuccess();
      } else {
        _showErr(res.message);
      }
    } catch {
      _showErr('Yhteys epäonnistui. Tarkista Worker-osoite.');
    }

    btn.disabled = false;
    btn.textContent = 'Kirjaudu';
  }

  function _showErr(msg) { errEl.textContent = msg; errEl.hidden = false; }

  btn.addEventListener('click', tryLogin);
  pwEl.addEventListener('keydown', e => { if (e.key === 'Enter') tryLogin(); });
  setTimeout(() => (urlEl.value ? pwEl : urlEl).focus(), 50);
}

document.addEventListener('DOMContentLoaded', () => {
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => { clearAuth(); location.reload(); });
  }
});
