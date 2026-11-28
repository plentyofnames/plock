# Hardware test checklist — branch `claude/ops-banks-adapter`

Everything below was tested in the browser against a simulated Rytm, never
against the real one. Take the full backup first.

**Setup:** check out `claude/ops-banks-adapter`, run `python3 -m http.server 8765`
in the repo (or the `pattern-viewer` launch config) and open
`http://localhost:8765/plock.html`. The live site still runs `main`.
`plock.html?test` should report 13/13 self-tests passed.

## 1. Undo / redo and move
- [ ] Edit a few things (trigs, locks, conditions, groove), then ⌘Z / ⇧⌘Z and
      the toolbar buttons step through them correctly.
- [ ] Step inspector ◀ ▶ moves a trig with its locks, condition and µT. On the
      Rytm, the moved trig sounds the same and swings according to its *new*
      position. (Swing is treated as a per-step mask — the one assumption to confirm.)

## 2. Fetching from the banks
- [ ] **Fetch bank** on bank A: all 16 pads fill in with thumbnails matching
      the patterns on the Rytm. Note how long it takes.
- [ ] Click a pad: it opens with the right machine names. If the status says
      "kit N not fetched", the stored-kit request didn't work.
- [ ] The log shows no "Rejected … dump" lines.
- [ ] Loading a `.syx` bank backup (e.g. from Elektron Transfer) fills the pads.

## 3. Linked edits (in Plock only — nothing is sent yet)
- [ ] Open A01, ⌘-click A01–A08 (or click A01, then ⇧-click A08), and tick
      **Link edits to selection**.
- [ ] Move two hi-hats with ◀ ▶: the status bar lists every slot ✓, or a reason
      (e.g. "no trig on step 5") for each slot it skipped.
- [ ] Add a lock on one trig: every slot gets it. Open a few to check.
- [ ] ⌘Z undoes it on all eight slots, and ⇧⌘Z redoes it.

## 4. Writing — test bank first
- [ ] **Write A01–A08 → H01–H08**: a backup `.syx` of H01–H08 downloads first,
      then each slot is written and read back. Expect "8/8 written and verified".
      If it reports "read-back differs", note the byte offsets from the log.
- [ ] On the Rytm, play H01–H08: the edits are there, and A01–A08 are unchanged.
- [ ] Tweak one H pattern on the Rytm and save it, then click **Copy H01–H08 →
      A01–A08**. Check that the A patterns now have the edits plus your tweak, and
      that a second backup downloaded.
- [ ] **Write in place** on a single scratch slot.
- [ ] Write to the slot the Rytm is currently playing. Does the Rytm show the
      new version, or only after switching patterns or reloading? (Unknown — note
      what happens.)
- [ ] Load one of the downloaded backups to confirm it holds the old patterns.

## 5. Claude adapter
- [ ] Install the server's dependencies with
      `conda run -n claude pip install "mcp>=2" "websockets>=13"` (already done
      on this Mac). Start Claude Code in the repo and enable the `plock` server.
- [ ] Click **Claude** in Plock (local copy or studio page); it should turn green ("Claude ●").
- [ ] Ask Claude for a batch edit such as "in A01–A08 move the CH trigs on 5 and
      13 one step later". It should dry-run, apply, list what changed per slot,
      and tell you to write.
- [ ] From the studio page on the live site (https), check whether the Claude button can connect to
      `ws://127.0.0.1`. If the browser blocks it, use the local copy.
