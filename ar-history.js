// ─── Undo / redo ─────────────────────────────────────────────────────────────
// Snapshot history per pattern.  Every edit in the editor ends in
// refreshAfterEdit(), which calls AR.history.commit(): when the pattern bytes
// differ from the last committed state, that state is pushed onto the undo
// stack.  This covers every edit path (grid clicks, step/track panels, meta
// fields, groove, ops) without each one having to know about undo.
//
// A snapshot holds the pattern bytes plus the groove state: groove baselines
// decide what the next groove change writes, so they must travel with the
// bytes they belong to.  Undo/redo write into the same Uint8Array (the audio
// engine keeps subarrays of it), never replace it.
//
// The history object lives on the pattern (AR.state.pattern.history), so each
// pattern in the bank working set keeps its own.  The *Doc functions work on
// any (history, bytes) pair; the AR.history methods work on the open pattern.
//
// Linked edits (one edit replayed on several patterns, see ar-bank.js) give
// each pattern's history entry the same link id, so undo/redo can step all of
// them together through the onLinkedStep hook.
//
// Depends on: ar-state.js

(function () {
  'use strict';

  const S = AR.state;
  const LIMIT = 100;   // undo depth per pattern (×13 KB)

  function cloneGroove(g) {
    const out = {};
    if (!g) return out;
    for (const k of Object.keys(g)) {
      const st = g[k];
      out[k] = { tpl: st.tpl, amt: st.amt, base: st.base ? st.base.slice() : null };
    }
    return out;
  }

  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function create(raw, groove) {
    return {
      undo: [], redo: [],
      committed: raw ? { raw: raw.slice(), groove: cloneGroove(groove) } : null,
    };
  }

  // Record the current bytes as a new state.  Returns the previous bytes when
  // something changed (callers use them to work out what the edit did), else null.
  function commitDoc(h, raw, groove, link) {
    if (!h.committed) { h.committed = { raw: raw.slice(), groove: cloneGroove(groove) }; return null; }
    if (sameBytes(h.committed.raw, raw)) {
      h.committed.groove = cloneGroove(groove);
      return null;
    }
    const before = h.committed;
    before.link = link || null;
    h.undo.push(before);
    if (h.undo.length > LIMIT) h.undo.shift();
    h.redo.length = 0;
    h.committed = { raw: raw.slice(), groove: cloneGroove(groove) };
    return before.raw;
  }

  // Step one state back ('undo') or forward ('redo'), writing into raw in place.
  // Returns { groove, link } of the state now current, or null at the end of
  // the stack.  The link names the edit that was undone/redone; it stays on
  // both sides so the same edit can be redone or undone again as a group.
  function stepDoc(h, raw, dir) {
    const from = dir === 'undo' ? h.undo : h.redo;
    const to   = dir === 'undo' ? h.redo : h.undo;
    if (!from.length || !h.committed) return null;
    const target = from.pop();
    const link = target.link || null;
    to.push({ raw: h.committed.raw, groove: h.committed.groove, link });
    h.committed = { raw: target.raw, groove: target.groove };
    raw.set(target.raw);
    return { groove: cloneGroove(target.groove), link };
  }

  function peekLink(h, dir) {
    const st = dir === 'undo' ? h.undo : h.redo;
    return st.length ? (st[st.length - 1].link || null) : null;
  }

  // ─── Open-pattern API ─────────────────────────────────────────────────────
  const btnUndo = document.getElementById('btn-undo');
  const btnRedo = document.getElementById('btn-redo');

  function updateButtons() {
    const h = S.pattern.history;
    if (btnUndo) btnUndo.disabled = !(h && h.undo.length);
    if (btnRedo) btnRedo.disabled = !(h && h.redo.length);
  }

  function step(dir) {
    const h = S.pattern.history;
    if (!h || !S.pattern.raw) return false;
    AR.history.commit();                       // fold in anything not yet committed
    const res = stepDoc(h, S.pattern.raw, dir);
    if (!res) return false;
    S.ui.groove = res.groove;
    if (res.link && AR.history.onLinkedStep) AR.history.onLinkedStep(res.link, dir);
    S.pattern.dirty = true;
    if (AR.rerender) AR.rerender();
    AR.saveSessionDebounced();
    updateButtons();
    AR.setStatus(dir === 'undo' ? 'Undo' : 'Redo');
    return true;
  }

  AR.history = {
    LIMIT, create, commitDoc, stepDoc, peekLink, cloneGroove, sameBytes,

    // Hooks set by ar-bank.js:
    //   linkProvider()            → link id for the edit being committed, or null
    //   onCommit(before, after, link) — an edit was committed on the open pattern
    //   onLinkedStep(link, dir)   — a linked edit was undone/redone on the open pattern
    linkProvider: null, onCommit: null, onLinkedStep: null,

    // Fresh history for the pattern just loaded.
    reset() {
      S.pattern.history = S.pattern.raw ? create(S.pattern.raw, S.ui.groove) : null;
      updateButtons();
    },

    // Called after every edit (refreshAfterEdit).  Returns the pre-edit bytes
    // if the edit changed anything.  opts.unlinked: the change is not a user
    // edit (e.g. bytes read back from the Rytm) — it gets an undo step but no
    // link id, so it is never replayed on linked patterns.
    commit(opts) {
      const h = S.pattern.history;
      if (!h || !S.pattern.raw) return null;
      const unlinked = !!(opts && opts.unlinked);
      const link = !unlinked && AR.history.linkProvider ? AR.history.linkProvider() : null;
      const before = commitDoc(h, S.pattern.raw, S.ui.groove, link);
      updateButtons();
      if (before && AR.history.onCommit) AR.history.onCommit(before, S.pattern.raw, link);
      return before;
    },

    undo() { return step('undo'); },
    redo() { return step('redo'); },
    canUndo() { const h = S.pattern.history; return !!(h && h.undo.length); },
    canRedo() { const h = S.pattern.history; return !!(h && h.redo.length); },
    updateButtons,
  };

  // ─── Buttons and keyboard ─────────────────────────────────────────────────
  if (btnUndo) btnUndo.addEventListener('click', () => AR.history.undo());
  if (btnRedo) btnRedo.addEventListener('click', () => AR.history.redo());

  // ⌘Z / Ctrl+Z undo, ⇧⌘Z / Ctrl+Y redo — except while typing in a text or
  // number field, where the browser's own field undo applies.
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const el = e.target;
    if (el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ||
               (el.tagName === 'INPUT' && el.type !== 'range' && el.type !== 'checkbox'))) return;
    const k = e.key.toLowerCase();
    if (k === 'z') {
      e.preventDefault();
      if (e.shiftKey) AR.history.redo(); else AR.history.undo();
    } else if (k === 'y' && e.ctrlKey) {
      e.preventDefault();
      AR.history.redo();
    }
  });
})();
