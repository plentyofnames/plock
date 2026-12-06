---
name: plock-patterns
description: Read or change Analog Rytm patterns open in Plock through the plock MCP tools — e.g. "move the hi-hats on 5 and 13 one step later in A01–A08", "add a filter lock on the snare in all variants", "what's different between A03 and A04". Use whenever the user wants pattern content edited or analysed (not Plock's source code).
---

# Editing patterns in Plock

Plock (this repo) is a browser editor for the Elektron Analog Rytm. The `plock`
MCP server (`tools/plock_mcp.py`, registered in `.mcp.json`) forwards tool calls
to the Plock page over a local WebSocket. Edits happen **in the browser**: each
is an undo step the user sees, and edited slots are marked in the bank browser.
**The tools never write to the Rytm** — the user does that with Plock's Write
buttons. Never say the Rytm was changed.

## Workflow

1. `plock_status` — what's open and loaded, whether the Rytm is connected.
   If it says Plock isn't connected: ask the user to open Plock (local:
   `http://localhost:8765/plock.html` via the `pattern-viewer` launch config, or the
   password-protected `studio.html` on the site — the public `plock.html` has no
   adapter) and click **Claude** in the toolbar; it shows ● when connected.
2. Load what you need: `plock_fetch(["A01", …])` reads stored slots from the
   Rytm (read-only, keeps slots with unsaved edits). `plock_open(slot)` shows one
   in the editor.
3. `plock_describe(slot)` before editing — check that the trigs you're about to
   touch are where you think they are, in every slot (variants differ).
4. `plock_apply(ops, slots, dry_run=true)` first when touching several slots;
   read the per-slot results (skipped/failed ops and why), then apply for real.
   `plock_help` lists the full op vocabulary.
5. Report per slot what changed, call `plock_select` with the edited slots, and
   tell the user the next step: **Write → test bank** (A01→H01 …, originals
   untouched; each write is backed up first and read back), try them on the
   Rytm, then **Copy test → originals** — or **Write in place**.

## Conventions

- Slots `A01`–`H16`, `WB` = workbuffer. Tracks `BD SD RS CP BT LT MT HT CH OH CY CB FX`
  or 1–13. **Steps are 1-based (1–64).**
- Each slot is a transaction: one failing op leaves that slot unchanged unless
  `atomic: false`. An apply is one joint undo step: `plock_undo` reverts it on every
  slot it changed, open or not — check `slots` in the result, because if the
  user edited since it undoes the open pattern's last edit instead.
- `move` carries everything on the step (flags, condition, micro-timing,
  note/velocity/length, retrig, sound lock, locks). The **swing** bit stays with
  the step position (it's the pattern's swing mask). A move onto a step that
  already has a trig is skipped unless `overwrite: true`.
- Lock values are the raw 0–127 stored values. Parameter names are `SEC.LBL`:
  `SRC.P1`–`P8` (machine param names also work; `describe` lists them per
  track), `SMPL.*`, `FLTR.FRQ/RES/…`, `AMP.VOL/PAN/…`, `LFO.*`; FX track:
  `DELAY.* REVERB.* DIST.* COMP.* FX_LFO.*`. Frequency/decimal params may also
  take `fine`.
- Locks on a step without a trig are stored but don't play — the result says so.
- `micro` is −23…+23 (1/24 step). Conditions by name: `"1:2"`, `"50%"`, `"FILL"`,
  `"!PRE"`, `null` to clear. Note/velocity/length `null` = track default.
  Note length and retrig length are the Rytm's length codes (127 = ∞).

## Examples

Shift two hi-hats one step later in eight variants:

```json
plock_apply(slots=["A01","A02","A03","A04","A05","A06","A07","A08"], dry_run=true, ops=[
  {"op":"move","track":"CH","from":5,"by":1},
  {"op":"move","track":"CH","from":13,"by":1}
])
```

Same filter lock on the snare on step 9 everywhere:

```json
plock_apply(slots=[…], ops=[{"op":"lock","track":"SD","step":9,"param":"FLTR.FRQ","value":72}])
```
