// ─── Bank working set & browser ──────────────────────────────────────────────
// Keeps several patterns open at once — the workbuffer ('wb') and any stored
// slots A01–H16 (0–127) fetched from the Rytm or loaded from a .syx — and lets
// the editor switch between them without losing edits.
//
//   The open pattern lives in AR.state.pattern as before; every other one is an
//   entry in S.bank.entries: { key, raw, meta, name, history, synced, kitNr,
//   kit/kitSyx (the workbuffer's kit, or a kit that came with a slot in a
//   .syx file), error }.  `synced` = the bytes last read from or
//   written to the Rytm, so "edited" means raw ≠ synced, whatever happened in
//   between (undoing back to the original makes a slot clean again).
//
//   Linked edits: with "Link edits" on, every edit committed on the open
//   pattern is replayed on the selected slots (AR.ops.diff/replay, or the same
//   JSON ops when the edit came from AR.applyOps — a move stays a move).  Each
//   pattern gets an undo step with the same link id, so undo/redo steps them
//   together.
//
//   Writing to the Rytm (in place or to a test bank) and copying a test bank
//   back are in the second half of this file.
//
// Depends on: ar-state.js, ar-constants.js, ar-sysex.js, ar-history.js,
//             ar-ops.js, ar-editor.js, ar-midi.js

(function () {
  'use strict';

  const S = AR.state;
  const setStatus = (m, c) => AR.setStatus(m, c);

  S.bank = {
    entries:  new Map(),   // 'wb' | 0–127 → entry (not the open one's live data)
    active:   'wb',        // key of the pattern open in the editor
    selected: new Set(),   // slot numbers selected for linked edits / writing
    anchor:   null,        // last clicked slot, for ⇧-click ranges
    linked:   false,
    bank:     0,           // bank shown in the browser (0 = A … 7 = H)
    testBank: 7,           // bank used as the test area (H)
    kits:     new Map(),   // stored kit number → { raw, syx }
    busy:     false,       // a fetch / write sequence is running
  };
  const B = S.bank;
  const isSlot = (k) => typeof k === 'number';
  const slotName = (n) => patternSlotName(n);

  // ─── Entries ─────────────────────────────────────────────────────────────
  // Live view of an entry: for the open pattern, its data is in S.pattern.
  function view(key) {
    if (key === B.active && S.pattern.raw) {
      const e = B.entries.get(key) || {};
      return Object.assign({}, e, { key, raw: S.pattern.raw, meta: S.pattern.syxMeta, name: S.pattern.name, history: S.pattern.history });
    }
    return B.entries.get(key) || null;
  }
  function has(key) { return key === B.active ? !!S.pattern.raw : B.entries.has(key); }
  function edited(key) {
    const e = view(key);
    if (!e || !e.raw) return false;
    if (!e.synced) return isSlot(key);              // from a file: never written to the Rytm
    return !AR.history.sameBytes(e.raw, e.synced);
  }

  // The kit an entry's machine names and defaults come from, as { raw, syx },
  // or null when it isn't known here: its own kit (the workbuffer's, or one
  // that came with a slot in a .syx file), else the stored kit the slot
  // points at, once that has been fetched.
  function entryKit(key, e) {
    if (!e) return null;
    if (e.kit) return { raw: e.kit, syx: e.kitSyx };
    if (!isSlot(key)) return null;
    return e.kitNr !== null && e.kitNr !== undefined && B.kits.has(e.kitNr) ? B.kits.get(e.kitNr) : null;
  }
  // Same for any loaded pattern, open or not.  For an open slot this is the
  // slot's own kit or null — never the kit the editor still shows from the
  // pattern that was open before (see activate).
  function kitFor(key) {
    if (key === 'wb' && B.active === 'wb') return S.pattern.kit ? { raw: S.pattern.kit, syx: S.pattern.kitSyx } : null;
    return entryKit(key, B.entries.get(key));
  }

  // Move the open pattern's live data into its entry.
  function stashActive() {
    const P = S.pattern;
    if (!P.raw) return;
    const key = B.active;
    const e = B.entries.get(key) || { key };
    e.raw = P.raw; e.meta = P.syxMeta; e.name = P.name; e.history = P.history; e.dirty = P.dirty;
    e.groove = S.ui.groove;
    if (key === 'wb') { e.kit = P.kit; e.kitSyx = P.kitSyx; }
    B.entries.set(key, e);
  }

  // Open an entry in the editor, as it was left — its groove settings too
  // (brought in line with the bytes, which a linked edit may have changed
  // while the entry was not open).
  function activate(key) {
    if (key === B.active && S.pattern.raw) return;
    const target = B.entries.get(key);
    if (!target) return;
    stashActive();
    const audio = AR.audio && AR.audio._state && AR.audio._state.playing;
    if (audio) AR.audio.stop();
    const P = S.pattern;
    P.raw = target.raw; P.syxMeta = target.meta; P.name = target.name; P.dirty = !!target.dirty;
    S.ui.groove = target.groove || {};
    if (AR.groove) AR.groove.reconcile();
    if (!target.history) target.history = AR.history.create(target.raw, S.ui.groove);
    P.history = target.history;
    B.active = key;
    // A slot whose kit isn't known keeps showing the previous one (noted below).
    const k = entryKit(key, target);
    if (k) AR.loadKit(k.raw, k.syx);
    AR.rerender();
    AR.history.updateButtons();
    if (AR.ui.btnSaveSyx) AR.ui.btnSaveSyx.disabled = false;
    if (typeof updateSendBtn === 'function') updateSendBtn();
    if (audio) AR.audio.start();
    render();
    const kitNote = isSlot(key) && !k && target.kitNr !== null && target.kitNr !== undefined
      ? ' (kit ' + (target.kitNr + 1) + ' not fetched — machine names may be off)' : '';
    setStatus('Opened ' + target.name + kitNote, 'ok');
  }

  function newSlotEntry(slot, raw, meta, synced) {
    const kn = raw[KIT_NUMBER_OFFSET];
    return {
      key: slot, raw, name: slotName(slot), history: null, dirty: false, error: null,
      meta: Object.assign({ devId: 0, verHi: 1, verLo: 1 }, meta, { dumpId: AR_SYSEX_DUMP_ID_PATTERN, objNr: slot }),
      synced: synced ? raw.slice() : null,
      kitNr: kn === 0xFF ? null : kn,
    };
  }

  // Put freshly read bytes into a slot.  An open, unedited slot is refreshed
  // in place; an edited one is left alone (returns false).
  function storeFetched(slot, raw, meta) {
    if (has(slot) && edited(slot)) return false;
    if (slot === B.active && S.pattern.raw) {
      S.pattern.raw.set(raw);
      const e = B.entries.get(slot) || newSlotEntry(slot, raw, meta, true);
      e.synced = raw.slice(); e.error = null;
      e.kitNr = raw[KIT_NUMBER_OFFSET] === 0xFF ? null : raw[KIT_NUMBER_OFFSET];
      e.kit = e.kitSyx = null;                      // read from the Rytm: its stored kit applies
      B.entries.set(slot, e);
      if (AR.groove) AR.groove.resetAll();          // baselines belonged to the old bytes
      AR.history.reset();
      AR.rerender();
      return true;
    }
    const old = B.entries.get(slot);
    const e = newSlotEntry(slot, raw, meta, true);
    if (old && old.history) {
      // keep undo across a refetch of an unedited slot
      e.history = old.history;
      AR.history.commitDoc(e.history, raw, {}, null);
    }
    B.entries.set(slot, e);
    return true;
  }

  // ─── Fetching ────────────────────────────────────────────────────────────
  async function fetchSlots(slots, opts) {
    opts = opts || {};
    if (!AR.midiConnected()) { setStatus('Connect to the Rytm to fetch patterns', 'err'); return false; }
    if (B.busy) { setStatus('Busy — wait for the current transfer to finish', 'err'); return false; }
    B.busy = true; render();
    const skipped = [], failed = [];
    let done = 0;
    try {
      for (const slot of slots) {
        if (has(slot) && edited(slot) && !opts.force) { skipped.push(slotName(slot)); continue; }
        B.loading = slot; render();
        setStatus('Fetching ' + slotName(slot) + ' (' + (++done) + '/' + slots.length + ')…');
        try {
          const { raw, syx } = await AR.midiRequest('pattern', slot);
          storeFetched(slot, raw, { devId: syx[5], verHi: syx[7], verLo: syx[8] });
        } catch (err) {
          failed.push(slotName(slot) + ': ' + err.message);
          const e = B.entries.get(slot);
          if (e) e.error = err.message;
        }
      }
      B.loading = null;
      await fetchKitsFor(slots);
    } finally {
      B.busy = false; B.loading = null; render();
    }
    const msg = 'Fetched ' + (done - failed.length) + ' pattern' + (done - failed.length === 1 ? '' : 's') +
      (skipped.length ? ' · kept local edits in ' + skipped.join(' ') : '') +
      (failed.length ? ' · failed: ' + failed.join('; ') : '');
    setStatus(msg, failed.length ? 'err' : 'ok');
    return !failed.length;
  }

  // Stored kits referenced by the fetched slots, for machine names / defaults.
  async function fetchKitsFor(slots) {
    const need = new Set();
    for (const slot of slots) {
      const e = view(slot);
      if (e && !e.kit && e.kitNr !== null && e.kitNr !== undefined && !B.kits.has(e.kitNr)) need.add(e.kitNr);
    }
    for (const nr of need) {
      setStatus('Fetching kit ' + (nr + 1) + '…');
      try {
        const { raw, syx } = await AR.midiRequest('kit', nr);
        B.kits.set(nr, { raw, syx });
        const a = view(B.active);
        if (isSlot(B.active) && a && !a.kit && a.kitNr === nr) { AR.loadKit(raw, syx); AR.rerender(); }
      } catch (err) {
        AR.setStatus('warn: kit ' + (nr + 1) + ' not fetched: ' + err.message);
      }
    }
  }

  async function openSlot(slot) {
    if (has(slot)) { activate(slot); return; }
    if (!AR.midiConnected()) { setStatus(slotName(slot) + ' isn\'t loaded — connect to the Rytm to fetch it, or load a .syx with it', 'err'); return; }
    if (await fetchSlots([slot])) activate(slot);
  }

  // ─── Linked edits ────────────────────────────────────────────────────────
  let linkSeq = 0;
  function followers() {
    return [...B.selected].filter(k => k !== B.active && has(k));
  }

  AR.history.linkProvider = () => (B.linked && followers().length) ? 'L' + (++linkSeq) : null;

  AR.history.onCommit = (before, after, link) => {
    const pending = AR.ops.pending;
    AR.ops.pending = null;
    // Replay only for 'Link edits' — a multi-slot apply from the Claude
    // adapter also uses link ids (for joint undo) but has already edited each slot.
    if (link && B.linked) replayOnFollowers(before, after, pending, link);
    render();
  };

  function replayOnFollowers(before, after, pending, link) {
    const edits = pending ? null : AR.ops.diff(before, after);
    if (edits && !edits.length) return;
    const parts = [];
    let anyErr = false;
    for (const k of followers()) {
      const e = B.entries.get(k);
      const prev = e.raw.slice();
      let notes = [], errors = [];
      if (pending) {
        const fk = entryKit(k, e);
        const res = AR.ops.apply(e.raw, pending, { atomic: false, kit: fk ? fk.raw : null });
        for (const r of res.results) {
          if (r.status === 'error') errors.push(r.message);
          else if (r.message) notes.push(r.message);
        }
      } else {
        const res = AR.ops.replay(e.raw, edits);
        notes = res.notes; errors = res.errors;
      }
      if (!AR.history.sameBytes(prev, e.raw)) {
        if (!e.history) e.history = AR.history.create(prev, {});
        AR.history.commitDoc(e.history, e.raw, {}, link);
        e.dirty = true;
      }
      if (errors.length) anyErr = true;
      parts.push(e.name + (errors.length ? ' ✗ ' + errors.join('; ')
        : notes.length ? ' (' + [...new Set(notes)].join('; ') + ')' : ' ✓'));
    }
    const missing = [...B.selected].filter(k => k !== B.active && !has(k));
    if (missing.length) parts.push(missing.map(slotName).join(' ') + ' not loaded — skipped');
    setStatus('Linked edit → ' + parts.join(', '), anyErr ? 'err' : 'ok');
  }

  AR.history.onLinkedStep = (link, dir) => {
    for (const [k, e] of B.entries) {
      if (k === B.active || !e.history) continue;
      if (AR.history.peekLink(e.history, dir) === link) AR.history.stepDoc(e.history, e.raw, dir);
    }
    render();
  };

  // ─── Hooks from the rest of the app ──────────────────────────────────────
  // AR.loadPattern is about to replace the open pattern with a workbuffer /
  // file / new pattern: keep an open slot's edits, then that becomes 'wb'.
  function beforeExternalLoad() {
    if (B.active !== 'wb') stashActive();
    B.entries.delete('wb');
    B.active = 'wb';
    setTimeout(render, 0);
  }

  const fileLoaded = [];
  function addFromFile(slot, raw, meta) {
    const e = newSlotEntry(slot, raw, meta, false);
    if (slot === B.active && S.pattern.raw) {
      // the open slot itself is in the file: load the file's bytes into it
      S.pattern.raw.set(raw);
      S.pattern.syxMeta = e.meta;
      if (AR.groove) AR.groove.resetAll();          // baselines belonged to the old bytes
      AR.history.reset();
      e.raw = S.pattern.raw;
      e.history = S.pattern.history;
      setTimeout(() => AR.rerender(), 0);
    }
    B.entries.set(slot, e);
    fileLoaded.push(slot);
  }
  // A kit found in a .syx file next to stored patterns belongs to those
  // slots, not to the pattern that happens to be open: a stored-kit dump goes
  // to the slots that point at its number (to all of them if none does), a
  // workbuffer-kit dump to all.  Call before afterFileLoad; returns false when
  // the file brought no stored patterns.
  function kitFromFile(raw, syx) {
    if (!fileLoaded.length) return false;
    const nr = syx[6] === AR_SYSEX_DUMP_ID_KIT ? syx[9] : null;
    let slots = nr === null ? [] : fileLoaded.filter(k => B.entries.get(k).kitNr === nr);
    if (!slots.length) slots = fileLoaded.slice();
    for (const k of slots) {
      const e = B.entries.get(k);
      e.kit = raw; e.kitSyx = syx;
      if (k === B.active && S.pattern.raw) AR.loadKit(raw, syx);
    }
    return true;
  }
  function afterFileLoad(openFirst) {
    const slots = fileLoaded.splice(0).sort((a, b) => a - b);
    if (!slots.length) return;
    B.bank = Math.floor(slots[0] / 16);
    if (openFirst) activate(slots[0]);
    render();
    setStatus('Loaded ' + slots.length + ' stored pattern' + (slots.length > 1 ? 's' : '') + ' from file (' +
      slots.map(slotName).join(' ') + ')', 'ok');
  }

  // Leaving the page with edited slots that aren't on the Rytm yet.
  window.addEventListener('beforeunload', (e) => {
    const keys = new Set([...B.entries.keys(), B.active]);
    for (const k of keys) {
      if (isSlot(k) && has(k) && edited(k)) { e.preventDefault(); e.returnValue = ''; return; }
    }
  });

  // ─── Browser UI ──────────────────────────────────────────────────────────
  const panel = document.getElementById('bank-panel');
  const ui = {};

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // Collapsed = only the "▸ Banks" toggle and a one-line summary show.
  const LS_COLLAPSED = 'plock.bank.collapsed';
  let collapsed = false;
  try { collapsed = localStorage.getItem(LS_COLLAPSED) === '1'; } catch (e) {}
  function setCollapsed(v) {
    collapsed = v;
    try { localStorage.setItem(LS_COLLAPSED, v ? '1' : '0'); } catch (e) {}
    render();
  }

  function build() {
    if (!panel) return;
    panel.textContent = '';
    const row1 = el('div', 'bank-row');
    ui.toggle = el('button', 'bank-toggle');
    ui.toggle.title = 'Show / hide the bank browser';
    ui.toggle.addEventListener('click', () => setCollapsed(!collapsed));
    row1.appendChild(ui.toggle);
    ui.summary = el('span', 'bank-summary');
    row1.appendChild(ui.summary);
    ui.tabs = [];
    const tabs = el('span', 'bank-tabs');
    for (let b = 0; b < 8; b++) {
      const t = el('button', 'bank-tab', String.fromCharCode(65 + b));
      t.addEventListener('click', () => { B.bank = b; render(); });
      tabs.appendChild(t); ui.tabs.push(t);
    }
    row1.appendChild(tabs);
    ui.fetch = el('button', 'bank-btn', 'Fetch bank');
    ui.fetch.title = 'Read all 16 patterns of this bank from the Rytm (slots with unsaved edits are kept)';
    ui.fetch.addEventListener('click', () => fetchSlots(Array.from({ length: 16 }, (_, i) => B.bank * 16 + i)));
    row1.appendChild(ui.fetch);
    row1.appendChild(el('span', 'ctrl-sep'));
    ui.wb = el('button', 'bank-pad bank-wb', 'WB');
    ui.wb.title = 'Workbuffer — the pattern from "Get from AR", a loaded file or New';
    ui.wb.addEventListener('click', () => { if (has('wb')) activate('wb'); });
    row1.appendChild(ui.wb);
    row1.appendChild(el('span', 'ctrl-sep'));
    const lk = el('label', 'bank-link');
    ui.link = el('input');
    ui.link.type = 'checkbox';
    ui.link.addEventListener('change', () => { B.linked = ui.link.checked; render(); });
    lk.appendChild(ui.link);
    lk.appendChild(document.createTextNode(' Link edits to selection'));
    lk.title = 'Every edit on the open pattern is also made on the selected slots';
    row1.appendChild(lk);
    ui.selInfo = el('span', 'bank-sel');
    row1.appendChild(ui.selInfo);
    ui.clearSel = el('button', 'bank-btn bank-small', 'Clear');
    ui.clearSel.addEventListener('click', () => { B.selected.clear(); render(); });
    row1.appendChild(ui.clearSel);
    panel.appendChild(row1);

    const pads = el('div', 'bank-pads');
    ui.pads = [];
    for (let i = 0; i < 16; i++) {
      const p = el('button', 'bank-pad');
      const lbl = el('span', 'pad-lbl');
      const cv = el('canvas', 'pad-thumb');
      cv.width = 64; cv.height = 12;
      p.appendChild(lbl); p.appendChild(cv);
      p.addEventListener('click', (ev) => onPadClick(B.bank * 16 + i, ev));
      pads.appendChild(p);
      ui.pads.push({ p, lbl, cv });
    }
    panel.appendChild(pads);
    ui.hint = el('div', 'bank-hint',
      'Click: open · ⌘/Ctrl-click: select · ⇧-click: select range · selected slots follow the open pattern when linked');
    panel.appendChild(ui.hint);
    ui.write = el('div', 'bank-row bank-write');
    panel.appendChild(ui.write);
    if (AR.bank.buildWriteRow) AR.bank.buildWriteRow(ui.write);
  }

  function onPadClick(slot, ev) {
    if (ev.metaKey || ev.ctrlKey) {
      if (B.selected.has(slot)) B.selected.delete(slot); else B.selected.add(slot);
      B.anchor = slot;
      render();
      return;
    }
    if (ev.shiftKey) {
      const a = B.anchor !== null ? B.anchor : slot;
      for (let k = Math.min(a, slot); k <= Math.max(a, slot); k++) B.selected.add(k);
      render();
      return;
    }
    B.anchor = slot;
    if (!B.busy) openSlot(slot);
  }

  function drawThumb(cv, raw) {
    const g = cv.getContext('2d');
    g.fillStyle = '#161616';
    g.fillRect(0, 0, cv.width, cv.height);
    if (!raw) return;
    for (let t = 0; t < 12; t++) {
      for (let s = 0; s < 64; s++) {
        const f = AR.ops.getFlags(raw, t, s);
        if (!(f & AR_TRIG_ENABLE)) continue;
        g.fillStyle = (f & (AR_TRIG_SYN_PL_SW | AR_TRIG_SMP_PL_SW)) ? '#e05a00' : '#2a6080';
        g.fillRect(s, t, 1, 1);
      }
    }
  }

  function padState(key) {
    if (B.loading === key) return 'loading';
    const e = view(key);
    if (!e) return 'none';
    if (e.error && !e.raw) return 'error';
    if (e.writeState === 'mismatch' && e.atWrite && e.raw && AR.history.sameBytes(e.raw, e.atWrite)) return 'mismatch';
    if (edited(key)) return 'edited';
    return e.writeState || 'clean';             // writeState: 'written' | 'mismatch' (last write to this slot)
  }

  function render() {
    if (!panel || !ui.pads) return;
    panel.classList.toggle('collapsed', collapsed);
    ui.toggle.textContent = (collapsed ? '▸' : '▾') + ' Banks';
    if (collapsed) {
      const keys = new Set([...B.entries.keys()].filter(isSlot));
      if (isSlot(B.active)) keys.add(B.active);
      const nEdited = [...keys].filter(k => has(k) && edited(k)).length;
      ui.summary.textContent = [
        (B.active === 'wb' ? 'WB' : slotName(B.active)) + ' open',
        B.selected.size ? B.selected.size + ' selected' + (B.linked ? ', linked' : '') : '',
        nEdited ? nEdited + ' edited' : '',
        B.staged.size ? B.staged.size + ' in test bank' : '',
        B.busy ? 'transferring…' : '',
      ].filter(Boolean).join(' · ');
    }
    ui.tabs.forEach((t, b) => t.classList.toggle('active', b === B.bank));
    ui.tabs.forEach((t, b) => {
      let n = 0;
      for (let i = 0; i < 16; i++) if (has(b * 16 + i) && edited(b * 16 + i)) n++;
      t.classList.toggle('has-edits', n > 0);
      t.title = 'Bank ' + String.fromCharCode(65 + b) + (b === B.testBank ? ' (test bank)' : '') + (n ? ' — ' + n + ' edited' : '');
    });
    ui.fetch.disabled = B.busy;
    ui.wb.classList.toggle('active', B.active === 'wb');
    ui.wb.disabled = !has('wb');
    for (let i = 0; i < 16; i++) {
      const slot = B.bank * 16 + i;
      const { p, lbl, cv } = ui.pads[i];
      const e = view(slot);
      const st = padState(slot);
      p.className = 'bank-pad st-' + st + (slot === B.active ? ' active' : '') + (B.selected.has(slot) ? ' selected' : '')
        + (B.bank === B.testBank ? ' test-bank' : '');
      lbl.textContent = slotName(slot);
      drawThumb(cv, e && e.raw);
      p.title = slotName(slot) + ' — ' + ({ none: 'not loaded', loading: 'loading…', clean: 'same as on the Rytm',
        edited: e && !e.synced ? 'from a file, not on the Rytm' : 'edited, not written to the Rytm', error: 'error',
        written: 'written and verified', mismatch: 'written, read-back differs' }[st] || st)
        + (e && e.kitNr !== null && e.kitNr !== undefined ? ' · kit ' + (e.kitNr + 1) : '')
        + (e && e.error ? ' · ' + e.error : '');
    }
    const sel = [...B.selected].sort((a, b) => a - b);
    ui.selInfo.textContent = sel.length ? sel.length + ' selected: ' + compactNames(sel) : 'nothing selected';
    ui.clearSel.disabled = !sel.length;
    ui.link.checked = B.linked;
    if (AR.bank.renderWriteRow) AR.bank.renderWriteRow();
  }

  // "A01–A08 B03" style list.
  function compactNames(slots) {
    const out = [];
    for (let i = 0; i < slots.length; ) {
      let j = i;
      while (j + 1 < slots.length && slots[j + 1] === slots[j] + 1 && Math.floor(slots[j + 1] / 16) === Math.floor(slots[i] / 16)) j++;
      out.push(j > i ? slotName(slots[i]) + '–' + slotName(slots[j]) : slotName(slots[i]));
      i = j + 1;
    }
    return out.join(' ');
  }

  // ─── Writing to the Rytm ─────────────────────────────────────────────────
  // Every write sequence: (1) read the current contents of all target slots
  // and download them as one backup .syx — if any read fails, nothing is
  // written; (2) send each pattern as a stored-pattern dump (0x54) to its
  // slot; (3) read it back and compare byte for byte.
  //
  // Test-bank workflow: "Write → test bank" puts the selected patterns into
  // the same slot numbers of the test bank (A01 → H01 …) and remembers the
  // pairs; after trying them on the Rytm, "Copy test → originals" re-reads the
  // test slots (keeping any tweaks made on the hardware) and writes them over
  // the originals, with the same backup and read-back check.
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const WRITE_SETTLE_MS = 300;   // let the Rytm store a dump before reading it back
  B.staged = new Map();          // test slot → original slot

  function stamp() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  function download(parts, filename) {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    const url = URL.createObjectURL(new Blob([out], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function firstDiffs(a, b, max) {
    const out = [];
    for (let i = 0; i < a.length && out.length < max; i++) if (a[i] !== b[i]) out.push('0x' + i.toString(16));
    let n = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
    return { n, first: out };
  }

  // jobs: [{ dst: slot, raw: Uint8Array, meta, label }].  Returns per-job results.
  async function writeJobs(jobs, what) {
    if (!AR.midiConnected()) { setStatus('Connect to the Rytm to write patterns', 'err'); return null; }
    if (B.busy) { setStatus('Busy — wait for the current transfer to finish', 'err'); return null; }
    B.busy = true; render();
    try {
      // 1. Backup
      const backup = [];
      for (let i = 0; i < jobs.length; i++) {
        setStatus('Backing up ' + slotName(jobs[i].dst) + ' (' + (i + 1) + '/' + jobs.length + ')…');
        try {
          const { syx } = await AR.midiRequest('pattern', jobs[i].dst);
          backup.push(syx);
        } catch (err) {
          setStatus('Nothing written: could not back up ' + slotName(jobs[i].dst) + ' (' + err.message + ')', 'err');
          return null;
        }
      }
      const dsts = jobs.map(j => j.dst).sort((a, b) => a - b);
      download(backup, 'plock-backup-' + compactNames(dsts).replace(/[^\w–-]+/g, '_') + '-' + stamp() + '.syx');
      AR.setStatus('Backup of ' + compactNames(dsts) + ' downloaded', 'ok');

      // 2. Write + 3. read back
      const results = [];
      for (let i = 0; i < jobs.length; i++) {
        const j = jobs[i];
        setStatus('Writing ' + j.label + ' (' + (i + 1) + '/' + jobs.length + ')…');
        const meta = { devId: (j.meta && j.meta.devId) || 0, dumpId: AR_SYSEX_DUMP_ID_PATTERN,
                       verHi: (j.meta && j.meta.verHi) || 1, verLo: (j.meta && j.meta.verLo) || 1, objNr: j.dst };
        try {
          AR.midiSend(buildSysexMessage(j.raw, meta));
        } catch (err) {
          results.push({ job: j, state: 'error', message: err.message });
          break;                                   // port gone — stop here
        }
        await sleep(WRITE_SETTLE_MS);
        try {
          const back = await AR.midiRequest('pattern', j.dst);
          const d = firstDiffs(j.raw, back.raw, 6);
          if (d.n === 0) results.push({ job: j, state: 'written', back: back.raw });
          else {
            results.push({ job: j, state: 'mismatch', back: back.raw, message: d.n + ' bytes differ (first at ' + d.first.join(' ') + ')' });
            AR.setStatus('warn: ' + slotName(j.dst) + ' read-back differs in ' + d.n + ' bytes, first at ' + d.first.join(' '));
          }
        } catch (err) {
          results.push({ job: j, state: 'error', message: 'written, but read-back failed: ' + err.message });
        }
      }
      const bad = results.filter(r => r.state !== 'written');
      setStatus(what + ': ' + (results.length - bad.length) + '/' + jobs.length + ' written and verified' +
        (bad.length ? ' · ' + bad.map(r => slotName(r.job.dst) + ' ' + (r.message || r.state)).join('; ') : ''),
        bad.length ? 'err' : 'ok');
      return results;
    } finally {
      B.busy = false; render();
    }
  }

  // What the write buttons act on: the selected slots, or the open slot.
  function writeSources() {
    const sel = [...B.selected].filter(k => has(k)).sort((a, b) => a - b);
    if (sel.length) return sel;
    return isSlot(B.active) && has(B.active) ? [B.active] : [];
  }
  function testSlotFor(slot) { return B.testBank * 16 + (slot % 16); }

  // Record the result of a write in the working set.
  //   'written'  — the Rytm's dst slot holds job.raw (read back and equal).
  //   'mismatch' — it holds r.back instead.  Nothing local is replaced: the
  //     slot stays "edited" against what the Rytm really has, so the write
  //     can simply be repeated.
  // A slot written from itself (write in place, job.src === dst) only gets
  // its `synced` bytes updated — its content is the user's, and may have been
  // edited again while the transfer ran.  Any other dst (a test slot, or an
  // original receiving its test copy) takes the written bytes, keeping undo.
  function noteWritten(r) {
    const dst = r.job.dst;
    const onRytm = r.back || r.job.raw;
    const active = dst === B.active && !!S.pattern.raw;
    let e = B.entries.get(dst);
    if (!e) {
      e = active ? newSlotEntry(dst, S.pattern.raw, r.job.meta, false)
                 : newSlotEntry(dst, onRytm.slice(), r.job.meta, true);
    }
    const local = active ? S.pattern.raw : e.raw;
    if (r.state === 'written' && r.job.src !== dst && !AR.history.sameBytes(local, onRytm)) {
      if (active) {
        S.pattern.raw.set(onRytm);
        if (AR.groove) AR.groove.resetAll();          // baselines belonged to the old bytes
        // Not a user edit: with "Link edits" on it must not be replayed on the selection.
        AR.history.commit({ unlinked: true });
        AR.rerender();
      } else {
        if (!e.history) e.history = AR.history.create(e.raw, {});
        e.raw.set(onRytm);
        e.groove = null;                              // baselines belonged to the old bytes
        AR.history.commitDoc(e.history, e.raw, {}, null);
      }
    }
    e.synced = onRytm.slice();
    e.writeState = r.state;
    // A failed write stays marked until the slot's bytes change (see padState).
    e.atWrite = r.state === 'mismatch' ? local.slice() : null;
    e.error = null;
    e.kitNr = local[KIT_NUMBER_OFFSET] === 0xFF ? null : local[KIT_NUMBER_OFFSET];
    B.entries.set(dst, e);
  }

  async function writeInPlace() {
    const src = writeSources();
    if (!src.length) { setStatus('Select slots (⌘-click) or open a slot to write', 'err'); return; }
    if (!confirm('Write ' + compactNames(src) + ' to the Rytm, replacing what is stored there?\n\n' +
                 'The current contents are downloaded as a backup .syx first, and each slot is read back to check it.')) return;
    const jobs = src.map(k => { const e = view(k); return { dst: k, raw: e.raw.slice(), meta: e.meta, label: e.name, src: k }; });
    const res = await writeJobs(jobs, 'Write in place');
    if (res) for (const r of res) if (r.state !== 'error') noteWritten(r);
    render();
  }

  async function writeToTestBank() {
    const src = writeSources().filter(k => Math.floor(k / 16) !== B.testBank);
    if (!src.length) { setStatus('Select slots outside the test bank (' + String.fromCharCode(65 + B.testBank) + ') to write', 'err'); return; }
    const dst = src.map(testSlotFor);
    if (new Set(dst).size !== dst.length) { setStatus('Two selected slots map to the same test slot — select slots from one bank', 'err'); return; }
    if (!confirm('Write ' + compactNames(src) + ' → ' + compactNames(dst) + ' on the Rytm?\n\n' +
                 'The originals stay as they are. The current contents of ' + compactNames(dst) +
                 ' are downloaded as a backup .syx first, and each slot is read back to check it.\n\n' +
                 'Try them on the Rytm, then use "Copy test → originals".')) return;
    const jobs = src.map((k, i) => { const e = view(k); return { dst: dst[i], raw: e.raw.slice(), meta: e.meta, label: e.name + ' → ' + slotName(dst[i]), src: k }; });
    const res = await writeJobs(jobs, 'Write to test bank');
    if (!res) return;
    for (const r of res) {
      if (r.state === 'error') continue;
      noteWritten(r);
      // Only a verified test copy may later be copied over its original.
      if (r.state === 'written') B.staged.set(r.job.dst, r.job.src);
    }
    render();
  }

  async function copyTestBack() {
    if (B.busy) { setStatus('Busy — wait for the current transfer to finish', 'err'); return; }
    let pairs = [...B.staged.entries()].sort((a, b) => a[0] - b[0]);
    const selTest = [...B.selected].filter(k => B.staged.has(k));
    if (selTest.length) pairs = pairs.filter(([t]) => selTest.includes(t));
    if (!pairs.length) { setStatus('Nothing staged — write to the test bank first', 'err'); return; }
    const tests = pairs.map(p => p[0]), origs = pairs.map(p => p[1]);
    if (!confirm('Copy ' + compactNames(tests) + ' → ' + compactNames(origs) + ' on the Rytm?\n\n' +
                 'The test slots are read fresh from the Rytm (so tweaks made there are kept). ' +
                 'The current ' + compactNames(origs) + ' are downloaded as a backup .syx first, ' +
                 'and each slot is read back to check it.')) return;
    if (!AR.midiConnected()) { setStatus('Connect to the Rytm to copy patterns', 'err'); return; }
    // Read the test slots first (busy flag is managed by writeJobs afterwards)
    const jobs = [];
    for (const [t, o] of pairs) {
      setStatus('Reading ' + slotName(t) + '…');
      try {
        const { raw, syx } = await AR.midiRequest('pattern', t);
        jobs.push({ dst: o, raw, meta: { devId: syx[5], verHi: syx[7], verLo: syx[8] }, label: slotName(t) + ' → ' + slotName(o), test: t });
      } catch (err) {
        setStatus('Nothing copied: could not read ' + slotName(t) + ' (' + err.message + ')', 'err');
        return;
      }
    }
    const res = await writeJobs(jobs, 'Copy test → originals');
    if (!res) return;
    for (const r of res) {
      if (r.state === 'error') continue;
      noteWritten(r);
      if (r.state === 'written') B.staged.delete(r.job.test);   // a mismatch can be copied again
    }
    render();
  }

  function buildWriteRow(row) {
    row.appendChild(el('span', 'bank-lbl', 'Write'));
    ui.wTest = el('button', 'bank-btn');
    ui.wTest.addEventListener('click', writeToTestBank);
    row.appendChild(ui.wTest);
    const tb = el('select', 'bank-select');
    for (let b = 0; b < 8; b++) {
      const o = el('option', null, 'test bank ' + String.fromCharCode(65 + b));
      o.value = String(b);
      tb.appendChild(o);
    }
    tb.addEventListener('change', () => { B.testBank = +tb.value; render(); });
    ui.testSel = tb;
    row.appendChild(tb);
    ui.wPlace = el('button', 'bank-btn');
    ui.wPlace.addEventListener('click', writeInPlace);
    row.appendChild(ui.wPlace);
    row.appendChild(el('span', 'ctrl-sep'));
    ui.wBack = el('button', 'bank-btn');
    ui.wBack.addEventListener('click', copyTestBack);
    row.appendChild(ui.wBack);
  }

  function renderWriteRow() {
    if (!ui.wTest) return;
    const src = writeSources();
    const outside = src.filter(k => Math.floor(k / 16) !== B.testBank);
    ui.testSel.value = String(B.testBank);
    ui.wTest.textContent = outside.length ? 'Write ' + compactNames(outside) + ' → ' + compactNames(outside.map(testSlotFor)) : 'Write → test bank';
    ui.wTest.disabled = B.busy || !outside.length;
    ui.wPlace.textContent = src.length ? 'Write ' + compactNames(src) + ' in place' : 'Write in place';
    ui.wPlace.disabled = B.busy || !src.length;
    const staged = [...B.staged.entries()].sort((a, b) => a[0] - b[0]);
    ui.wBack.textContent = staged.length
      ? 'Copy ' + compactNames(staged.map(p => p[0])) + ' → ' + compactNames(staged.map(p => p[1]).sort((a, b) => a - b))
      : 'Copy test → originals';
    ui.wBack.disabled = B.busy || !staged.length;
  }

  AR.bank = {
    state: B, view, has, edited, activate, openSlot, fetchSlots, fetchKitsFor, stashActive,
    storeFetched, newSlotEntry, followers, compactNames, slotName, kitFor,
    beforeExternalLoad, addFromFile, kitFromFile, afterFileLoad, render, build,
    writeJobs, writeInPlace, writeToTestBank, copyTestBack, buildWriteRow, renderWriteRow,
  };

  build();
  render();
})();
