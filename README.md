# Plock — Analog Rytm Pattern Editor

A browser-based pattern editor for the Elektron Analog Rytm (FW 1.70+).
Runs entirely client-side: open a `.syx` dump or pull the current workbuffer
over Web MIDI, edit trigs and parameter locks in a familiar step-grid UI,
and send the result back to the machine.

Includes a built-in audio preview with TR-909-flavour drum voices for
quick rhythmic feedback while editing — useful for sketching patterns
away from the hardware.

## Features

- **Trig grid**: 12 tracks × up to 64 steps, two pages. Click to toggle,
  ⌥-click for lock trigs, ⇧-click to mute. A trig that is turned off keeps
  its locks (a small corner marks such steps, so turning it on again brings
  them back); **Clear** in the step inspector empties the step.
- **Parameter locks**: inspect and edit plocks for every per-step parameter
  (SYN/SMP/FLT/AMP/LFO, sends, trig conditions, retrig, micro-timing, swing,
  slide, sound locks).
- **Advanced scale mode**: per-track length and speed, master-length restart,
  and visible per-track playheads during playback.
- **Audio preview**: hand-rolled Web Audio voices dispatched by machine type
  (BD/SD/RS/CP/BT/LT/MT/HT/CH/OH/CY/CB plus SY/UT fallbacks), with sound-lock
  aware volume/pan and trig-condition evaluation. The editor's "Audio preview
  coverage" panel lists exactly what the preview reflects and what it ignores.
- **MIDI I/O**: connects to the first port whose name contains "rytm";
  requests the current workbuffer pattern and kit via SysEx; sends edits back.
- **File I/O**: load/save `.syx` pattern dumps locally. Plock asks before
  **Get from AR** or a loaded file replaces edits that were neither sent to
  the Rytm nor saved.
- **Undo / redo**: every edit, 100 levels per pattern (⌘Z / ⇧⌘Z or the
  toolbar buttons).
- **Groove**: a feel per track. The eleven Stolperbeats timing shapes with
  the module's Shuffle settings as one-click presets: Shuffle (the module's
  Shake) and Push as the Rytm's own swing (the track's swing trigs, the pattern's swing amount),
  Trip A–D and Clave A–E as micro-timing with a continuous amount per track.
  Amounts are swing percentages throughout, so a shape at N % is the same
  timing as a sequencer's shuffle at N %. Also pull toward the quarters or a
  3:3:2 pattern, and humanize.
- **Move trigs**: ◀ ▶ in the step inspector move a trig with everything on
  it (condition, micro-timing, note/velocity/length, retrig, sound lock,
  parameter locks). The swing mask stays with the step.
- **Bank editor**: fetch stored patterns A01–H16 from the Rytm (or load a
  `.syx` bank backup) and switch between them without losing edits.
  Select slots (⌘-click, ⇧-click for a range) and turn on **Link edits to
  selection** to make one edit on all of them at once, e.g. move two
  hi-hats or add the same lock in eight variants. Then **Write → test bank**
  (A01 → H01 …, originals untouched), try them on the Rytm, and **Copy test →
  originals** — or **Write in place**. Every write first downloads a backup
  `.syx` of the target slots and reads each slot back to check it.
- **Claude adapter**: a Claude Code session in this repo can read and edit
  patterns through the `plock` MCP server (see below). It edits in the
  browser only — writing to the Rytm stays your click.

## Usage

Open `plock.html` in a recent Chromium-based browser (Web MIDI + SysEx
required; Firefox does not support SysEx). Either click **Connect MIDI**
and **Request Pattern**, or **Load .syx** to open a dump from disk.
Click a step to toggle, ⌘-click to open the step inspector, click a track
label to edit its defaults.

## Files

- `plock.html` — main editor page
- `index.html` — redirect stub for GitHub Pages hosting
- `style.css` — all styling
- `ar-state.js` — app state container and UI helpers
- `ar-constants.js` — byte offsets, enums, machine tables
- `ar-sysex.js` — SysEx decode/encode, pattern/kit parsing
- `ar-editor.js` — grid rendering, step/track inspectors, parameter editing
- `ar-midi.js` — Web MIDI connection and transfer
- `ar-audio.js` — tick-based scheduler, voice synthesis, playhead
- `ar-history.js` — undo/redo snapshots
- `ar-ops.js` — pattern edit operations, JSON op vocabulary, diff/replay, readable JSON view
- `ar-bank.js` — bank working set, bank browser, linked edits, writing to slots
- `ar-bridge.js` — `window.Plock` API and the "Claude" WebSocket bridge (local copies and studio page only)
- `tools/build_studio.py` — builds the password-protected `studio.html`
- `ar-groove.js` — per-track micro-timing groove templates
- `ar-export-midi.js` — per-track MIDI file export
- `tools/plock_mcp.py` — MCP server for Claude Code (bridge to the page)
- `tests/plock-tests.js` — self-tests, run by opening `plock.html?test`

## Claude adapter

The **Claude** button (and `ar-bridge.js` behind it) only appears on local
copies and on the password-protected studio page — never on the public
`plock.html`. The link itself needs the page served over http (`localhost`):
a copy opened from disk (`file://`) has the origin `null`, which any website
can also send, so the server refuses it.

1. Install the server's dependencies (once): `pip install "mcp>=2" "websockets>=13"`
   (this repo's `.mcp.json` runs it in the `claude` conda env — adjust the
   command if your Python lives elsewhere).
2. Open Plock with the button: locally (`python3 -m http.server 8765` in this
   folder, then `http://localhost:8765/plock.html`) or the studio page.
   Click **Claude**; it turns green (●) once a Claude session's server is
   running.
3. Ask for pattern changes in plain words, e.g. "in A01–A08 move the hi-hats
   on 5 and 13 one step later". The `plock-patterns` skill in
   `.claude/skills/` describes the tools and conventions.

**Which Claude sessions get the tools**

- *Claude Code in this repo* — automatic: `.mcp.json` registers the `plock`
  server (approve it once), and the skill comes with the repo.
- *Claude Code anywhere else* — register it for your user once:
  `claude mcp add --scope user plock -- /opt/homebrew/bin/conda run --no-capture-output -n claude python "/path/to/plock/tools/plock_mcp.py"`
  (optionally copy `.claude/skills/plock-patterns` to `~/.claude/skills/`).
- *Claude desktop app (chat)* — add the same command under `mcpServers` in
  `~/Library/Application Support/Claude/claude_desktop_config.json` and
  restart the app.
- *claude.ai in the browser* can't reach a server on your computer.

Only one server can listen on port 8766 at a time: if two sessions start it,
the second one's tools report the port as taken — close the other session or
set `PLOCK_BRIDGE_PORT` (and `localStorage['plock.bridge.port']` in the page).

The page only connects while **Claude** is on, only to `ws://127.0.0.1:8766`,
and the server only accepts Plock's own origins. The adapter can fetch from the
Rytm and edit in the browser; it cannot send or write to the Rytm.

### Studio page (password)

`studio.html` is `plock.html` with the adapter switched on, stored encrypted
(AES-GCM, key from the password via PBKDF2). Build it and commit the result:

    conda run --no-capture-output -n claude python tools/build_studio.py

The password is kept in `.studio-password` in the repo root (git-ignored): the
first build generates a random one, later builds reuse it (`--new-password`
for a fresh one, `--set-password` to type your own). Rebuild whenever
`plock.html` changes (JS-only changes need no rebuild). A rebuild with the
same password keeps remembered browsers unlocked; a new password asks them
for it once more.
"Remember on this device" keeps the key in the browser; `studio.html?logout`
forgets it. The password hides the page, not the code: the JavaScript is
public like the rest of this repo, and the adapter only talks to a server on
your own computer. From the https site, the browser may ask to let the page
access apps on this device — allow it, or use a local copy.

## Tests

Open `plock.html?test`: the self-tests (ops, undo, bank editing against a fake
Rytm, preview scheduling, MIDI export) run in the page and report in the
status bar and console. A test run keeps its session under a storage key of
its own, so the pattern saved in this browser is left alone.

## Credits

Pattern, kit, sound, and SysEx byte layouts are derived from the
[**libanalogrytm**](https://github.com/bsp2/libanalogrytm) reverse-engineering
effort by **bsp**, **void**, and **alisomay**, distributed under the MIT
license. This editor wouldn't exist without their work decoding the firmware
1.70 binary format.

Built by [Plenty of Names in the Club](http://plentyofnam.es).

## License

MIT.
