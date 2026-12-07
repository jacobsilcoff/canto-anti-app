window.VocabMatch = (() => {
  function shuffle(items) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function pairKey(text) {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function mount(root, items) {
    const unique = new Map();
    for (const { target_text, source_text } of items) {
      const target = pairKey(target_text || '');
      const source = pairKey(source_text || '');
      const key = JSON.stringify([target, source]);
      if (target && source && target !== source && !unique.has(key)) {
        unique.set(key, { key, target, source, left: target_text, right: source_text });
      }
    }
    const all = [...unique.values()];
    if (!all.length) {
      root.textContent = 'Add some cards with a word and its meaning to start matching.';
      return;
    }
    root.innerHTML = `
      <p class="vm-instructions">Match each word to its meaning. Use 1–4 and A–D or tap the tiles.</p>
      <div class="vm-progress"></div>
      <div class="vm-board"></div>
      <div class="vm-feedback" role="status"></div>
      <div class="vm-actions"></div>`;
    const progress = root.querySelector('.vm-progress');
    const board = root.querySelector('.vm-board');
    const feedback = root.querySelector('.vm-feedback');
    const actions = root.querySelector('.vm-actions');
    let pending, total, matched, errors, missed, startedAt, active, selected;

    function action(label, fn) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = fn;
      actions.append(button);
      return button;
    }

    function start(pairs) {
      pending = shuffle(pairs);
      total = pairs.length;
      matched = errors = 0;
      missed = new Set();
      startedAt = null;
      actions.replaceChildren();
      nextBoard();
    }

    function nextBoard() {
      const groups = [];
      const left = new Set();
      const right = new Set();
      pending = pending.filter(pair => {
        // Homographs and identical glosses can appear later in the same run.
        if (groups.length >= 4 || left.has(pair.target) || right.has(pair.source)) return true;
        groups.push(pair);
        left.add(pair.target);
        right.add(pair.source);
        return false;
      });
      active = new Map();
      selected = null;
      updateProgress();
      board.replaceChildren();
      if (!groups.length) {
        const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
        feedback.textContent = `${total} matched in ${seconds}s · ${errors} ${errors === 1 ? 'miss' : 'misses'}`;
        if (missed.size) action('Retry missed words', () => start([...missed]));
        action('Match all again', () => start(all));
        actions.querySelector('button')?.focus();
        return;
      }
      for (const [side, pairs, keys] of [['left', groups, '1234'], ['right', shuffle(groups), 'abcd']]) {
        const column = document.createElement('div');
        column.className = 'vm-column';
        pairs.forEach((pair, index) => {
          const key = keys[index];
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'vm-tile';
          button.setAttribute('aria-keyshortcuts', key.toUpperCase());
          button.setAttribute('aria-pressed', 'false');
          const shortcut = document.createElement('kbd');
          shortcut.setAttribute('aria-hidden', 'true');
          shortcut.textContent = key.toUpperCase();
          button.append(shortcut, document.createTextNode(pair[side]));
          const tile = { pair, side, button };
          button.onclick = () => choose(tile);
          active.set(key, tile);
          column.append(button);
        });
        board.append(column);
      }
      board.querySelector('button')?.focus();
    }

    function updateProgress() {
      progress.textContent = `${matched} / ${total} matched · ${errors} ${errors === 1 ? 'miss' : 'misses'}`;
    }

    function select(tile) {
      selected?.button.setAttribute('aria-pressed', 'false');
      selected = tile;
      tile?.button.setAttribute('aria-pressed', 'true');
    }

    function choose(tile) {
      if (tile.button.disabled) return;
      startedAt ??= performance.now();
      if (!selected || selected.side === tile.side) {
        select(selected === tile ? null : tile);
        return;
      }
      const first = selected;
      select(null);
      if (first.pair === tile.pair) {
        matched++;
        first.button.disabled = tile.button.disabled = true;
        feedback.textContent = 'Match.';
        if (board.querySelector('button:enabled')) board.querySelector('button:enabled').focus();
        else nextBoard();
      } else {
        errors++;
        missed.add(first.pair);
        missed.add(tile.pair);
        feedback.textContent = 'Try another pair.';
      }
      updateProgress();
    }

    root.onkeydown = event => {
      const tile = active.get(event.key.toLowerCase());
      if (!tile || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      choose(tile);
    };
    start(all);
  }

  return { mount };
})();
