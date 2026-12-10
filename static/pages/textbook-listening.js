window.TextbookListening = (() => {
  function mount(root, { clips, lang, audioUrl, preferences, drafts }) {
    const cantonese = lang === 'yue';
    const get = id => root.querySelector('#tsp-' + id);
    let selection = 0;
    let storyPosition = 0;
    let deviceSpeech = null;
    let romanizationRequest;
    let closed = false;

    root.innerHTML = `
      <h2>Listen to the story</h2>
      <div class="tsp-listen-player">
        <div class="tsp-listen-controls">
          <button class="tb-btn" id="tsp-play-story" type="button">Play full story</button>
          <label class="tsp-speed">Speed
            <select class="tb-input" id="tsp-speed">
              <option value="0.65">0.65×</option><option value="0.75">0.75×</option>
              <option value="1">1×</option><option value="1.15">1.15×</option>
            </select>
          </label>
        </div>
        <p class="tsp-muted" id="tsp-playing">Full story</p>
        <audio class="tsp-audio" id="tsp-audio" preload="none" controls aria-label="Story audio"></audio>
        <p class="tsp-muted" id="tsp-audio-status" role="status"></p>
        ${cantonese && window.speechSynthesis ?
          '<button class="tb-btn ghost" id="tsp-device-voice" type="button" hidden>Use device voice</button>' : ''}
      </div>
      <div class="tsp-listen-heading">
        <h3>Sentences</h3>
        <div class="tsp-caption-controls">
          <label>Transcript
            <select class="tb-input" id="tsp-captions">
              <option value="hidden">Hidden</option>
              <option value="characters">${cantonese ? 'Characters' : 'Original'}</option>
              ${cantonese ? '<option value="roman">Jyutping</option><option value="both">Characters + Jyutping</option>' : ''}
            </select>
          </label>
          <label class="tsp-english-control"><input type="checkbox" id="tsp-english"> English</label>
        </div>
      </div>
      <ol class="tsp-sentences">
        ${clips.map((_, index) => `
          <li class="tsp-sentence">
            <button class="tsp-play-sentence" type="button" aria-label="Play sentence ${index + 1}">▶</button>
            <div class="tsp-sentence-content"></div>
          </li>`).join('')}
      </ol>
      <details class="tsp-listen-practice">
        <summary>Transcribe or translate</summary>
        <div class="tsp-listen-controls">
          <label>Task
            <select class="tb-input" id="tsp-task">
              <option value="transcribe">Transcribe</option><option value="translate">Translate</option>
            </select>
          </label>
          <p class="tsp-muted" id="tsp-draft-scope">Full story</p>
        </div>
        <label class="tsp-answer">
          <span id="tsp-draft-label">Type what you hear</span>
          <textarea class="tb-input" id="tsp-draft" rows="4" spellcheck="false"></textarea>
        </label>
        <button class="tb-btn ghost" id="tsp-compare" type="button">Show reference</button>
        <div class="tsp-listen-reference" id="tsp-reference" hidden></div>
      </details>`;

    const player = get('audio');
    const playStory = get('play-story');
    const speed = get('speed');
    const captions = get('captions');
    const english = get('english');
    const rows = [...root.querySelectorAll('.tsp-sentence')];
    const status = get('audio-status');
    const device = get('device-voice');
    const task = get('task');
    const draft = get('draft');
    const reference = get('reference');
    const compare = get('compare');
    const romanizations = clips.map(clip => clip.romanization || '');

    speed.value = preferences.speed || '1';
    captions.value = cantonese ? preferences.captions : (preferences.captions === 'hidden' ? 'hidden' : 'characters');
    english.checked = Boolean(preferences.english);
    player.src = audioUrl(0);
    applySpeed();

    function applySpeed() {
      preferences.speed = speed.value;
      player.defaultPlaybackRate = player.playbackRate = Number(speed.value);
    }

    function stopSpeech() {
      if (!deviceSpeech) return;
      deviceSpeech = null;
      window.speechSynthesis.cancel();
    }

    function audioError() {
      if (closed) return;
      status.textContent = 'Audio could not play. Try the play button again.';
      if (device) device.hidden = false;
    }

    function nowPlaying() {
      if (selection === 0 && !player.paused) playStory.textContent = 'Pause story';
      else playStory.textContent = storyPosition > 0 || (selection === 0 && player.currentTime > 0 && !player.ended)
        ? 'Resume full story' : 'Play full story';
      get('playing').textContent = selection ? `Sentence ${selection}` : 'Full story';
      rows.forEach((row, i) => {
        const current = selection === i + 1;
        const playing = current && !player.paused;
        const button = row.querySelector('button');
        button.textContent = playing ? '❚❚' : '▶';
        button.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} sentence ${i + 1}`);
        row.classList.toggle('is-current', current);
        if (current) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
      });
    }

    function playClip(next) {
      stopSpeech();
      status.textContent = '';
      if (next !== selection) {
        if (selection === 0) storyPosition = player.ended ? 0 : player.currentTime;
        player.pause();
        selection = next;
        player.src = audioUrl(selection);
        applySpeed();
        loadDraft();
      } else if (next !== 0) {
        player.currentTime = 0;
      }
      nowPlaying();
      player.play().catch(error => { if (error.name !== 'AbortError') audioError(); });
    }

    function appendText(parent, text, css = '') {
      const p = document.createElement('p');
      p.className = css;
      p.textContent = text;
      parent.append(p);
    }

    function showsRomanization() {
      return captions.value === 'both' || captions.value === 'roman';
    }

    function paintTranscript() {
      rows.forEach((row, index) => {
        const body = row.querySelector('.tsp-sentence-content');
        const clip = clips[index];
        body.replaceChildren();
        if (captions.value === 'hidden') appendText(body, `Sentence ${index + 1}`, 'tsp-muted');
        if (captions.value === 'characters' || captions.value === 'both') appendText(body, clip.text, 'tsp-line-text');
        if (showsRomanization()) {
          const caption = romanizations[index] || (romanizationRequest ? 'Loading Jyutping…' : 'Jyutping unavailable');
          appendText(body, caption, 'tsp-romanization');
        }
        if (english.checked) appendText(body, clip.translation, 'tsp-line-english');
      });
    }

    async function updateTranscript() {
      preferences.captions = captions.value;
      preferences.english = english.checked;
      const missing = clips.filter((clip, i) => !romanizations[i]).map(clip => clip.text);
      if (!showsRomanization() || !missing.length || romanizationRequest) {
        paintTranscript();
        return;
      }
      romanizationRequest = new AbortController();
      paintTranscript();
      try {
        const response = await fetch('/api/ruby/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lang, texts: missing }),
          signal: romanizationRequest.signal,
        });
        if (!response.ok) throw new Error();
        const { results } = await response.json();
        clips.forEach((clip, i) => {
          if (romanizations[i] || !results[clip.text]) return;
          romanizations[i] = results[clip.text]
            .map(token => (token.roman || token.text).replace(/([1-6])(?=[a-zA-Z])/g, '$1 '))
            .join(' ').replace(/\s+([，。？！、；：,.!?])/g, '$1').replace(/\s+/g, ' ').trim();
        });
      } catch {
        // Changing the transcript setting can retry a failed request.
      } finally {
        romanizationRequest = null;
        if (!closed) paintTranscript();
      }
    }

    function draftKey() {
      return selection + ':' + task.value;
    }

    function loadDraft() {
      draft.value = drafts.get(draftKey()) || '';
      get('draft-label').textContent = task.value === 'translate' ? 'Type an English translation' : 'Type what you hear';
      get('draft-scope').textContent = selection ? `Sentence ${selection}` : 'Full story';
      reference.hidden = true;
      compare.textContent = 'Show reference';
    }

    compare.onclick = () => {
      reference.hidden = !reference.hidden;
      compare.textContent = reference.hidden ? 'Show reference' : 'Hide reference';
      if (reference.hidden) return;
      reference.replaceChildren();
      const referenceClips = selection ? [clips[selection - 1]] : clips;
      for (const clip of referenceClips) {
        appendText(reference, task.value === 'translate' ? clip.translation : clip.text);
      }
    };
    draft.oninput = () => drafts.set(draftKey(), draft.value);
    task.onchange = loadDraft;
    speed.onchange = applySpeed;
    captions.onchange = english.onchange = updateTranscript;
    player.addEventListener('loadedmetadata', () => {
      if (selection === 0 && storyPosition > 0 && storyPosition < player.duration) {
        player.currentTime = storyPosition;
        storyPosition = 0;
      }
    });
    for (const event of ['play', 'pause', 'ended']) player.addEventListener(event, nowPlaying);
    player.addEventListener('playing', () => {
      stopSpeech();
      status.textContent = '';
      if (device) device.hidden = true;
    });
    player.addEventListener('error', audioError);
    playStory.onclick = () => {
      if (selection === 0 && !player.paused) player.pause();
      else playClip(0);
    };
    rows.forEach((row, index) => {
      row.querySelector('button').onclick = () => {
        if (selection === index + 1 && !player.paused) player.pause();
        else playClip(index + 1);
      };
    });

    if (device) device.onclick = () => {
      stopSpeech();
      const voice = window.speechSynthesis.getVoices().find(item => /^(yue(?:[-_]|$)|zh[-_]HK$)/i.test(item.lang));
      if (!voice) {
        status.textContent = 'No Cantonese device voice is available.';
        return;
      }
      player.pause();
      const text = selection ? clips[selection - 1].text : clips.map(clip => clip.text).join('\n');
      const utterance = deviceSpeech = new SpeechSynthesisUtterance(text);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = Number(speed.value);
      status.textContent = 'Playing with your device voice.';
      utterance.onend = utterance.onerror = event => {
        if (deviceSpeech !== utterance) return;
        deviceSpeech = null;
        status.textContent = event.type === 'error' ? 'Device voice could not play.' : '';
      };
      window.speechSynthesis.speak(utterance);
    };

    loadDraft();
    updateTranscript();
    return () => {
      closed = true;
      romanizationRequest?.abort();
      stopSpeech();
      player.pause();
      player.removeAttribute('src');
      player.load();
    };
  }

  return { mount };
})();
