(function () {
  'use strict';

  const CACHE_KEY = 'canto:bootstrap';
  const CACHE_TTL = 60 * 1000;
  const nativeFetch = window.fetch.bind(window);
  const endpointMap = new Map([
    ['/api/me', ['me', value => value]],
    ['/api/settings', ['settings', value => value]],
    ['/api/languages', ['languages', value => ({ languages: value || [] })]],
    ['/api/streak', ['streak', value => value]],
    ['/api/cards/due-count', ['due', value => value]],
    ['/api/billing/status', ['billing', value => value]],
    ['/api/notifications/counts', ['notifications', value => value]],
  ]);
  const dirty = new Set();
  let snapshot = null;
  let refreshPromise = null;

  try {
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    if (cached && cached.data) snapshot = cached;
  } catch (_) {}

  function persistSnapshot() {
    try {
      // Keep the last offline fallback, but revalidate after a study mutation
      // even when the next request happens in another document.
      const updated = dirty.size ? { ...snapshot, at: 0 } : snapshot;
      sessionStorage.setItem(CACHE_KEY, JSON.stringify(updated));
    } catch {}
  }

  function store(data) {
    snapshot = { at: Date.now(), data };
    persistSnapshot();
    document.dispatchEvent(new CustomEvent('canto:bootstrap', { detail: data }));
    return data;
  }

  function refresh(force) {
    if (refreshPromise && !force) return refreshPromise;
    refreshPromise = nativeFetch('/api/bootstrap', { headers: { Accept: 'application/json' } })
      .then(response => {
        if (!response.ok) throw new Error('bootstrap failed');
        return response.json();
      })
      .then(data => {
        dirty.clear();
        return store(data);
      })
      .finally(() => { refreshPromise = null; });
    return refreshPromise;
  }

  const initialData = snapshot && snapshot.data;
  const initialFresh = snapshot && Date.now() - snapshot.at < CACHE_TTL;
  const ready = initialFresh ? Promise.resolve(initialData) : refresh().catch(error => {
    if (initialData) return initialData;
    throw error;
  });

  function responseFor(value) {
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Canto-Cache': 'bootstrap' },
    });
  }

  function updateSection(key, value) {
    if (!snapshot || !snapshot.data) return;
    snapshot.data[key] = value;
    snapshot.at = Date.now();
    persistSnapshot();
    document.dispatchEvent(new CustomEvent('canto:bootstrap', { detail: snapshot.data }));
  }

  function markDirtyForMutation(path) {
    if (path === '/api/settings' || path === '/api/tour-seen') {
      dirty.add('settings'); dirty.add('due');
    }
    if (/^\/api\/cards\/\d+\/review$/.test(path) ||
        /^\/api\/lessons\/\d+\/complete$/.test(path) ||
        path.startsWith('/api/quests/') || path === '/api/reader/comprehension/xp' ||
        path === '/api/cards/quick-match' || path === '/api/translate' ||
        path === '/api/cards' || path.startsWith('/api/tutor/')) {
      dirty.add('streak'); dirty.add('due');
    }
    if (path.includes('/messages') || path.endsWith('/read') || path.includes('/friends/')) {
      dirty.add('notifications');
    }
    if (dirty.size && snapshot) persistSnapshot();
  }

  window.fetch = function (input, init) {
    const requestUrl = typeof input === 'string' ? input : input.url;
    const url = new URL(requestUrl, location.origin);
    const method = ((init && init.method) || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    const sameOrigin = url.origin === location.origin;
    const mapped = sameOrigin && method === 'GET' && !url.search ? endpointMap.get(url.pathname) : null;
    if (mapped) {
      const [key, shape] = mapped;
      return ready.then(data => {
        // A refresh may replace the snapshot after ready settles.
        const current = snapshot && snapshot.data ? snapshot.data : data;
        if (!dirty.has(key) && current && current[key] != null) return responseFor(shape(current[key]));
        return nativeFetch(input, init).then(response => {
          if (response.ok) response.clone().json().then(value => {
            const normalized = key === 'languages' ? (value.languages || []) : value;
            dirty.delete(key);
            updateSection(key, normalized);
          }).catch(() => {});
          return response;
        });
      });
    }
    return nativeFetch(input, init).then(response => {
      if (sameOrigin && method !== 'GET' && response.ok) markDirtyForMutation(url.pathname);
      return response;
    });
  };

  // ── Audio session: mixing vs. being heard at all ──────────────────────────
  // iOS treats a page playing an <audio> element as exclusive playback, so a
  // flashcard clip PAUSES whatever the learner was listening to — and podcasts
  // don't reliably resume. The Audio Session API lets a page declare what kind
  // of audio it is, and the choice is a genuine trade-off, not a free win:
  //
  //   'playback'   — media playback. Stops other audio, and is NOT silenced by
  //                  the Ring/Silent switch. Always audible.
  //   'transient'  — short prompts that play OVER other audio, ducking it
  //                  (turn-by-turn-directions semantics)…
  //   'ambient'    — …and likewise mixes…
  //
  // …but BOTH of the mixing types are silence-able: on iOS a phone with the
  // ringer switched to silent (or a Focus on) plays neither of them, at all.
  // There is no category that mixes AND ignores the mute switch.
  //
  // This defaulted to 'transient' on the mistaken belief that only 'ambient'
  // gave up audio to the mute switch. The result was that every learner with
  // their phone on silent — a lot of iPhone owners — got a completely mute app:
  // clips fetched fine, elements reported playing, and nothing came out, on
  // every screen. That is a far worse failure than interrupting a podcast, so
  // the default is now the audible one and mixing is opt-in, with the
  // consequence spelled out on the setting.
  //
  // Only Safari implements this (default since 16.4); Android Chrome takes
  // audio focus with no web API to prevent it.
  function applyAudioSession(settings) {
    const session = navigator.audioSession;
    if (!session) return;
    try {
      session.type = (settings && settings.audio_mix === true) ? 'transient' : 'playback';
    } catch (e) { /* unsupported value — leave the UA default alone */ }
  }

  // ── Volume boost: app audio against the user's music ──────────────────────
  // 'transient' plays our clips OVER music and ducks it, but HOW MUCH it ducks
  // is the OS's call — over a loud track a TTS prompt can still be hard to make
  // out, and there is no web API to duck harder. The only lever left is making
  // our own audio louder, and an <audio> element's `volume` can't do it twice
  // over: it only ever attenuates (1.0 is the ceiling) and iOS ignores it
  // entirely. So a boost means Web Audio — element → gain → limiter → speakers.
  //
  // Everything here is opt-in and fails soft. At the default (1.0) NOTHING is
  // routed and the audio path is byte-for-byte what it was; a browser with no
  // Web Audio, or any exception at all, leaves the element playing natively.
  // Audio that works outranks audio that's louder.
  const AUDIO_GAIN_MIN = 0.5, AUDIO_GAIN_MAX = 3;
  let _actx = null, _gainNode = null, _audioGain = 1;

  function clampGain(value) {
    const g = Number(value);
    if (!isFinite(g) || !g) return 1;
    return Math.min(AUDIO_GAIN_MAX, Math.max(AUDIO_GAIN_MIN, g));
  }

  function audioGraph() {
    if (_actx) return _actx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    _actx = new Ctx();
    _gainNode = _actx.createGain();
    _gainNode.gain.value = _audioGain;
    // A limiter, not a matter of taste: at 2–3× a TTS clip clips hard and turns
    // to static, which is a worse problem than being quiet.
    const limiter = _actx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    _gainNode.connect(limiter);
    limiter.connect(_actx.destination);
    return _actx;
  }

  // Play one clip through the gain graph, BY URL.
  //
  // NOT createMediaElementSource. Capturing an <audio> element is the obvious
  // way to boost it and the wrong one: on iOS Safari the element's sound leaves
  // the default output and frequently never arrives anywhere, so the clip is
  // silent while every check we can make says the graph is healthy — the
  // context is running, the element reports it is playing, nothing throws. That
  // is exactly the "I turned the volume up and now hear nothing" report. Capture
  // is also PERMANENT: once an element has been through it there is no way back
  // to native playback.
  //
  // Decoding into an AudioBuffer instead leaves the <audio> element completely
  // untouched, so every failure here — no Web Audio, a sleeping context, a fetch
  // or decode error — just returns null and the caller plays the clip the
  // ordinary way: unboosted, but audible. Returns a Promise that resolves once
  // the clip is playing, or null when the caller should fall back; a REJECTED
  // promise means the same as null.
  const _bufCache = new Map();          // url → Promise<AudioBuffer>
  const BUF_CACHE_MAX = 60;
  let _playing = null;                  // current source, so it can be stopped

  function resumeAudio() {
    if (!_actx || _actx.state === 'running') return;
    try { _actx.resume().catch(() => {}); } catch (e) {}
  }

  function decodeAudio(ctx, arrayBuf) {
    // Safari only grew the promise form in 14.1; the callback form still works.
    return new Promise((resolve, reject) => {
      let p;
      try { p = ctx.decodeAudioData(arrayBuf, resolve, reject); } catch (e) { reject(e); return; }
      if (p && p.then) p.then(resolve, reject);
    });
  }

  let boostIntent = 0;

  function bufferFor(url, ctx) {
    let buf = _bufCache.get(url);
    if (!buf) {
      buf = nativeFetch(url)
        .then(r => { if (!r.ok) throw new Error('clip fetch failed'); return r.arrayBuffer(); })
        .then(bytes => decodeAudio(ctx, bytes));
      buf.catch(() => { if (_bufCache.get(url) === buf) _bufCache.delete(url); });
      _bufCache.set(url, buf);
      if (_bufCache.size > BUF_CACHE_MAX) _bufCache.delete(_bufCache.keys().next().value);
    }
    return buf;
  }

  function playBoosted(url, onended) {
    if (!url || _audioGain === 1) return null;      // default: nothing to do
    const ctx = audioGraph();
    // A suspended context plays nothing. Ask for a resume and let THIS clip go
    // out natively — the next one gets the boost.
    if (!ctx || ctx.state !== 'running') { resumeAudio(); return null; }
    stopBoosted();
    const intent = boostIntent;
    return bufferFor(url, ctx).then(buffer => {
      if (intent !== boostIntent) return false;
      if (ctx.state !== 'running') throw new Error('Audio interrupted');
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(_gainNode);
      src.onended = () => {
        if (_playing === src) _playing = null;
        if (onended) { try { onended(); } catch (e) {} }
      };
      src.start();
      _playing = src;
      return true;
    }).catch(error => {
      if (intent !== boostIntent) return false;
      throw error;
    });
  }

  function stopBoosted() {
    ++boostIntent;
    if (!_playing) return;
    try { _playing.onended = null; _playing.stop(); } catch (e) {}
    _playing = null;
  }

  // Kept as a no-op so a page cached from before this change can still call it
  // without throwing. Boosting happens in playBoosted now.
  function prepareAudio() {}

  function setAudioGain(value) {
    _audioGain = clampGain(value);
    if (_gainNode) { try { _gainNode.gain.value = _audioGain; } catch (e) {} }
    if (_audioGain !== 1) keepAudioRunning();
  }

  // Build the graph and keep it running. NOT a one-shot: iOS suspends a context
  // whenever something interrupts audio (a call, another app, the screen
  // locking), and a context that goes back to sleep silences every element
  // already routed through it. So every tap re-checks, which costs nothing when
  // the context is already running.
  let _keepArmed = false;
  function keepAudioRunning() {
    if (_keepArmed) return;
    _keepArmed = true;
    const wake = () => { audioGraph(); resumeAudio(); };
    document.addEventListener('pointerdown', wake, { passive: true });
    document.addEventListener('keydown', wake);
    const ctx = audioGraph();
    if (ctx && ctx.addEventListener) {
      try { ctx.addEventListener('statechange', () => { if (ctx.state === 'suspended') resumeAudio(); }); }
      catch (e) {}
    }
    resumeAudio();
  }

  ready.then(data => {
    applyAudioSession(data && data.settings);
    setAudioGain(data && data.settings ? data.settings.audio_volume : 1);
  }).catch(() => {});

  // One short-clip player for review, translation and chat. A new intent
  // cancels both native playback and pending retries before selecting a clip.
  function createClipPlayer() {
    const clips = new Map();
    let current = null;

    function element(url) {
      const cached = clips.get(url);
      if (cached && !cached.error) return cached;
      const el = new Audio(url);
      el.onerror = () => {
        if (clips.get(url) === el) clips.delete(url);
        // play() only rejects startup failures. A later stream failure
        // won't emit "ended", so release the controls and notify the caller.
        if (current?.el === el && current.started) current.fail(el.error);
      };
      clips.set(url, el);
      if (clips.size > 8) clips.delete(clips.keys().next().value);
      return el;
    }

    function warm(url) {
      if (navigator.connection?.saveData || !navigator.onLine) return;
      if (_audioGain !== 1 && _actx?.state === 'running') {
        bufferFor(url, _actx).catch(() => {});
      } else {
        element(url).preload = 'auto';
      }
    }

    function stop() {
      const old = current;
      current = null;
      stopBoosted();
      if (!old) return;
      if (old.el) {
        old.el.onended = null;
        old.el.pause();
      }
      old.btn?.classList.remove('playing');
      old.btn?.removeAttribute('aria-busy');
    }

    function play(url, btn, onError, onEnd) {
      stop();
      const request = current = { url, btn, fail };
      function fail(error) {
        if (request !== current) return;
        stop();
        onError?.(error);
      }
      const finish = () => {
        if (request !== current) return;
        stop();
        onEnd?.();
      };
      btn?.classList.add('playing');
      btn?.setAttribute('aria-busy', 'true');
      const started = () => {
        if (request !== current) return;
        request.started = true;
        btn?.removeAttribute('aria-busy');
      };

      function native(retry) {
        if (request !== current) return;
        const el = request.el = element(url);
        el.onended = finish;
        try { el.currentTime = 0; } catch {}
        el.play().then(started).catch(err => {
          if (request !== current) return;
          if (err.name !== 'NotAllowedError') {
            clips.delete(url);
            if (!retry) return native(true);
          }
          fail(err);
        });
      }

      let boosted;
      try { boosted = playBoosted(url, finish); } catch {}
      if (boosted) boosted.then(started, () => native(false));
      else native(false);
    }

    function toggleCard(id, btn) {
      if (!id) return;
      if (current?.btn === btn) return stop();
      play('/api/audio/' + id, btn);
    }

    function speak(text, lang, onError) {
      if (!text) return;
      play('/api/tts?text=' + encodeURIComponent(text.slice(0, 200)) + '&lang=' + encodeURIComponent(lang), null, onError);
    }

    function forget(url) {
      if (current?.url === url) stop();
      clips.delete(url);
      _bufCache.delete(url);
    }

    return { play, stop, warm, forget, toggleCard, speak };
  }

  const clips = createClipPlayer();
  window.addEventListener('pagehide', clips.stop);

  // XP and goal fallback belong to the learner, language and local day.
  function localDay() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function dailyKey(key) {
    const data = snapshot?.data;
    return JSON.stringify([key, data?.me?.username, data?.settings?.default_target_lang]);
  }

  function dailyValue(key) {
    try {
      const cached = JSON.parse(localStorage.getItem(dailyKey(key)));
      return cached?.date === localDay() ? cached : null;
    } catch { return null; }
  }

  function saveDailyValue(key, value) {
    try { localStorage.setItem(dailyKey(key), JSON.stringify({ ...value, date: localDay() })); } catch {}
  }

  window.CantoShell = {
    localDay, dailyValue, saveDailyValue,
    clips,
    ready,
    applyAudioSession,
    playBoosted,           // play a clip URL through the gain graph, or null
    stopBoosted,
    prepareAudio,          // deprecated no-op — see playBoosted
    setAudioGain,          // live preview from Settings, before anything is saved
    resumeAudio,
    audioGain: () => _audioGain,
    refresh: () => refresh(true),
    get: key => snapshot && snapshot.data ? snapshot.data[key] : null,
    invalidate: key => dirty.add(key),
    // Merge a known-good change into the cached section. `invalidate` only
    // marks the in-memory `dirty` set, which is rebuilt on every navigation —
    // so it cannot carry a mutation across a page load. `patch` writes through
    // to the sessionStorage snapshot, which is what the NEXT page reads.
    patch: (key, partial) => {
      const current = snapshot && snapshot.data ? snapshot.data[key] : null;
      if (current && typeof current === 'object') {
        updateSection(key, Object.assign({}, current, partial));
      } else {
        dirty.add(key);
      }
    },
  };

  const flame = '<svg viewBox="0 0 16 20" width="12" height="15" aria-hidden="true"><path fill="currentColor" d="M8 0C5.5 3.5 3 6.5 3 10.5a5 5 0 0010 0c0-2-.9-3.8-1.8-4.8-.4 1.6-1.1 2.6-2 2.2.4-2.5.2-5.2-1.2-7.9z"/></svg>';
  const star = '<svg viewBox="0 0 20 20" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M10 1l2.2 6.8H19l-5.6 4.1 2.1 6.6L10 14.4l-5.5 4.1 2.1-6.6L1 7.8h6.8z"/></svg>';
  const shield = '<svg viewBox="0 0 18 20" width="11" height="12" aria-hidden="true"><path fill="currentColor" d="M9 0L1 3v7c0 5 3.4 8.4 8 10 4.6-1.6 8-5 8-10V3z"/></svg>';

  function compactNumber(value) {
    if (value >= 10000) return Math.round(value / 1000) + 'k';
    if (value >= 1000) return (value / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(value);
  }

  // B5 streak-freeze count: pages that only pass (streak, points) must not wipe
  // the shield, so a call without an explicit freezes value keeps the last one.
  let lastFreezes = 0;

  window.renderHeaderStats = function (streak, points, freezes) {
    if (freezes == null) freezes = lastFreezes; else lastFreezes = freezes;
    const parts = [];
    if (streak > 0) parts.push('<span class="hstat hstat-streak" title="' + streak.toLocaleString() + '-day streak">' + flame + compactNumber(streak) + '</span>');
    if (freezes > 0) parts.push('<span class="hstat hstat-freeze" title="' + freezes + ' streak freeze' + (freezes > 1 ? 's' : '') + ' — protects your streak if you miss a day">' + shield + (freezes > 1 ? freezes : '') + '</span>');
    if (points > 0) parts.push('<span class="hstat hstat-xp" title="' + points.toLocaleString() + ' XP">' + star + compactNumber(points) + '</span>');
    document.querySelectorAll('.streak-display').forEach(el => {
      el.innerHTML = parts.join('');
      el.style.display = parts.length ? '' : 'none';
    });
  };

  function renderBadges(data) {
    const due = data.due && data.due.count || 0;
    document.querySelectorAll('.due-badge').forEach(el => {
      el.textContent = due > 99 ? '99+' : String(due);
      el.classList.toggle('visible', due > 0);
    });
    const notifications = data.notifications || {};
    const total = notifications.total != null
      ? notifications.total
      : (notifications.unread_messages || 0) + (notifications.friend_requests || 0);
    document.querySelectorAll('.notif-badge').forEach(el => {
      el.textContent = total > 99 ? '99+' : String(total);
      el.classList.toggle('visible', total > 0);
    });
    if (data.me && data.me.is_admin) {
      document.querySelectorAll('.nav-admin,.more-admin').forEach(el => { el.style.display = ''; });
    }
    if (data.streak) window.renderHeaderStats(data.streak.streak || 0, data.streak.points || 0, data.streak.streak_freezes || 0);
  }

  function installLanguageControl(data) {
    if (document.getElementById('shell-lang-control')) return;
    const languages = data.languages || [];
    if (languages.length < 2) return;
    const sorted = languages.slice().sort((a, b) => a.name.localeCompare(b.name));
    const currentCode = data.settings && data.settings.default_target_lang || 'yue';
    const wrap = document.createElement('div');
    wrap.id = 'shell-lang-control';
    wrap.className = 'shell-lang-control';
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'shell-lang-pill';
    pill.setAttribute('aria-label', 'Change learning language');
    pill.setAttribute('aria-haspopup', 'listbox');
    pill.setAttribute('aria-expanded', 'false');
    const flag = document.createElement('span');
    flag.className = 'shell-lang-flag';
    const name = document.createElement('span');
    name.className = 'shell-lang-name';
    const chevron = document.createElement('span');
    chevron.className = 'shell-lang-chevron';
    chevron.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
    pill.append(flag, name, chevron);

    const menu = document.createElement('div');
    menu.className = 'shell-lang-menu';
    menu.setAttribute('role', 'listbox');
    function syncControl(code) {
      const selected = sorted.find(lang => lang.code === code) || { code, name: code, flag: '🌐' };
      flag.textContent = selected.flag || '🌐';
      name.textContent = selected.name;
      menu.querySelectorAll('[data-code]').forEach(option => {
        const active = option.dataset.code === code;
        option.classList.toggle('active', active);
        option.setAttribute('aria-selected', active ? 'true' : 'false');
        option.querySelector('.shell-lang-check').textContent = active ? '✓' : '';
      });
    }
    function closeMenu() {
      menu.classList.remove('open');
      pill.setAttribute('aria-expanded', 'false');
    }
    function positionMenu() {
      const rect = pill.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const below = rect.bottom + 6;
      const top = below + menuRect.height <= innerHeight - 8
        ? below : Math.max(8, rect.top - menuRect.height - 6);
      const left = Math.max(8, Math.min(rect.left, innerWidth - menuRect.width - 8));
      menu.style.top = top + 'px';
      menu.style.left = left + 'px';
    }
    sorted.forEach(lang => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'shell-lang-option';
      option.dataset.code = lang.code;
      option.setAttribute('role', 'option');
      const check = document.createElement('span');
      check.className = 'shell-lang-check';
      const label = document.createElement('span');
      label.textContent = (lang.flag ? lang.flag + ' ' : '') + lang.name;
      option.append(check, label);
      option.onclick = async event => {
        event.stopPropagation();
        option.disabled = true;
        await window.setAppLanguage(lang.code);
        option.disabled = false;
        closeMenu();
      };
      menu.appendChild(option);
    });
    pill.onclick = event => {
      event.stopPropagation();
      const opening = !menu.classList.contains('open');
      closeMenu();
      if (opening) {
        menu.classList.add('open');
        pill.setAttribute('aria-expanded', 'true');
        positionMenu();
      }
    };
    wrap.append(pill, menu);
    const mobile = matchMedia('(max-width: 1199px)');
    function placeControl() {
      const slot = mobile.matches
        ? document.querySelector('[data-lang-slot], [data-shell-lang-slot]')
        : document.querySelector('[data-lang-slot-rail]');
      slot?.appendChild(wrap);
    }
    placeControl();
    mobile.addEventListener('change', placeControl);
    syncControl(currentCode);
    window._syncLanguageControl = syncControl;
    document.addEventListener('click', event => {
      if (!wrap.contains(event.target)) closeMenu();
    });
    window.addEventListener('resize', closeMenu);
  }

  window.setAppLanguage = function (code) {
    const current = snapshot && snapshot.data && snapshot.data.settings && snapshot.data.settings.default_target_lang;
    if (!code || code === current) return Promise.resolve(false);
    return window.fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ default_target_lang: code }),
    }).then(response => {
      if (!response.ok) throw new Error('language update failed');
      if (snapshot && snapshot.data && snapshot.data.settings) {
        snapshot.data.settings.default_target_lang = code;
        store(snapshot.data);
      }
      dirty.add('streak');
      if (window._syncLanguageControl) window._syncLanguageControl(code);
      const lang = snapshot.data.languages.find(item => item.code === code);
      document.dispatchEvent(new CustomEvent('langchange', { detail: { code, lang } }));
      return true;
    }).catch(() => false);
  };

  function installPlanUi(data) {
    const billing = data.billing;
    if (!billing) return;
    const h1 = document.querySelector('header h1');
    if (h1 && !document.getElementById('plan-pill')) {
      const label = billing.unlimited ? '∞' : billing.plan === 'pro' ? 'Pro' : 'Free';
      const pill = document.createElement('a');
      pill.id = 'plan-pill';
      pill.href = '/settings#plan-section';
      pill.textContent = label;
      pill.title = 'Your plan: ' + label;
      h1.appendChild(pill);
    }
    if (!billing.billing_enabled || billing.unlimited || billing.plan !== 'free' ||
        location.pathname === '/settings' || localStorage.getItem('canto_hide_upgrade') ||
        document.getElementById('shell-upgrade-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'shell-upgrade-bar';
    bar.className = 'shell-upgrade-bar';
    const text = document.createElement('span');
    text.textContent = 'Free plan · ' + billing.used + '/' + billing.limit + ' AI uses this month';
    const link = document.createElement('a');
    link.href = '/settings#plan-section';
    link.textContent = 'View plan';
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', 'Dismiss plan reminder');
    close.onclick = () => { localStorage.setItem('canto_hide_upgrade', '1'); bar.remove(); };
    bar.append(text, link, close);
    document.body.insertBefore(bar, document.body.firstChild);
  }

  const moreIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';
  const closeIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const bellOnIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';
  const bellOffIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.6 2.9A7 7 0 0 1 19 9v4m-2 4H3s3-2 3-9c0-.6.1-1.2.3-1.7"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/><path d="M3 3l18 18"/></svg>';
  function installMoreMenu(data) {
    const navTrigger = document.querySelector('[data-shell-more-trigger]');
    if (document.getElementById('shell-more-overlay')) return;
    let button = navTrigger;
    if (!button) {
      button = document.createElement('button');
      button.id = 'shell-more-btn'; button.className = 'shell-more-btn in-toolbar'; button.type = 'button';
      button.setAttribute('aria-label', 'More'); button.innerHTML = moreIcon;
      const tutorTop = document.querySelector('.tutor-top');
      if (tutorTop) tutorTop.appendChild(button);
    }
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'shell-more-overlay');
    const overlay = document.createElement('div');
    overlay.id = 'shell-more-overlay'; overlay.className = 'shell-more-overlay';
    overlay.innerHTML = '<div class="shell-more-sheet" role="dialog" aria-modal="true" aria-labelledby="shell-more-title">' +
      '<div class="shell-more-head"><div><div class="shell-more-title" id="shell-more-title">More</div>' +
      '<div class="shell-more-subtitle">App and account</div></div>' +
      '<button type="button" class="shell-more-close" data-shell-more-close aria-label="Close menu">' + closeIcon + '</button></div>' +
      '<div class="shell-more-lang" data-shell-lang-slot></div>' +
      '<div class="shell-more-list" aria-label="More destinations">' +
      '</div><div class="shell-more-account">' +
      '<button type="button" class="shell-more-item danger" data-shell-logout></button></div></div>';
    // Mirror the rail's secondary destinations, including icon and order.
    const list = overlay.querySelector('.shell-more-list');
    for (const link of document.querySelectorAll('[data-secondary-nav] a')) {
      if (link.classList.contains('nav-admin') && !data.me?.is_admin) continue;
      const copy = link.cloneNode(true);
      copy.className = 'shell-more-item';
      copy.removeAttribute('style');
      list.appendChild(copy);
    }
    overlay.querySelector('[data-shell-logout]').innerHTML =
      document.querySelector('.nav-foot button').innerHTML;
    const closeButton = overlay.querySelector('[data-shell-more-close]');
    const close = (restoreFocus = true) => {
      if (!overlay.classList.contains('open')) return;
      overlay.classList.remove('open');
      button.setAttribute('aria-expanded', 'false');
      if (restoreFocus) button.focus();
    };
    button.onclick = () => {
      overlay.classList.add('open');
      button.setAttribute('aria-expanded', 'true');
      requestAnimationFrame(() => closeButton.focus());
    };
    closeButton.onclick = () => close();
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    overlay.querySelector('[data-shell-logout]').onclick = () => window.doLogout();
    document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    document.body.appendChild(overlay);
  }

  function syncNotificationButton() {
    const supported = 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
    const permission = supported ? Notification.permission : 'unsupported';
    const on = supported && permission === 'granted' && localStorage.getItem('push_subscribed') === '1';
    const blocked = permission === 'denied';
    const label = !supported ? 'Push notifications are not supported in this browser'
      : blocked ? 'Notifications are blocked in browser settings'
      : on ? 'Notifications on. Click to turn off'
      : 'Notifications off. Click to turn on';
    document.querySelectorAll('.notif-bell-btn').forEach(button => {
      button.innerHTML = '<span class="notif-bell-icon">' + (on ? bellOnIcon : bellOffIcon) + '</span>' +
        '<span class="notif-state-dot" aria-hidden="true"></span>';
      button.classList.toggle('enabled', on);
      button.classList.toggle('blocked', blocked);
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('aria-label', label);
      button.title = label;
      button.disabled = !supported;
    });
    document.querySelectorAll('.notif-status-desc').forEach(el => {
      el.textContent = !supported ? 'Not supported in this browser'
        : blocked ? 'Blocked — change this in your browser settings'
        : on ? 'On — messages and friend requests can notify you'
        : 'Off';
    });
  }

  async function verifyNotificationState() {
    if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) return;
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      if (!registration) return;
      const subscription = await registration.pushManager.getSubscription();
      localStorage.setItem('push_subscribed', subscription && Notification.permission === 'granted' ? '1' : '0');
      syncNotificationButton();
    } catch (_) {}
  }

  window.toggleNotifications = async function () {
    const toast = typeof window.showToast === 'function' ? window.showToast : function () {};
    if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
      toast('Push notifications are not supported in this browser.'); return;
    }
    if (Notification.permission === 'denied') { toast('Notifications are blocked in browser settings.'); return; }
    const buttons = Array.from(document.querySelectorAll('.notif-bell-btn'));
    try {
      // iOS requires the permission prompt to happen directly from the click,
      // before waiting for service-worker setup.
      if (Notification.permission !== 'granted') {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          toast('Notifications were not enabled.');
          syncNotificationButton();
          return;
        }
      }
      buttons.forEach(button => { button.disabled = true; });
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        const value = existing.toJSON();
        await existing.unsubscribe();
        await nativeFetch('/api/push/subscribe', {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: value.endpoint, p256dh: value.keys.p256dh, auth: value.keys.auth }),
        });
        localStorage.setItem('push_subscribed', '0');
        toast('Notifications turned off.');
        syncNotificationButton();
        return;
      }
      const keyResponse = await nativeFetch('/api/push/vapid-public-key').then(r => r.json());
      const padding = '='.repeat((4 - keyResponse.public_key.length % 4) % 4);
      const raw = atob((keyResponse.public_key + padding).replace(/-/g, '+').replace(/_/g, '/'));
      const key = Uint8Array.from(Array.from(raw).map(char => char.charCodeAt(0)));
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const value = subscription.toJSON();
      await nativeFetch('/api/push/subscribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: value.endpoint, p256dh: value.keys.p256dh, auth: value.keys.auth }),
      });
      localStorage.setItem('push_subscribed', '1');
      toast('Notifications turned on.');
      syncNotificationButton();
    } catch (error) { toast('Could not update notifications.'); }
    finally {
      buttons.forEach(button => { button.disabled = false; });
      syncNotificationButton();
    }
  };

  window._refreshNotifCounts = function () {
    return nativeFetch('/api/notifications/counts').then(r => r.json()).then(value => {
      dirty.delete('notifications'); updateSection('notifications', value);
      if (snapshot && snapshot.data) renderBadges(snapshot.data);
      return value;
    }).catch(() => null);
  };

  // The learner's day boundary — when the 🔥 streak, the daily XP ring, daily
  // quests and the new-cards cap roll over — is their local midnight, not UTC.
  // Only the browser knows the zone, so report it whenever it differs from what
  // the server has (a new device, a move, a first-ever load). Cheap: one PUT the
  // first time and then never again, and a failure just leaves the old value.
  function syncTimezone(data) {
    let zone = null;
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) {}
    if (!zone) return;
    const stored = data && data.settings && data.settings.timezone;
    if (stored === zone) return;
    nativeFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timezone: zone }),
    }).then(response => {
      if (!response.ok) return;
      if (snapshot && snapshot.data && snapshot.data.settings) {
        updateSection('settings', Object.assign({}, snapshot.data.settings, { timezone: zone }));
      }
      // "Today" just moved, so the streak/XP numbers on screen may be for the
      // wrong day — refetch them rather than waiting out the cache.
      dirty.add('streak');
    }).catch(() => {});
  }

  function initialize(data) {
    renderBadges(data);
    syncTimezone(data);
    installMoreMenu(data);
    installLanguageControl(data);
    installPlanUi(data);
    syncNotificationButton();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').then(verifyNotificationState).catch(() => {});
    }
  }

  function onReady(data) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => initialize(data), { once: true });
    else initialize(data);
  }
  ready.then(onReady).catch(() => {});
  document.addEventListener('canto:bootstrap', event => {
    if (document.readyState !== 'loading') renderBadges(event.detail);
  });
})();
