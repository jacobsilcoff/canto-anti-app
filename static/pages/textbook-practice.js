window.TextbookPractice = (() => {
  function normalize(text) {
    return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
  }

  function passage(unit) {
    const lines = unit.listening.map(clip => ({
      text: clip.text, hint: clip.translation, section: clip.section, blanks: [],
    }));
    const byText = new Map(lines.map(line => [line.text, line]));
    const blanks = [];
    for (const exercise of unit.cloze) {
      const text = exercise.before + exercise.answer + exercise.after;
      let line = byText.get(text);
      if (!line) {
        line = { text, hint: exercise.hint, blanks: [] };
        lines.push(line);
        byText.set(text, line);
      }
      const start = exercise.before.length;
      const end = start + exercise.answer.length;
      if (line.blanks.some(blank => start < blank.end && end > blank.start)) continue;
      const blank = { ...exercise, line, start, end, id: blanks.length };
      blanks.push(blank);
      line.blanks.push(blank);
    }
    lines.forEach(line => line.blanks.sort((a, b) => a.start - b.start));
    return { lines, blanks };
  }

  function grammarExercises(points) {
    const lines = [];
    const blanks = [];

    function add(text, hint, ranges) {
      const line = { text, hint, blanks: [] };
      lines.push(line);
      for (const range of ranges) {
        const blank = { ...range, line, answer: text.slice(range.start, range.end), id: blanks.length };
        line.blanks.push(blank);
        blanks.push(blank);
      }
    }

    for (const { pattern, example, practice } of points) {
      if (practice?.length) {
        for (const exercise of practice) {
          const text = exercise.before + exercise.answer + exercise.after;
          const start = exercise.before.length;
          add(text, exercise.hint, [{ start, end: start + exercise.answer.length, alternatives: exercise.alternatives }]);
        }
        continue;
      }
      const terms = [...new Set(pattern.match(/\p{Script=Han}+/gu) || [])]
        .filter(term => !['動詞', '人'].includes(term)).sort((a, b) => b.length - a.length);
      const ranges = [];
      for (const term of terms) {
        let start = example.text.indexOf(term);
        while (start !== -1) {
          const end = start + term.length;
          if (!ranges.some(range => start < range.end && end > range.start)) ranges.push({ start, end });
          start = example.text.indexOf(term, end);
        }
      }
      add(example.text, example.translation, ranges.length
        ? ranges.sort((a, b) => a.start - b.start) : [{ start: 0, end: example.text.length }]);
    }

    return { lines, blanks };
  }

  function element(tag, css, text) {
    const node = document.createElement(tag);
    node.className = css;
    node.textContent = text;
    return node;
  }

  function mount(root, { unit, grammar = false, state }) {
    const { lines, blanks } = grammar ? grammarExercises(unit.grammar) : passage(unit);
    const ids = blanks.map(blank => blank.id);
    const noun = grammar ? 'Item' : 'Blank';
    if (!state.round) {
      Object.assign(state, { round: ids, active: ids[0], solved: new Map(), drafts: new Map(), missed: new Set() });
    }
    root.innerHTML = `
      <h2>${grammar ? 'Grammar practice' : 'Fill in the blanks'}</h2>
      <div class="tsp-worksheet-head">
        <p class="tsp-muted" id="tsp-blank-progress"></p>
        ${grammar ? '' : '<label><input type="checkbox" id="tsp-cloze-english"> English hints</label>'}
      </div>
      <div class="${grammar ? 'tsp-grammar-prompt' : 'tsp-worksheet'}" id="tsp-worksheet" aria-label="${grammar ? 'Grammar example' : 'Passage'}"></div>
      <form id="tsp-cloze-form">
        <label class="tsp-answer"><span id="tsp-blank-label"></span>
          <input class="tb-input" id="tsp-answer" autocomplete="off" spellcheck="false" required>
        </label>
        <div class="tb-row-actions tsp-workbook-actions">
          <button class="tb-btn" id="tsp-check" type="submit">Check</button>
          <button class="tb-btn ghost" id="tsp-reveal" type="button">Reveal</button>
          <button class="tb-btn" id="tsp-next" type="button" hidden>Next ${grammar ? 'item' : 'blank'}</button>
        </div>
      </form>
      <p class="tsp-feedback" id="tsp-feedback" role="status"></p>
      <div class="tb-row-actions" id="tsp-round-actions" hidden>
        <button class="tb-btn" id="tsp-retry" type="button">Retry missed</button>
        <button class="tb-btn ghost" id="tsp-restart" type="button">Start again</button>
      </div>`;

    const get = id => root.querySelector('#tsp-' + id);
    const sheet = get('worksheet');
    const marks = new Map();
    const form = get('cloze-form');
    const answer = get('answer');
    const next = get('next');
    const feedback = get('feedback');
    const check = get('check');
    const reveal = get('reveal');
    const roundActions = get('round-actions');
    const retry = get('retry');

    function addLine(line) {
      const row = element('div', 'tsp-workbook-line', '');
      const zh = element('p', 'tsp-workbook-text', '');
      let offset = 0;
      for (const blank of line.blanks) {
        zh.append(document.createTextNode(line.text.slice(offset, blank.start)));
        const button = element('button', 'tsp-inline-blank', String(blank.id + 1));
        button.type = 'button';
        button.onclick = () => {
          if (state.solved.has(blank.id)) return;
          state.active = blank.id;
          renderStep(true);
        };
        zh.append(button);
        marks.set(blank.id, { button, row });
        offset = blank.end;
      }
      zh.append(document.createTextNode(line.text.slice(offset)));
      if (grammar && line.hint) row.append(element('p', 'tsp-grammar-hint', line.hint));
      row.append(zh);
      if (!grammar && line.hint) row.append(element('p', 'tsp-hint-line', line.hint));
      sheet.append(row);
    }

    if (!grammar) {
      let section;
      for (const line of lines) {
        if (line.section && line.section !== section) sheet.append(element('h3', 'tsp-passage-section', line.section));
        section = line.section;
        addLine(line);
      }
      const english = get('cloze-english');
      english.checked = Boolean(state.english);
      sheet.classList.toggle('shows-english', english.checked);
      english.onchange = () => {
        state.english = english.checked;
        sheet.classList.toggle('shows-english', english.checked);
      };
    } else {
      const notes = element('details', 'tsp-grammar-notes', '');
      notes.append(element('summary', '', 'Grammar notes and examples'));
      const list = element('dl', 'tsp-grammar', '');
      for (const point of unit.grammar) {
        const entry = element('div', '', '');
        const description = element('dd', '', point.explanation);
        const example = element('blockquote', '', '');
        example.append(element('div', 'tsp-target', point.example.text), element('div', '', point.example.translation));
        description.append(example);
        entry.append(element('dt', '', point.pattern), description);
        list.append(entry);
      }
      notes.append(list);
      root.append(notes);
    }

    function paintPassage() {
      for (const [id, { button, row }] of marks) {
        const solved = state.solved.has(id);
        const active = id === state.active;
        button.textContent = solved ? blanks[id].answer : String(id + 1);
        button.disabled = solved;
        button.classList.toggle('is-filled', solved);
        button.classList.toggle('is-missed', solved && state.missed.has(id));
        button.setAttribute('aria-label', solved ? `${noun} ${id + 1}, ${blanks[id].answer}` : `${noun} ${id + 1}`);
        if (active) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
        row.classList.toggle('is-active', row === marks.get(state.active)?.row);
      }
      if (grammar) return;
      const current = marks.get(state.active)?.row;
      if (!current) return;
      const visible = sheet.getBoundingClientRect();
      const row = current.getBoundingClientRect();
      if (row.top < visible.top || row.bottom > visible.bottom) {
        sheet.scrollTop += row.top - visible.top - (sheet.clientHeight - row.height) / 2;
      }
    }

    function renderStep(focus = false) {
      const solved = state.solved.has(state.active);
      const complete = state.active == null;
      const filled = state.round.filter(id => state.solved.has(id)).length;
      get('blank-progress').textContent = `${filled} / ${state.round.length} ${grammar ? 'completed' : 'filled'}`;
      form.hidden = complete;
      roundActions.hidden = !complete;
      if (grammar) {
        sheet.replaceChildren();
        marks.clear();
        if (!complete) addLine(blanks[state.active].line);
      }
      paintPassage();
      if (complete) {
        const misses = state.round.filter(id => state.missed.has(id)).length;
        retry.hidden = misses === 0;
        feedback.textContent = `${state.round.length - misses} / ${state.round.length} correct on the first try.`;
        if (focus) (misses ? retry : get('restart')).focus({ preventScroll: true });
        return;
      }
      feedback.textContent = solved ? state.solved.get(state.active) : '';
      get('blank-label').textContent = `${noun} ${state.active + 1} of ${blanks.length}`;
      check.hidden = reveal.hidden = solved;
      next.hidden = !solved;
      answer.readOnly = solved;
      answer.value = state.drafts.get(state.active) || '';
      if (focus) (solved ? next : answer).focus({ preventScroll: true });
    }

    function completeAnswer(revealed) {
      const blank = blanks[state.active];
      if (revealed) state.missed.add(blank.id);
      state.solved.set(blank.id, revealed ? `Answer: ${blank.answer}` : 'Correct.');
      renderStep(true);
    }

    answer.oninput = () => state.drafts.set(state.active, answer.value);
    form.onsubmit = event => {
      event.preventDefault();
      if (!next.hidden || !answer.value.trim()) return;
      const blank = blanks[state.active];
      const correct = [blank.answer, ...(blank.alternatives || [])].some(option => normalize(option) === normalize(answer.value));
      if (correct) completeAnswer(false);
      else {
        state.missed.add(blank.id);
        feedback.textContent = 'Try again or reveal the answer.';
        answer.select();
      }
    };
    reveal.onclick = () => completeAnswer(true);
    next.onclick = () => {
      const index = state.round.indexOf(state.active);
      const following = state.round.slice(index + 1).concat(state.round.slice(0, index));
      state.active = following.find(id => !state.solved.has(id));
      renderStep(true);
    };

    function startAgain(round) {
      state.round = round;
      state.active = round[0];
      for (const id of round) {
        state.solved.delete(id);
        state.drafts.delete(id);
        state.missed.delete(id);
      }
      renderStep(true);
    }

    retry.onclick = () => startAgain(state.round.filter(id => state.missed.has(id)));
    get('restart').onclick = () => startAgain(ids);
    renderStep();
  }

  return { mount };
})();
