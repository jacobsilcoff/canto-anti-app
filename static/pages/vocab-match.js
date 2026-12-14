window.VocabMatch = (() => {
  const SPRINT_SIZE = 12;

  function shuffle(items) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function normalized(text) {
    return (text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function mount(root, items, { award } = {}) {
    const unique = new Map();
    for (const item of items) {
      const target = normalized(item.target_text);
      const source = normalized(item.source_text);
      const key = JSON.stringify([target, source]);
      if (target && source && target !== source && !unique.has(key)) {
        unique.set(key, { target, source, item });
      }
    }
    const pool = [...unique.values()];
    const playable = pool.filter(pair => pool.some(other => other.target !== pair.target && other.source !== pair.source));
    if (!playable.length) {
      root.textContent = 'Quick Match needs at least two different words and meanings.';
      return;
    }
    root.innerHTML = `
      <div class="vm-stats">
        <div><span>Score</span><strong class="vm-score">0</strong></div>
        <div><span>Combo</span><strong class="vm-combo">0</strong></div>
        <div><span>Time</span><strong class="vm-timer">0.0s</strong></div>
      </div>
      <div class="vm-progress"></div>
      <progress class="vm-progress-bar" aria-label="Sprint progress"></progress>
      <div class="vm-board"></div>
      <p class="vm-feedback" role="status"></p>
      <div class="vm-actions"></div>
      ${award ? '<p class="vm-instructions">Earn 1 XP per first-try card each study day.</p>' : ''}`;
    const get = name => root.querySelector('.vm-' + name);
    const progress = get('progress');
    const progressBar = get('progress-bar');
    const board = get('board');
    const feedback = get('feedback');
    const actions = get('actions');
    const timer = get('timer');

    let pending = shuffle(playable);
    let sprint, missed, firstAnswers, index, combo, bestCombo, score, startedAt, ticker, advance;
    let roundId, locked, buttons;
    const personalBests = new Map();

    function action(label, fn) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = fn;
      actions.append(button);
      return button;
    }

    function paintProgress() {
      get('score').textContent = score.toLocaleString();
      get('combo').textContent = combo ? `×${combo}` : '0';
      get('combo').classList.toggle('vm-combo-active', combo > 1);
      progress.textContent = `${index} / ${sprint.length} matched`;
      progressBar.max = sprint.length;
      progressBar.value = index;
    }

    function start(words) {
      sprint = words;
      index = score = combo = bestCombo = 0;
      missed = new Set();
      firstAnswers = [];
      roundId = award ? crypto.randomUUID() : null;
      startedAt = performance.now();
      timer.textContent = '0.0s';
      ticker = setInterval(() => { timer.textContent = elapsed().toFixed(1) + 's'; }, 150);
      actions.replaceChildren();
      showQuestion();
    }

    function elapsed() {
      return (performance.now() - startedAt) / 1000;
    }

    function showQuestion() {
      paintProgress();
      const pair = sprint[index];
      if (!pair) {
        finish();
        return;
      }
      locked = false;
      feedback.textContent = '';
      board.innerHTML = `
        <div class="vm-prompt"><span>Match the meaning</span><strong></strong></div>
        <div class="vm-options"></div>`;
      board.querySelector('.vm-prompt strong').textContent = pair.item.target_text;
      const meanings = new Set([pair.source]);
      const choices = [pair];
      for (const other of shuffle(pool)) {
        if (other.target !== pair.target && !meanings.has(other.source)) {
          choices.push(other);
          meanings.add(other.source);
          if (choices.length === 4) break;
        }
      }
      buttons = shuffle(choices).map((choice, optionIndex) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'vm-tile';
        button.setAttribute('aria-keyshortcuts', String(optionIndex + 1));
        const key = document.createElement('kbd');
        key.setAttribute('aria-hidden', 'true');
        key.textContent = String(optionIndex + 1);
        button.append(key, document.createTextNode(choice.item.source_text));
        button.onclick = () => choose(button, pair, choice);
        return button;
      });
      board.querySelector('.vm-options').append(...buttons);
      buttons[0].focus({ preventScroll: true });
    }

    function choose(button, pair, choice) {
      if (locked || button.disabled) return;
      const firstTry = !missed.has(pair);
      if (firstTry && award) firstAnswers.push({ prompt_id: pair.item.card_id, answer_id: choice.item.card_id });
      if (choice !== pair) {
        combo = 0;
        missed.add(pair);
        button.disabled = true;
        button.classList.add('vm-wrong');
        feedback.textContent = 'Try another meaning.';
        paintProgress();
        buttons.find(option => !option.disabled)?.focus({ preventScroll: true });
        return;
      }
      locked = true;
      buttons.forEach(option => { option.disabled = true; });
      button.classList.add('vm-correct');
      if (firstTry) combo++;
      bestCombo = Math.max(bestCombo, combo);
      const gain = firstTry ? 100 + Math.min(combo - 1, 5) * 20 : 40;
      score += gain;
      index++;
      feedback.textContent = combo > 1 ? `+${gain} · ×${combo} combo` : `+${gain}`;
      paintProgress();
      advance = setTimeout(showQuestion, 220);
    }

    function finish() {
      clearInterval(ticker);
      const seconds = elapsed();
      timer.textContent = seconds.toFixed(1) + 's';
      const firstTry = sprint.length - missed.size;
      const previous = personalBests.get(sprint.length);
      const isBest = !previous || score > previous.score || (score === previous.score && seconds < previous.seconds);
      if (isBest) personalBests.set(sprint.length, { score, seconds });
      board.innerHTML = `
        <div class="vm-finish">
          <h3>Sprint complete</h3>
          <div><strong>${firstTry}/${sprint.length}</strong> first try · <strong>×${bestCombo}</strong> best combo</div>
          ${previous && isBest ? '<div class="vm-new-best">Best sprint this session</div>' : ''}
        </div>`;
      feedback.textContent = '';
      const upcoming = Math.min(SPRINT_SIZE, pending.length);
      if (upcoming) action(`Next ${upcoming} ${upcoming === 1 ? 'word' : 'words'}`, nextSprint);
      if (missed.size) action('Retry missed words', () => start(shuffle([...missed])));
      if (!pending.length) action('New run', () => {
        pending = shuffle(playable);
        nextSprint();
      });
      actions.querySelector('button')?.focus({ preventScroll: true });
      if (award) {
        const result = document.createElement('p');
        result.className = 'vm-xp';
        result.setAttribute('role', 'status');
        board.append(result);
        const completed = { round_id: roundId, first_answers: firstAnswers };
        async function saveReward() {
          result.textContent = 'Saving XP…';
          try {
            const xp = await award(completed);
            result.textContent = xp ? `+${xp} comprehension XP` : '0 new XP';
          } catch {
            result.textContent = 'XP could not be saved. ';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'vm-retry-xp';
            retry.textContent = 'Retry';
            retry.onclick = saveReward;
            result.append(retry);
          }
        }
        saveReward();
      }
    }

    function nextSprint() {
      start(pending.splice(0, SPRINT_SIZE));
    }

    function onKey(event) {
      if (!/^[1-4]$/.test(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      const option = buttons?.[Number(event.key) - 1];
      if (!option || option.disabled || locked) return;
      event.preventDefault();
      option.click();
    }

    root.addEventListener('keydown', onKey);
    nextSprint();
    return () => {
      clearInterval(ticker);
      clearTimeout(advance);
      root.removeEventListener('keydown', onKey);
    };
  }

  return { mount };
})();
