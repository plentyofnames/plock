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

# Hardware test checklist — branch `review-fixes-2`

Fixes for the 16 findings of the whole-repo review. All of it was tested in
the browser only; `plock.html?test` should report 36/36. The points below are
the ones where Plock had to pick a behaviour the Rytm has not confirmed.

## 6. Lengths and scale mode
- [ ] On the Rytm, make a normal-mode pattern of 24 steps and **Get from AR**:
      grid, preview and step inspector all show 24 steps on every track.
- [ ] On the Rytm, take an advanced-mode pattern with different track lengths,
      switch it to normal mode, and get it. Which length does the Rytm play?
      Plock takes the master length when it is 2–64, otherwise each track's own
      step count — note it if the Rytm does something else.
- [ ] Switch that pattern back to advanced on the Rytm: are the old track
      lengths still there? Plock overwrites all 13 with the master length on
      ADV → NRM (and says so). If the Rytm keeps them, Plock should too.

## 7. Trigs, locks and swing
- [ ] Click a trig onto an empty step, including an even-numbered one, and send
      it: it sounds like a trig entered on the Rytm (SYN / SMP / ENV / LFO as the
      track defaults). Same for an ⌥-click lock trig.
- [ ] Set swing to 66 % and, in the Rytm's swing menu, mark an odd-numbered
      step (say step 3). The Rytm should delay it; Plock's preview and MIDI
      export now delay every marked step, not only the even-numbered ones.
- [ ] Put a lock on a trig in Plock, turn the trig off (the cell keeps a small
      corner), send it. The step is silent on the Rytm. Enter a trig there on
      the Rytm: does the lock come back? (The Rytm itself erases locks when a
      trig is removed; Plock keeps them until **Clear**.)
- [ ] **Clear** in the step inspector, send: the step is empty on the Rytm.

## 8. MIDI and files
- [ ] With the Rytm playing and sending clock, **Get from AR** and **Fetch
      bank**: every dump arrives, and the log shows no "Rejected … dump" lines.
- [ ] Edit a pattern without sending it, then **Get from AR**: Plock asks
      first. After **Send to AR** or a save it does not ask.
- [ ] Load a `.syx` from another device: nothing changes, and the status says
      the file holds no Analog Rytm data.

## 9. Preview and export, by ear
- [ ] Advanced mode, master length 24, one track at 1/8× speed: the preview
      restarts every track together, as the Rytm does.
- [ ] Choke pairs follow the tracks: CH cuts OH, RS / CP, MT / HT and CY / CB
      cut each other, and a ringing LT is not cut by MT.
- [ ] Change the BPM while the preview plays: it follows without a jump, and
      the playheads stay on the steps you hear.
- [ ] Export MIDI from that advanced pattern: a track cut short by the master
      length comes out one master cycle long. With **Conditional trigs**
      unticked, trigs with a probability or condition are left out.
- [ ] Set a groove on a track, reload the page, and switch to another bank slot
      and back: the groove controls still show the feel, and changing the
      amount does not add the feel a second time.

# Hardware test checklist — branch `stolperbeats-grooves`

The Stolperbeats timing shapes in the track panel's Groove list. Tested in the
browser only; `plock.html?test` should report 38/38.

## 10. Stolperbeats grooves
- [ ] **Push** is the one to confirm: sixteen straight trigs on one track,
      Groove **Push**, **S6** (swing 63 %), send. The Rytm should delay steps
      2, 3 and 4 of every beat by the same amount, step 3 included. Plock
      assumes every step with a swing trig is delayed alike, wherever it sits.
- [ ] **Shuffle (Shake)** at **S7** (swing 67 %): the Rytm's ordinary triplet
      swing, and the same timing as the BCR32's SHUFFLE at 67 %.
- [ ] A **Trip** and a **Clave** shape against the module at the same Shuffle,
      and against the BCR32 at the same shape and percentage.
      Clave repeats every half bar, counted from step 1. With the pattern's
      swing raised for another track, the Trip track must not swing on top:
      its swing trigs are off.
- [ ] Drag the amount to its end on **Trip D** (the shape with the largest
      moves): no step lands on its neighbour, and the Rytm still plays the shape.
