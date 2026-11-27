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
  ⌥-click for lock trigs, ⇧-click to mute.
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
- **File I/O**: load/save `.syx` pattern dumps locally.
- **Undo / redo**: every edit, 100 levels per pattern (⌘Z / ⇧⌘Z or the
  toolbar buttons).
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
- `ar-bridge.js` — `window.Plock` API and the "Claude link" WebSocket bridge
- `ar-groove.js` — per-track micro-timing groove templates
- `ar-export-midi.js` — per-track MIDI file export
- `tools/plock_mcp.py` — MCP server for Claude Code (bridge to the page)
- `tests/plock-tests.js` — self-tests, run by opening `plock.html?test`

## Claude adapter

1. Install the server's dependencies (once): `pip install "mcp>=2" "websockets>=13"`
   (this repo's `.mcp.json` runs it in the `claude` conda env — adjust the
   command if your Python lives elsewhere).
2. Open Claude Code in this repo; it offers to enable the `plock` server from
   `.mcp.json`.
3. Open Plock (locally: `python3 -m http.server 8765` in this folder, then
   `http://localhost:8765/plock.html`) and click **Claude link**.
4. Ask for pattern changes in plain words, e.g. "in A01–A08 move the hi-hats
   on 5 and 13 one step later". The `plock-patterns` skill in
   `.claude/skills/` describes the tools and conventions.

The page only connects while **Claude link** is on, only to
`ws://127.0.0.1:8766`, and the server only accepts Plock's own origins. The
adapter can fetch from the Rytm and edit in the browser; it cannot send or
write to the Rytm.

## Tests

Open `plock.html?test`: the self-tests (ops, undo, bank editing against a fake
Rytm) run in the page and report in the status bar and console.

## Credits

Pattern, kit, sound, and SysEx byte layouts are derived from the
[**libanalogrytm**](https://github.com/bsp2/libanalogrytm) reverse-engineering
effort by **bsp**, **void**, and **alisomay**, distributed under the MIT
license. This editor wouldn't exist without their work decoding the firmware
1.70 binary format.

Built by [Plenty of Names in the Club](http://plentyofnam.es).

## License

MIT.
