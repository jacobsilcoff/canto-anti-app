(() => {
  const $ = id => document.getElementById(id);
  const esc = text => String(text ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
  const docId = Number(location.pathname.split('/')[2]);
  const api = '/api/textbooks/' + docId + '/study';
  const content = $('tsp-content');
  const selector = $('tsp-unit');
  const tabs = [...document.querySelectorAll('#tsp-modes button')];
  const params = new URLSearchParams(location.search);
  let pack, unit, unitNumber;
  let mode = tabs.some(tab => tab.dataset.mode === params.get('mode')) ? params.get('mode') : 'vocab';
  let disposeActivity;
  const audioPreferences = { captions: 'hidden', speed: '1', english: false };
  const listeningDrafts = new Map();
  const worksheets = new Map();

  function status(text, error = false) {
    const node = $('tsp-status');
    node.textContent = text;
    node.classList.toggle('tb-error', error);
    node.hidden = !text;
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(typeof data.detail === 'string' ? data.detail : 'The request failed. Try again.');
    }
    return response.json();
  }

  function showBook(data, requestedUnit = 0) {
    pack = data.pack;
    listeningDrafts.clear();
    worksheets.clear();
    status('');
    $('tsp-title').textContent = pack?.title || data.title;
    $('tsp-import').hidden = false;
    $('tsp-workspace').hidden = !pack;
    if (!pack) return;
    $('tsp-replace').append($('tsp-import'));
    $('tsp-import-hint').textContent = 'Import a revised JSON study pack for this PDF.';
    selector.replaceChildren(...pack.units.map((entry, index) => {
      return new Option(`Unit ${index + 1} · ${entry.title}`, String(index + 1));
    }));
    selector.value = String(requestedUnit >= 1 && requestedUnit <= pack.units.length ? requestedUnit : 1);
    selectUnit();
  }

  function selectUnit() {
    unitNumber = Number(selector.value);
    unit = pack.units[unitNumber - 1];
    $('tsp-source').href = `/textbooks?book=${docId}&page=${unit.start}`;
    $('tsp-source').textContent = unit.start === unit.end
      ? `Open PDF · p. ${unit.start}` : `Open PDF · pp. ${unit.start}–${unit.end}`;
    render();
  }

  function render() {
    disposeActivity?.();
    disposeActivity = null;
    content.replaceChildren();
    for (const tab of tabs) {
      tab.hidden = Array.isArray(unit[tab.dataset.mode]) && !unit[tab.dataset.mode].length;
    }
    if (tabs.find(tab => tab.dataset.mode === mode)?.hidden) mode = 'vocab';
    tabs.forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode)));
    history.replaceState(null, '', `${location.pathname}?unit=${unitNumber}&mode=${mode}`);
    const activities = {
      vocab: showVocabulary,
      match: () => VocabMatch.mount(content, unit.vocab),
      cloze: () => showPractice(false),
      listening: showListening,
      grammar: () => showPractice(true),
    };
    disposeActivity = activities[mode]();
  }

  function showVocabulary() {
    const available = new Set(unit.vocab.map(word => word.target_text)).size;
    content.innerHTML = `
      <h2>Unit vocabulary</h2>
      <p class="tsp-muted">${available} words and expressions</p>
      <div class="tb-row-actions">
        <button class="tb-btn" type="button" id="tsp-save-cards">Save unit to Flashcards</button>
      </div>
      <p id="tsp-save-result" role="status"></p>
      <ol class="tsp-vocab">${unit.vocab.map(word => `
        <li><div><span class="tsp-target">${esc(word.target_text)}</span>
        ${word.romanization ? `<span class="tsp-romanization">${esc(word.romanization)}</span>` : ''}
        </div><div>${esc(word.source_text)}</div></li>`).join('')}</ol>`;
    const save = $('tsp-save-cards');
    const result = $('tsp-save-result');
    const lang = pack.lang;
    save.onclick = async () => {
      save.disabled = true;
      result.textContent = 'Saving…';
      try {
        const data = await request(`${api}/${unitNumber}/cards`, { method: 'POST' });
        result.textContent = `${data.created} new · ${data.reused} already in your cards. `;
        const link = document.createElement('a');
        link.href = `/cards?label_id=${data.label_id}&study=1`;
        link.textContent = 'Study in Flashcards';
        link.onclick = async event => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (window.setAppLanguage) await window.setAppLanguage(lang);
          location.assign(link.href);
        };
        result.append(link);
      } catch (error) {
        result.textContent = error.message;
        save.disabled = false;
      }
    };
  }

  function showPractice(grammar) {
    const key = `${unitNumber}:${mode}`;
    if (!worksheets.has(key)) worksheets.set(key, {});
    TextbookPractice.mount(content, { unit, grammar, state: worksheets.get(key) });
  }

  function showListening() {
    const number = unitNumber;
    if (!listeningDrafts.has(number)) listeningDrafts.set(number, new Map());
    return TextbookListening.mount(content, {
      clips: unit.listening,
      lang: pack.lang,
      audioUrl: part => `${api}/${number}/audio/${part}.mp3`,
      preferences: audioPreferences,
      drafts: listeningDrafts.get(number),
    });
  }

  selector.onchange = selectUnit;
  $('tsp-modes').onclick = event => {
    const tab = event.target.closest('button[data-mode]');
    if (tab && tab.dataset.mode !== mode) {
      mode = tab.dataset.mode;
      render();
    }
  };

  const fileInput = $('tsp-file');
  window.addEventListener('pagehide', () => disposeActivity?.());
  window.addEventListener('pageshow', event => {
    if (event.persisted && unit) render();
  });
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      status('Study pack too large (max 8 MB).', true);
      return;
    }
    fileInput.disabled = true;
    status('Importing study pack…');
    const body = new FormData();
    body.append('file', file);
    try {
      showBook(await request(api, { method: 'PUT', body }), unitNumber);
      $('tsp-replace').parentElement.open = false;
      status('Study pack imported.');
    } catch (error) {
      status(error.message, true);
    } finally {
      fileInput.disabled = false;
    }
  };

  request(api).then(data => {
    const pdfPage = Number(params.get('page'));
    const pageUnit = data.pack?.units.findIndex(entry => entry.start <= pdfPage && pdfPage <= entry.end) + 1;
    showBook(data, Number(params.get('unit')) || pageUnit || 1);
  }).catch(error => status(error.message, true));
})();
