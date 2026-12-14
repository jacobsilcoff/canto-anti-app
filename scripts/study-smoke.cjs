// Isolated browser check for real templates + assets. All HTTP requests are
// intercepted. Needs Node, Playwright, Chrome and the project's Python venv.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'study-ui-'));
console.log('Screenshots in', output);
const html = JSON.parse(execFileSync(process.env.PYTHON || 'venv/bin/python', ['-c', `
import json, main
pages = {"/": "today.html", "/cards": "cards.html", "/reader": "reader.html"}
print(json.dumps({url: main._html(file, url).body.decode() for url, file in pages.items()}))
`], { cwd: root, env: { ...process.env, DB_PATH: path.join(output, 'test.db') } }));

// A short silent WAV drives real media loading, playback and ended events.
const wav = execFileSync(process.env.PYTHON || 'venv/bin/python', ['-c', `
import wave, sys
with wave.open(sys.stdout.buffer, "wb") as clip:
    clip.setparams((1, 2, 8000, 0, 'NONE', ''))
    clip.writeframes(bytes(1600))
`], { cwd: root });

const cards = [['早晨', 'Good morning', 'zou2 san4'], ['多謝', 'Thank you', 'do1 ze6'],
  ['聽日', 'Tomorrow', 'ting1 jat6']].map(([target_text, source_text, romanization], i) => ({
    card_id: i + 1, face: 'target', target_lang: 'yue', target_text, source_text, romanization,
    repetitions: 2, priority: 3, labels: [], first_seen_date: '2026-06-01', interval_days: 30,
  }));
const bootstrap = {
  me: { username: 'Jacob' },
  languages: [{ code: 'yue', name: 'Cantonese', romanization: 'jyutping', logographic: true },
    { code: 'fr', name: 'French' }],
  settings: { tour_seen: '999', default_target_lang: 'yue', timezone: 'UTC' },
  due: { count: cards.length }, notifications: {}, billing: {},
  streak: { points: 780, streak: 21, daily_goal: 50, points_today: 32 },
};
const fixtures = {
  '/api/bootstrap': bootstrap,
  '/api/study/next-lesson': { id: 12, title: 'Ordering dim sum', unit: 'At the restaurant' },
  '/api/quests': { quests: [
    { name: 'Review 10 cards', progress: 6, target: 10 },
    { name: 'Finish a lesson', progress: 0, target: 1 },
    { name: 'Send a message', done: true },
  ] },
  '/api/reader/texts': { texts: [{ id: 4, target_lang: 'yue', title: 'Morning' }] },
  '/api/reader/texts/4': {
    id: 4, target_lang: 'yue', title: 'Morning', preload_complete: true,
    sentences: cards.map((_, sentence_idx) => ({ sentence_idx, has_audio: true })),
    sentence_groups: cards.map(c => [{ text: c.target_text, is_word: false }]),
  },
  '/api/labels': { labels: [] }, '/api/decks/mine': { decks: [] },
  '/api/cards/page': { cards: cards.map(c => ({ ...c, id: c.card_id })) },
  '/api/cards/due': { cards, review_count: cards.length }, '/api/cards/all-faces': { cards },
};

async function check(browser, width, colorScheme) {
  const page = await browser.newPage({ viewport: { width, height: width >= 1200 ? 930 : 800 },
    serviceWorkers: 'block', timezoneId: 'UTC', colorScheme });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(4500);
  let reviews = 0;
  let caughtUp = false;
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'https://study.test') return route.abort();
    if (html[pathname]) return route.fulfill({ contentType: 'text/html', body: html[pathname] });
    if (pathname.startsWith('/static/')) return route.fulfill({ path: path.join(root, pathname) });
    if (/^\/api\/cards\/\d+\/review$/.test(pathname)) {
      reviews++;
      return route.fulfill({ json: { xp: 5, learning_step: null } });
    }
    if (pathname.endsWith('/priority')) return route.fulfill({ json: { success: true } });
    if (pathname === '/api/reader/translate-sentence') {
      return new Promise(resolve => setTimeout(resolve, 1000))
        .then(() => route.fulfill({ json: { english: 'Morning' } }));
    }
    if (pathname.endsWith('/audio') || pathname === '/api/tts' || pathname.startsWith('/api/audio/')) {
      return route.fulfill({ contentType: 'audio/wav', body: wav });
    }
    if (pathname === '/api/bootstrap' && caughtUp) {
      return route.fulfill({ json: { ...bootstrap, due: { count: 0 } } });
    }
    if (pathname in fixtures) return route.fulfill({ json: fixtures[pathname] });
    return route.fulfill({ status: 404 });
  });
  await page.addInitScript(() => {
    window.audioLog = [];
    const NativeAudio = window.Audio;
    window.Audio = function (url) {
      const clip = new NativeAudio(url);
      audioLog.push(['prepare', url]);
      clip.addEventListener('playing', () => {
        audioLog.push(['play', url]);
        if (window.failNext) {
          window.failNext = false;
          setTimeout(() => clip.dispatchEvent(new Event('error')), 0);
        }
      });
      clip.addEventListener('ended', () => audioLog.push(['end', url]));
      return clip;
    };
  });
  async function capture(name) {
    await page.screenshot({ path: path.join(output, name + '-' + width + '.png'), fullPage: false });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.goto('https://study.test/');
  await page.waitForSelector('.study-cta');
  await capture('home');
  assert.equal(await page.locator('.next-row').getAttribute('href'), '/learn?lesson=12');
  if (width < 1200) {
    await page.click('.shell-more-tab');
    await page.waitForSelector('.shell-more-item[href="/translate"]');
    await page.keyboard.press('Escape');
  }
  if (width === 390) {
    await page.click('#listen-open');
    await page.click('#listen-toggle');
    await page.waitForSelector('text=What does it mean?');
    await capture('listen');
    await page.waitForFunction(() => audioLog.filter(([e]) => e === 'end').length === 3);
    assert.deepEqual(await page.evaluate(() => audioLog.filter(([e]) => e === 'play').map(([, url]) => url)),
      ['/api/audio/1', '/api/tts?text=Good%20morning&lang=en', '/api/audio/1']);
    await page.click('#listen-toggle');
    await page.evaluate(() => { window.failNext = true; });
    await page.click('#listen-next');
    await page.waitForSelector('text=Playback stopped.');
    await page.click('.listen-close');
    assert.equal(reviews, 0);
  }
  await page.click('.study-hero');
  await page.waitForSelector('.reveal-btn');
  await capture('prompt');
  await page.click('.reveal-btn');
  await page.waitForFunction(() => audioLog.some(([e]) => e === 'end'));
  await page.click('#card-answer .audio-btn');
  await page.waitForFunction(() => audioLog.filter(([e]) => e === 'play').length === 2);
  const log = await page.evaluate(() => audioLog);
  assert.equal(log.filter(([ev]) => ev === 'prepare').length, 2);
  assert.equal(log.filter(([ev]) => ev === 'play').length, 2);
  await capture('answer');
  await page.click('.review-options summary');
  await page.click('.priority-dot:nth-child(4)');
  await page.waitForSelector('.priority-dot:nth-child(4)[aria-pressed=true]');
  await page.click('.rating-btn.good');
  await page.waitForSelector('.reveal-btn');
  assert.equal(reviews, 1);
  await page.click('.add-fab');
  await page.click('#add-fab-menu a:first-child');
  await page.waitForSelector('#tr-input');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#translate-panel', { state: 'hidden' });
  await page.goto('https://study.test/cards?match=1');
  await page.waitForSelector('.vm-board');
  await page.keyboard.press('Escape');
  if (width === 390) {
    await page.goto('https://study.test/reader');
    await page.click('.saved-item-info');
    await page.click('#audio-mode-btn');
    await page.waitForFunction(() => audioLog.some(([e]) => e === 'play'));
    assert.match(await page.innerText('#panel-translation'), /Translating/);
    await page.waitForFunction(() => audioLog.some(([e]) => e === 'end'));
    await page.click('#audio-mode-btn');
    await page.click('#audio-mode-btn');
    await page.waitForFunction(() => audioLog.filter(([e]) => e === 'end').length === 3);
    assert.deepEqual(await page.evaluate(() => audioLog.filter(([e]) => e === 'play').map(([, url]) => url)),
      [0, 1, 2].map(i => '/api/reader/texts/4/sentences/' + i + '/audio'));
  }
  if (width === 320) {
    caughtUp = true;
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('https://study.test/');
    await page.waitForSelector('.study-hero[href="/learn?lesson=12"]');
    assert.equal(await page.locator('.next-row').getAttribute('href'), '/cards');
    await capture('caught-up');
  }
  await page.close();
  assert.deepEqual(errors, []);
  console.log(width, colorScheme, 'passed');
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-audio-output'] });
  try {
    for (const width of [390, 1366, 320, 768]) {
      await check(browser, width, width === 320 ? 'dark' : 'light');
    }
  } finally {
    await browser.close();
  }
})();
