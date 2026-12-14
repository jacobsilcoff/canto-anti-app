(() => {
  const byId = id => document.getElementById(id);
  const read = url => fetch(url).then(r => r.ok ? r.json() : null).catch(() => null);

  function greeting() {
    const h = new Date().getHours();
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  function renderGoal(streak) {
    const cached = CantoShell.dailyValue('streakCache');
    if (streak) CantoShell.saveDailyValue('streakCache', streak);
    const today = Math.max(streak?.points_today ?? cached?.points_today ?? 0,
                           CantoShell.dailyValue('xpLocalToday')?.xp || 0);
    const goal = streak?.daily_goal || cached?.daily_goal || 50;
    byId('goal-text').textContent = today + ' / ' + goal + ' XP';
    byId('daily-title').textContent = today >= goal ? 'Goal reached' : 'Daily goal';
    byId('goal-bar').max = goal;
    byId('goal-bar').value = today;
  }

  function renderPlan(due, next) {
    const count = due?.count;
    const review = {
      href: '/cards',
      title: count ? `${count} card${count === 1 ? '' : 's'} due` : 'Flashcards',
      hint: 'Recall the word before you reveal it.',
      action: 'Start review',
    };
    const lesson = {
      href: next?.id ? '/learn?lesson=' + Number(next.id) : '/learn',
      title: next?.title || (next?.id ? 'Next lesson' : 'Learning path'),
      hint: next?.unit || (next?.id ? 'Continue your course.' : 'Pick up where you left off or start a course.'),
      action: next?.id ? 'Start lesson' : 'Open Learn',
    };
    const [first, second] = count ? [review, lesson] : [lesson, review];
    const plan = byId('study-plan');
    plan.innerHTML = `
      <a class="study-hero">
        <span class="eyebrow">Up next</span>
        <h3></h3><p></p>
        <span class="study-cta"></span>
      </a>
      <a class="study-row next-row">
        <div><span class="eyebrow"></span><strong></strong></div>
      </a>`;
    const hero = plan.firstElementChild;
    hero.href = first.href;
    hero.querySelector('h3').textContent = first.title;
    hero.querySelector('p').textContent = first.hint;
    hero.querySelector('.study-cta').textContent = first.action + ' →';
    const row = plan.lastElementChild;
    row.href = second.href;
    row.querySelector('.eyebrow').textContent = count
      ? (next?.id ? 'Next lesson' : 'Learn') : (count === 0 ? 'No cards due' : 'Review');
    row.querySelector('strong').textContent = second.title;
  }

  function renderQuests(data) {
    const box = byId('daily-quests');
    box.replaceChildren();
    if (!data?.quests?.length) return;
    const link = document.createElement('a');
    link.href = '/learn';
    link.innerHTML = '<h3>Daily quests</h3>';
    for (const quest of data.quests) {
      const row = document.createElement('div');
      row.className = 'quest-row';
      const value = document.createElement('span');
      value.textContent = quest.done ? '✓ Done' : `${quest.progress} / ${quest.target}`;
      row.append(quest.name, value);
      link.append(row);
    }
    if (data.all_done || data.chest_claimed) {
      const chest = document.createElement('p');
      chest.textContent = data.chest_claimed ? 'Chest opened' : 'Claim your chest in Learn →';
      link.append(chest);
    }
    box.append(link);
  }

  let version = 0;
  async function init() {
    const request = ++version;
    const next = read('/api/study/next-lesson');
    read('/api/quests').then(data => { if (version === request) renderQuests(data); });
    const [me, streak, due] = await Promise.all([
      read('/api/me'), read('/api/streak'), read('/api/cards/due-count'),
    ]);
    if (version !== request) return;
    const name = (me?.display_name || me?.username || '').trim().split(/\s+/)[0];
    byId('greet-line').textContent = greeting() + (name ? ', ' + name : '');
    byId('greet-sub').textContent = new Date().toLocaleDateString(undefined, {
      weekday: 'long', month: 'long', day: 'numeric',
    });
    renderGoal(streak);
    const lesson = await next;
    if (version === request) renderPlan(due, lesson);
  }

  init();
  document.addEventListener('langchange', init);
  let lastRefresh = Date.now();
  function refreshOnReturn() {
    if (document.hidden || Date.now() - lastRefresh < 2500) return;
    lastRefresh = Date.now();
    CantoShell.invalidate('due');
    CantoShell.invalidate('streak');
    init();
  }
  window.addEventListener('pageshow', e => { if (e.persisted) refreshOnReturn(); });
  document.addEventListener('visibilitychange', refreshOnReturn);
})();
