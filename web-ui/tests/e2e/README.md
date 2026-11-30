# End-to-end tests

Playwright (Python) tests that drive the running app.

## Prerequisites
- Dev server running on http://localhost:8080 (`bun run dev`).
- Playwright with Chromium available (`pip install playwright && playwright install chromium`).

## Run
```bash
python3 tests/e2e/timetravel.py
```

`timetravel.py` exercises the TimeTravelBar across frames:
- scrubs the slider through every frame and asserts the `frame N/M` counter,
- clicks a frame dot to jump to a specific frame,
- presses Play and asserts playback auto-advances, then pauses.

Screenshots are written next to the script under `screenshots/`.
