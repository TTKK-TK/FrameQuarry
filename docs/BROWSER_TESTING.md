# Browser acceptance checks

Run `node --test` for the unit and CLI tests. To exercise the workbench as a user would, run the optional Playwright script from the repo root. It uses a new headless Chromium profile, starts its own loopback server on a free port, and closes both afterward.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node tools/browser-smoke.mjs
```

The script opens the bundled 13-second video, compares the four detected shots against the source edit timings, and checks that each picture has decoded. It clicks through manual split and merge, renaming, undo and redo, and changes detection sensitivity.

For cut refinement, it labels a detected shot, runs the higher-resolution pass, and checks that the example boundaries are within one source frame of their known times. A separate manual split and all shot labels must survive the pass. Undo and redo must each restore the corresponding complete shot list.

It downloads all six export formats through the workbench. Checks include the CSV quoting, subtitle spans, EDL event count, OTIO frame totals at 25 fps, and a decoded contact-sheet PNG with colored image data. It restores a saved review and checks that damaged JSON or a different source name leaves the current edit intact.

The upload checks use fixture bytes as local files, including an invalid video and rapidly replaced sources. The mobile checks exercise 320-pixel portrait, short landscape, and 390-pixel portrait viewports, plus dialog and timeline keyboard controls. These are emulated browser layouts.

On localhost or HTTPS, the final check saves the workbench for offline use, disconnects the test browser, and reloads it. The demo must still decode into four shots, and a byte-range request must return the opening 16 bytes of the WebM file with HTTP 206.

## Optional settings

| Environment variable | Use |
| --- | --- |
| `BROWSER_BIN` | Full path to a Chromium-compatible executable. A locally installed Chrome for Testing headless shell is fine. By default Playwright uses its managed Chromium. |
| `PLAYWRIGHT_MODULE` | Full path to an already installed Playwright package if you keep browser tooling outside the project. |
| `FRAMEQUARRY_TEST_URL` | Test an already running workbench, including a published demo. It must serve the same demo fixture and UI revision as the checkout. |
| `FRAMEQUARRY_SCREENSHOT_DIR` | Write full-page desktop and mobile screenshots to this folder. Choose a location outside the checkout for local QA. |

For example, in PowerShell with a browser already installed:

```powershell
$env:BROWSER_BIN = 'C:\tools\chrome-headless-shell\chrome-headless-shell.exe'
$env:FRAMEQUARRY_SCREENSHOT_DIR = Join-Path $env:TEMP 'framequarry-browser-check'
node tools/browser-smoke.mjs
```

The test process exits with a nonzero status on an assertion, media failure, or browser launch error. A Chromium build with WebM video decoding enabled is required.
