# Working on 廣東卡

Start with `git status --short --branch`. The current checkout can contain textbook work ahead of production. Pushes to non-main branches replace the shared staging build. A push to main deploys production.

## Fast checks

Run from the repository root with Python 3.12 and Node on PATH.

| Command | Coverage |
| --- | --- |
| `venv/bin/python scripts/check.py` | JavaScript syntax and focused study, account, audio and template tests |
| `venv/bin/python scripts/check.py --all` | Syntax plus the full pytest suite |
| `venv/bin/python scripts/check.py --ui` | Focused checks plus Chrome at 320, 390, 768 and 1366 pixels |
| `node scripts/study-smoke.cjs` | Browser checks alone when Playwright is on the Node module path |

The check script sets a temporary DB path before importing the app. Browser tests use Playwright and Chrome, intercept HTTP locally, play silent audio fixtures and print the screenshot directory. Use the local venv and avoid loading production data or credentials into fixtures. Real device playback still needs a separate test.

## Find the right code

| Change | Start here |
| --- | --- |
| Shared navigation and startup | `main.py` functions `_build_nav`, `_html`, `app_bootstrap` and `static/app-shell.js`. The More menu mirrors the secondary rail. |
| Home and review | `static/today.html`, `static/cards.html` and matching files under `static/pages/`. `cards.2.js` owns the add panels. `browse.js` owns library editing. |
| Audio | `audio.playback_clip` shares synthesis. `main._mp3_response` handles range requests. `CantoShell.clips` handles short prompts. Learn tracks clip readiness separately. Reader owns sentence playback. |
| Scheduling and progress | `srs.py` schedules faces. `db.py` handles transactions, learner-local days and freezes. Keep reads of another learner's streak free of writes. |
| Textbook practice | `textbook_study.py`, `static/pages/textbook-*.js` and `vocab-match.js`. Use `tests/test_textbook_study.py` for isolation and XP rules. |

Use `rg -n` on the endpoint, function or DOM ID before opening a large file. Search `CLAUDE.md` and `IDEAS.md` by topic for historical decisions. Check current behavior against routes and tests.

## Keep changes compatible

- Use `db.connect()` and scope records to the authenticated user. Migrations run once by filename. Add the next numbered migration for deployed data.
- Reuse theme tokens in `static/style.css`. Put page assets in `static/pages/` so the server fingerprints them. Check long text, dark mode, touch controls and keyboard navigation.
- Preserve pending offline ratings and the day they were answered. Listening alone has no effect on schedules, XP or streaks.
- The responsive design reference lives in `mockups/study/index.html`. The current listen-only flow is in `static/pages/listen.js`. See `docs/HANDS_FREE.md` for device checks and future voice controls.
