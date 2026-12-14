"""Run focused local checks in an isolated database, or the full suite with --all."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
STUDY_TESTS = (
    "audio_session", "tts_playback", "speaking_drills", "card_romanization_toggle",
    "streak", "review_undo", "page_assets", "textbook_study", "auth_flows",
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="run every pytest file")
    parser.add_argument("--ui", action="store_true", help="also run isolated Chrome playback checks")
    args = parser.parse_args()
    os.chdir(ROOT)
    with tempfile.TemporaryDirectory(prefix="study-check-") as tmp:
        env = dict(os.environ, DB_PATH=str(Path(tmp) / "test.db"), PYTHON=sys.executable)
        for script in sorted(Path("static").rglob("*.js")):
            subprocess.run(["node", "--check", script], check=True)
        targets = ["tests"] if args.all else [f"tests/test_{name}.py" for name in STUDY_TESTS]
        subprocess.run([sys.executable, "-m", "pytest", "-q", *targets], env=env, check=True)
        if args.ui:
            # Use the existing Codex runtime if Playwright isn't installed locally.
            runtime = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"
            if (runtime / "playwright").is_dir():
                env.setdefault("NODE_PATH", str(runtime))
            subprocess.run(["node", "scripts/study-smoke.cjs"], env=env, check=True)


if __name__ == "__main__":
    main()
