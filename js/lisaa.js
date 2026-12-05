document.addEventListener('DOMContentLoaded', async () => {
  await requireAuth();

  // Only edit when ?id= matches a saved recipe; any other id opens a new recipe.
  const editId = new URLSearchParams(location.search).get('id');
  const existing = editId ? getRecipe(editId) : null;
  let imageBase64 = null;
  let tags = [];

  // ── Image upload ─────────────────────────────────────────────────────
  const uploadArea = document.getElementById('upload-area');
  const fileInput  = document.getElementById('file-input');
  const previewImg = document.getElementById('upload-preview');
  const analyzeBtn = document.getElementById('btn-analyze');

  uploadArea.addEventListener('dragover', e => { e.preventDefault(); uploadArea.classList.add('drag-over'); });
  uploadArea.addEventListener('dragleave', () => uploadArea.classList.remove('drag-over'));
  uploadArea.addEventListener('drop', e => {
    e.preventDefault();
    uploadArea.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file?.type.startsWith('image/')) loadFile(file);
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) loadFile(fileInput.files[0]);
  });

  function autoGrow(el) {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }

  // Re-encode every image as JPEG (max 1600 px on the longest side).
  // This guarantees the media type we send matches the data (PNG, WebP and
  // iPhone HEIC photos all become JPEG) and keeps the request small.
  const MAX_IMAGE_SIDE = 1600;

  async function loadFile(file) {
    try {
      const dataUrl = await toJpegDataUrl(file);
      imageBase64 = dataUrl.split(',')[1];
      previewImg.src = dataUrl;
      previewImg.style.display = 'block';
      analyzeBtn.disabled = false;
      document.getElementById('upload-hint').style.display = 'none';
    } catch (e) {
      console.error(e);
      clearImage(); // don't keep (and later analyze) the previously selected image
      toast('Kuvan lukeminen epäonnistui.');
    } finally {
      fileInput.value = ''; // allow picking the same file again
    }
  }

  function clearImage() {
    imageBase64 = null;
    previewImg.removeAttribute('src');
    previewImg.style.display = 'none';
    analyzeBtn.disabled = true;
    document.getElementById('upload-hint').style.display = '';
  }

  function toJpegDataUrl(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
          const canvas = document.createElement('canvas');
          // At least 1 px, or an extreme aspect ratio rounds a side to 0 and yields "data:,".
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas 2D context unavailable');
          ctx.fillStyle = '#fff'; // transparent PNG areas would otherwise turn black
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (!dataUrl.startsWith('data:image/jpeg')) throw new Error('JPEG encoding failed');
          resolve(dataUrl);
        } catch (e) {
          reject(e); // otherwise the promise never settles and no error is shown
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image decode failed')); };
      img.src = url;
    });
  }

  analyzeBtn.addEventListener('click', analyzeImage);

  async function analyzeImage() {
    if (!imageBase64) { toast('Valitse ensin kuva.'); return; }

    analyzeBtn.disabled = true;
    analyzeBtn.innerHTML = '<span class="spinner"></span> Analysoidaan…';

    try {
      const resp = await fetch(getWorkerUrl() + '/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Auth-Password': getPassword(),
        },
        body: JSON.stringify({
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } },
              { type: 'text', text: EXTRACT_PROMPT }
            ]
          }]
        })
      });

      if (resp.status === 401) {
        clearAuth();
        toast('Istunto vanhentunut. Kirjaudutaan ulos…');
        setTimeout(() => location.reload(), 1500);
        return;
      }

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error?.message || `HTTP ${resp.status}`);
      }

      const data = await resp.json();
      const text = data.content?.[0]?.text || '';
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('Vastauksessa ei ollut JSON-dataa.');
      const parsed = JSON.parse(match[0]);
      populateForm(parsed);
      toast('Resepti poimittu kuvasta!');
    } catch (e) {
      console.error(e);
      toast('Virhe: ' + e.message);
    } finally {
      analyzeBtn.disabled = false;
      analyzeBtn.textContent = 'Analysoi kuva';
    }
  }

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

  // ── Form population ──────────────────────────────────────────────────
  function populateForm(r) {
    document.getElementById('title').value = r.title || '';
    document.getElementById('servings').value = r.servings || '';
    document.getElementById('servings-unit').value = r.servingsUnit || 'annosta';

    const sectionsEl = document.getElementById('ing-sections');
    sectionsEl.innerHTML = '';
    for (const s of (r.sections || [])) addSection(s);

    const stepsEl = document.getElementById('steps');
    stepsEl.innerHTML = '';
    for (const step of (r.instructions || [])) addStep(step);

    const notesEl = document.getElementById('notes');
    notesEl.value = r.notes || '';
    setTimeout(() => autoGrow(notesEl), 0);
    setTags(r.tags || []);
  }

  // ── Load existing recipe for editing ─────────────────────────────────
  if (existing) {
    document.getElementById('page-title').textContent = 'Muokkaa reseptiä';
    populateForm(existing);
  } else {
    addSection({ name: '', ingredients: [{}] });
    addStep('');
  }

  // ── Ingredient sections ───────────────────────────────────────────────
  document.getElementById('add-section-btn').addEventListener('click', () => addSection({ name: '', ingredients: [{}] }));

  function addSection(data = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'ing-section form-card';
    wrap.innerHTML = `
      <div class="ing-section-header">
        <input type="text" placeholder="Osion nimi (esim. Kastike) – jätä tyhjäksi jos ei osiota" value="${esc(data.name || '')}">
        <button class="remove-btn" title="Poista osio">×</button>
      </div>
      <div class="ing-rows"></div>
      <button class="add-btn add-ing-btn">+ Lisää ainesosa</button>
    `;
    wrap.querySelector('.remove-btn').addEventListener('click', () => {
      if (document.querySelectorAll('.ing-section').length > 1) wrap.remove();
      else toast('Vähintään yksi osio tarvitaan.');
    });
    wrap.querySelector('.add-ing-btn').addEventListener('click', () => addIngRow(wrap.querySelector('.ing-rows'), {}));

    const rowsEl = wrap.querySelector('.ing-rows');
    for (const ing of (data.ingredients?.length ? data.ingredients : [{}])) addIngRow(rowsEl, ing);

    document.getElementById('ing-sections').appendChild(wrap);
  }

  function addIngRow(container, ing = {}) {
    const row = document.createElement('div');
    row.className = 'ing-row';
    row.innerHTML = `
      <input type="text" placeholder="Määrä" value="${esc(ing.amount || '')}" data-field="amount">
      <input type="text" placeholder="Yksikkö" value="${esc(ing.unit || '')}" data-field="unit">
      <input type="text" placeholder="Ainesosa" value="${esc(ing.name || '')}" data-field="name">
      <button class="remove-btn" title="Poista">×</button>
    `;
    row.querySelector('.remove-btn').addEventListener('click', () => row.remove());
    container.appendChild(row);
  }

  // ── Instructions ──────────────────────────────────────────────────────
  document.getElementById('add-step-btn').addEventListener('click', () => addStep(''));

  function addStep(text = '') {
    const stepsEl = document.getElementById('steps');
    const idx = stepsEl.children.length + 1;
    const row = document.createElement('div');
    row.className = 'step-row';
    row.innerHTML = `
      <div class="step-num">${idx}</div>
      <textarea placeholder="Vaihe ${idx}">${esc(text)}</textarea>
      <button class="remove-btn" title="Poista">×</button>
    `;
    row.querySelector('.remove-btn').addEventListener('click', () => {
      row.remove();
      renumberSteps();
    });
    stepsEl.appendChild(row);
    const ta = row.querySelector('textarea');
    ta.addEventListener('input', () => autoGrow(ta));
    if (text) setTimeout(() => autoGrow(ta), 0);
  }

  function renumberSteps() {
    document.querySelectorAll('#steps .step-row').forEach((row, i) => {
      row.querySelector('.step-num').textContent = i + 1;
      row.querySelector('textarea').placeholder = `Vaihe ${i + 1}`;
    });
  }

  // ── Tags ──────────────────────────────────────────────────────────────
  function setTags(list) {
    tags = [...list];
    renderTags();
  }

  function renderTags() {
    const wrap = document.getElementById('tags-wrap');
    const input = document.getElementById('tags-input');
    wrap.querySelectorAll('.tag').forEach(el => el.remove());
    for (const t of tags) {
      const span = document.createElement('span');
      span.className = 'tag';
      span.innerHTML = `${esc(t)}<button title="Poista">×</button>`;
      span.querySelector('button').addEventListener('click', () => {
        tags = tags.filter(x => x !== t);
        renderTags();
      });
      wrap.insertBefore(span, input);
    }
  }

  document.getElementById('tags-input').addEventListener('keydown', e => {
    const input = e.target;
    if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) {
      e.preventDefault();
      const val = input.value.trim().replace(/,+$/, '');
      if (val && !tags.includes(val)) { tags.push(val); renderTags(); }
      input.value = '';
    }
    if (e.key === 'Backspace' && !input.value && tags.length) {
      tags.pop();
      renderTags();
    }
  });
  document.getElementById('tags-wrap').addEventListener('click', () => document.getElementById('tags-input').focus());

  const notesTA = document.getElementById('notes');
  notesTA.addEventListener('input', () => autoGrow(notesTA));

  // ── Save ──────────────────────────────────────────────────────────────
  document.getElementById('btn-save').addEventListener('click', saveRecipe);
  document.getElementById('btn-cancel').addEventListener('click', () => history.back());

  function saveRecipe() {
    const title = document.getElementById('title').value.trim();
    if (!title) { toast('Anna reseptille nimi.'); document.getElementById('title').focus(); return; }

    const sections = [];
    for (const sectionEl of document.querySelectorAll('.ing-section')) {
      const name = sectionEl.querySelector('.ing-section-header input').value.trim();
      const ingredients = [];
      for (const row of sectionEl.querySelectorAll('.ing-row')) {
        const name2 = row.querySelector('[data-field=name]').value.trim();
        if (!name2) continue;
        ingredients.push({
          amount: row.querySelector('[data-field=amount]').value.trim(),
          unit:   row.querySelector('[data-field=unit]').value.trim(),
          name:   name2,
        });
      }
      if (ingredients.length) sections.push({ name, ingredients });
    }

    const instructions = [];
    for (const row of document.querySelectorAll('#steps .step-row')) {
      const text = row.querySelector('textarea').value.trim();
      if (text) instructions.push(text);
    }

    const servings = parseInt(document.getElementById('servings').value) || null;
    const servingsUnit = document.getElementById('servings-unit').value.trim() || 'annosta';

    const recipe = {
      id: existing ? existing.id : generateId(),
      title,
      servings,
      servingsUnit,
      sections,
      instructions,
      notes: document.getElementById('notes').value.trim(),
      tags: [...tags],
      createdAt: existing ? existing.createdAt : new Date().toISOString(),
    };

    upsertRecipe(recipe);
    location.href = `resepti.html?id=${encodeURIComponent(recipe.id)}`;
  }

  function esc(s) { return escapeHtml(s); }
});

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
