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
  let currentAudio = null;
  let deviceSpeech = null;

  function stopDeviceSpeech() {
    if (!deviceSpeech) return;
    deviceSpeech = null;
    window.speechSynthesis.cancel();
  }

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
    stopDeviceSpeech();
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.removeAttribute('src');
      currentAudio.load();
      currentAudio = null;
    }
    content.onkeydown = null;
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
      cloze: () => showCloze(unit.cloze),
      listening: () => showListening(),
      grammar: showGrammar,
    };
    activities[mode]();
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

  function normalize(text) {
    return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
  }

  function showCloze(round, missed = [], index = 0) {
    if (index >= round.length) {
      content.innerHTML = `
        <h2>Blanks complete</h2><p>${round.length - missed.length} / ${round.length} correct without a reveal.</p>
        <div class="tb-row-actions">
          ${missed.length ? '<button class="tb-btn" id="tsp-retry">Retry missed blanks</button>' : ''}
          <button class="tb-btn ghost" id="tsp-restart">Start again</button>
        </div>`;
      if (missed.length) $('tsp-retry').onclick = () => showCloze(missed);
      $('tsp-restart').onclick = () => showCloze(unit.cloze);
      ($('tsp-retry') || $('tsp-restart')).focus();
      return;
    }
    const item = round[index];
    content.innerHTML = `
      <p class="tsp-muted">Blank ${index + 1} of ${round.length}</p>
      <p class="tsp-prompt">${esc(item.before)}<span class="tsp-blank" aria-label="blank">　</span>${esc(item.after)}</p>
      ${item.hint ? `<p>${esc(item.hint)}</p>` : ''}
      <form id="tsp-cloze-form">
        <label class="tsp-answer">Fill in the blank
          <input class="tb-input" id="tsp-answer" autocomplete="off" spellcheck="false" required></label>
        <div class="tb-row-actions">
          <button class="tb-btn" id="tsp-check" type="submit">Check</button>
          <button class="tb-btn ghost" id="tsp-reveal" type="button">Reveal</button>
          <button class="tb-btn ghost" id="tsp-next" type="button" hidden>Next</button>
        </div>
      </form>
      <div class="tsp-feedback" id="tsp-feedback" role="status"></div>`;
    const answer = $('tsp-answer');
    const next = $('tsp-next');
    const feedback = $('tsp-feedback');
    function finish(correct, revealed = false) {
      if (!correct) missed.push(item);
      feedback.textContent = correct ? 'Correct.' : (revealed ? 'Answer revealed.' : 'Expected answer.');
      feedback.append(document.createTextNode(' ' + item.answer));
      content.querySelector('.tsp-blank').textContent = item.answer;
      answer.readOnly = true;
      $('tsp-check').hidden = $('tsp-reveal').hidden = true;
      next.hidden = false;
      next.focus();
    }
    $('tsp-cloze-form').onsubmit = event => {
      event.preventDefault();
      if (!next.hidden || !answer.value.trim()) return;
      finish([item.answer, ...item.alternatives].some(option => normalize(option) === normalize(answer.value)));
    };
    $('tsp-reveal').onclick = () => finish(false, true);
    next.onclick = () => {
      showCloze(round, missed, index + 1);
      $('tsp-answer')?.focus();
    };
  }

  function showListening() {
    const clips = unit.listening;
    let part = 1;
    let speed = 1;
    let task = 'transcribe';
    content.innerHTML = `
      <h2>Listen to the story</h2>
      <p class="tsp-muted">Synthesized audio · Replay at normal or slower speed.</p>
      <div class="tsp-unit">
        <label class="tb-field"><span>Audio</span><select class="tb-input" id="tsp-clip">
          <option value="0">Full story</option>
          ${clips.map((_, index) => `<option value="${index + 1}">Part ${index + 1} of ${clips.length}</option>`).join('')}
        </select></label>
        <label class="tb-field"><span>Task</span><select class="tb-input" id="tsp-task">
          <option value="transcribe">Transcribe</option><option value="translate">Translate</option>
        </select></label>
      </div>
      <div id="tsp-listen-exercise"></div>`;
    $('tsp-clip').value = String(part);
    $('tsp-clip').onchange = event => {
      part = Number(event.target.value);
      listeningExercise();
    };
    $('tsp-task').onchange = event => {
      task = event.target.value;
      setPrompt();
    };

    function setPrompt() {
      const draft = $('tsp-listen-answer');
      const prompt = task === 'transcribe' ? 'Type what you hear' : 'Type an English translation';
      const label = $('tsp-listen-label');
      label.textContent = prompt;
      if (draft.dataset.task !== task) {
        draft.value = '';
        draft.dataset.task = task;
      }
    }

    function listeningExercise() {
      stopDeviceSpeech();
      currentAudio?.pause();
      const activeClips = part ? [clips[part - 1]] : clips;
      const text = activeClips.map(clip => clip.text).join('\n');
      const english = activeClips.map(clip => clip.translation).join('\n');
      $('tsp-listen-exercise').innerHTML = `
        <audio class="tsp-audio" id="tsp-audio" preload="none" controls aria-label="Story audio"></audio>
        <div class="tb-row-actions">
          <button class="tb-btn ghost" id="tsp-speed" type="button" aria-pressed="${speed < 1}">Slow (0.75×)</button>
          <button class="tb-btn ghost" id="tsp-audio-retry" type="button" hidden>Retry audio</button>
          ${pack.lang === 'yue' && window.speechSynthesis
            ? '<button class="tb-btn ghost" id="tsp-device-voice" type="button">Use device voice</button>' : ''}
        </div>
        <p class="tsp-muted" id="tsp-audio-status" role="status"></p>
        <label class="tsp-answer"><span id="tsp-listen-label"></span>
          <textarea class="tb-input" id="tsp-listen-answer" rows="${part ? 3 : 6}" spellcheck="false"></textarea>
        </label>
        <details id="tsp-reference">
          <summary>Reveal transcript and translation</summary>
          <p class="tsp-story-text tsp-target">${esc(text)}</p>
          <p class="tsp-story-text">${esc(english)}</p>
        </details>
        <div class="tb-row-actions">
          <button class="tb-btn ghost" id="tsp-prev-clip" type="button" ${part === 0 ? 'disabled' : ''}>Previous</button>
          <button class="tb-btn" id="tsp-next-clip" type="button" ${part === clips.length ? 'disabled' : ''}>Next part</button>
        </div>`;
      setPrompt();
      const player = currentAudio = $('tsp-audio');
      const message = $('tsp-audio-status');
      const retry = $('tsp-audio-retry');
      const device = $('tsp-device-voice');
      player.src = `${api}/${unitNumber}/audio/${part}.mp3`;
      player.defaultPlaybackRate = player.playbackRate = speed;
      player.addEventListener('play', stopDeviceSpeech);
      player.addEventListener('error', () => {
        if (player !== currentAudio) return;
        message.textContent = 'Audio unavailable. Try again.';
        retry.hidden = false;
      });
      player.addEventListener('playing', () => {
        retry.hidden = true;
        message.textContent = '';
      });
      if (device) device.onclick = () => {
        stopDeviceSpeech();
        const voice = window.speechSynthesis.getVoices().find(item => /^(yue(?:[-_]|$)|zh[-_]HK$)/i.test(item.lang));
        if (!voice) {
          message.textContent = 'No Cantonese device voice is available.';
          return;
        }
        player.pause();
        const utterance = deviceSpeech = new SpeechSynthesisUtterance(text);
        utterance.voice = voice;
        utterance.lang = voice.lang;
        utterance.rate = speed;
        message.textContent = 'Playing with your device voice.';
        utterance.onend = () => {
          if (deviceSpeech !== utterance) return;
          deviceSpeech = null;
          message.textContent = '';
        };
        utterance.onerror = () => {
          if (deviceSpeech !== utterance) return;
          deviceSpeech = null;
          message.textContent = 'Device voice unavailable. Try the audio player.';
        };
        window.speechSynthesis.speak(utterance);
      };
      retry.onclick = () => {
        message.textContent = '';
        retry.hidden = true;
        player.load();
        player.play().catch(() => {
          message.textContent = 'Audio unavailable. Try again.';
          retry.hidden = false;
        });
      };
      $('tsp-speed').onclick = event => {
        speed = speed === 1 ? 0.75 : 1;
        player.defaultPlaybackRate = player.playbackRate = speed;
        event.target.setAttribute('aria-pressed', String(speed < 1));
      };
      function go(offset, focusId) {
        part += offset;
        $('tsp-clip').value = String(part);
        listeningExercise();
        const button = $(focusId);
        (button.disabled ? $('tsp-clip') : button).focus();
      }
      $('tsp-prev-clip').onclick = () => go(-1, 'tsp-prev-clip');
      $('tsp-next-clip').onclick = () => go(1, 'tsp-next-clip');
    }
    listeningExercise();
  }

  function showGrammar() {
    content.innerHTML = `
      <h2>Unit grammar</h2>
      <dl class="tsp-grammar">${unit.grammar.map(point => `
        <div><dt>${esc(point.pattern)}</dt><dd>${esc(point.explanation)}
          <blockquote><div class="tsp-target">${esc(point.example.text)}</div>
          <div>${esc(point.example.translation)}</div></blockquote>
        </dd></div>`).join('')}</dl>`;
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
  window.addEventListener('pagehide', stopDeviceSpeech);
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
