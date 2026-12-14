// Listen-only practice. Never submit ratings from passive playback.
(() => {
  const dialog = document.getElementById('listen');
  const status = document.getElementById('listen-status');
  const word = document.getElementById('listen-word');
  const meaning = document.getElementById('listen-meaning');
  const toggle = document.getElementById('listen-toggle');
  const next = document.getElementById('listen-next');
  const { clips } = CantoShell;
  let cards = [], index = 0, playing = false, timer, request;

  function stop() {
    clearTimeout(timer);
    clips.stop();
    playing = false;
  }

  function pause(message) {
    stop();
    status.textContent = message;
    toggle.textContent = 'Repeat word';
  }

  function advance() {
    stop();
    if (++index < cards.length) return start();
    index = 0;
    word.textContent = meaning.textContent = '';
    status.textContent = 'Session complete';
    toggle.textContent = 'Listen again';
    next.disabled = true;
  }

  function start() {
    const card = cards[index];
    if (!dialog.open || !card) return;
    playing = true;
    next.disabled = false;
    toggle.textContent = 'Pause';
    status.textContent = `Word ${index + 1} of ${cards.length}`;
    word.textContent = card.target_text;
    meaning.textContent = '';
    const target = '/api/audio/' + card.id;
    const answer = '/api/tts?text=' + encodeURIComponent(card.source_text) + '&lang=en';
    const failed = () => pause('Playback stopped. Repeat this word or skip it.');
    clips.play(target, null, failed, () => {
      status.textContent = 'What does it mean?';
      timer = setTimeout(() => {
        status.textContent = 'Listen and repeat';
        meaning.textContent = card.source_text;
        clips.play(answer, null, failed, () => {
          clips.play(target, null, failed, () => { timer = setTimeout(advance, 1500); });
        });
      }, 3000);
    });
    clips.warm(answer);
  }

  document.getElementById('listen-open').onclick = async () => {
    dialog.showModal();
    toggle.disabled = next.disabled = true;
    toggle.textContent = 'Start';
    word.textContent = meaning.textContent = '';
    status.textContent = 'Finding recent cards…';
    index = 0;
    const controller = request = new AbortController();
    try {
      await CantoShell.ready;
      const lang = CantoShell.get('settings')?.default_target_lang;
      if (!lang) throw new Error();
      const response = await fetch('/api/cards/page?status=active&limit=10&lang=' + encodeURIComponent(lang),
        { signal: controller.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (controller.signal.aborted || !dialog.open) return;
      cards = data.cards.filter(c => c.target_text && c.source_text && c.source_text.length <= 200);
      if (!cards.length) {
        status.textContent = 'Add a short flashcard to start listening.';
        return;
      }
      status.textContent = `${cards.length} recent card${cards.length === 1 ? '' : 's'}. Recall the meaning during the three-second pause, then repeat the phrase.`;
      toggle.disabled = false;
    } catch {
      if (!controller.signal.aborted) status.textContent = 'Could not load cards. Close and try again.';
    }
  };
  toggle.onclick = () => playing ? pause('Paused') : start();
  next.onclick = advance;
  dialog.addEventListener('close', () => {
    request?.abort();
    stop();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) pause('Paused while the page was hidden.');
  });
})();
