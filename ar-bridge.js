// ─── Claude adapter (page side) ──────────────────────────────────────────────
// window.Plock: a small API for reading and editing patterns from outside the
// UI — used by a Claude Code session through tools/plock_mcp.py, and handy in
// the browser console.  It edits only through the ops layer, so every change
// is visible, has an undo step and shows up as "edited" in the bank browser.
// It cannot write to the Rytm: sending and writing stay buttons you click.
//
// The bridge: when "Claude link" is switched on, the page opens a WebSocket
// to the local MCP server (ws://127.0.0.1:8766, port in localStorage
// 'plock.bridge.port') and answers its calls { id, method, params } with
// { id, result } or { id, error }.  Off by default; nothing connects until
// you switch it on.  The server only accepts Plock's own http(s) origins, so
// the link works from localhost and the studio page, not from a file:// copy
// (window.Plock itself is still there for the console).
//
// Slots in this API: "A01"…"H16", "WB" (the workbuffer pattern) or 1–128.
//
// Depends on: ar-ops.js, ar-bank.js, ar-history.js

(function () {
  'use strict';

  const S = AR.state;
  const B = () => S.bank;

  function slotKey(x) {
    if (x === undefined || x === null) return B().active;
    if (typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 128) return x - 1;
    const s = String(x).trim().toUpperCase();
    if (s === 'WB' || s === 'WORKBUFFER') return 'wb';
    const m = /^([A-H])\s*0?([1-9]|1[0-6])$/.exec(s);
    if (m) return (m[1].charCodeAt(0) - 65) * 16 + (+m[2] - 1);
    throw new Error('unknown slot ' + JSON.stringify(x) + ' (use A01–H16, WB or 1–128)');
  }
  const slotLabel = (k) => k === 'wb' ? 'WB' : patternSlotName(k);
  function slotKeys(list) {
    if (list === undefined || list === null) return [B().active];
    if (!Array.isArray(list)) list = [list];
    return list.map(slotKey);
  }

  // The pattern's own kit bytes, or null when they aren't known here.  For an
  // open slot this is not S.pattern.kit: the editor keeps showing the previous
  // pattern's kit when the slot's own kit hasn't been fetched, and machine
  // names or "SRC.<name>" parameters must never be taken from that one.
  function kitFor(k) {
    const kit = AR.bank.kitFor(k);
    return kit ? kit.raw : null;
  }

  function slotInfo(k) {
    const e = AR.bank.view(k);
    return {
      slot: slotLabel(k), open: k === B().active, loaded: !!(e && e.raw),
      edited: AR.bank.edited(k),
      kit: e && e.kitNr !== null && e.kitNr !== undefined ? e.kitNr + 1 : null,
      stagedFrom: typeof k === 'number' && B().staged.has(k) ? patternSlotName(B().staged.get(k)) : undefined,
    };
  }

  let applySeq = 0;
  // Applies made through this API, newest last.  undo() / redo() step one on
  // every slot it changed — also when the open pattern was not among them,
  // where the open pattern's own history has nothing that leads to it.
  const applied = [], undone = [];
  const KEEP = 50;
  function historyOf(k) {
    if (k === B().active) return S.pattern.history;
    const e = B().entries.get(k);
    return e ? e.history : null;
  }
  // Slots on which this apply is the next step in direction dir.
  function holders(rec, dir) {
    return rec.keys.filter(k => { const h = historyOf(k); return !!h && AR.history.peekLink(h, dir) === rec.link; });
  }
  function stepApply(dir) {
    const from = dir === 'undo' ? applied : undone, to = dir === 'undo' ? undone : applied;
    // Forget applies no slot holds any more (stepped by hand, or buried under later edits).
    while (from.length && !holders(from[from.length - 1], dir).length) from.pop();
    const rec = from[from.length - 1];
    if (rec && holders(rec, dir).length === rec.keys.length) {
      from.pop(); to.push(rec);
      if (rec.keys.includes(B().active)) AR.history[dir]();        // takes the other slots along
      else {
        AR.history.onLinkedStep(rec.link, dir);
        AR.setStatus((dir === 'undo' ? 'Undo' : 'Redo') + ' → ' + rec.keys.map(slotLabel).join(' '));
      }
      return { done: true, slots: rec.keys.map(slotLabel) };
    }
    // The latest apply is not the latest edit on all its slots (or there is
    // none): step the open pattern, as the Undo / Redo buttons do.
    const done = AR.history[dir]();
    return { done, slots: done ? [slotLabel(B().active)] : [] };
  }

  const Plock = {
    help() {
      return {
        about: 'Plock — Analog Rytm pattern editor. Edits happen in the browser; writing to the Rytm is done by the user with the Write / Send buttons.',
        slots: 'A01–H16, WB (workbuffer) or 1–128. Tracks: ' + TRACK_NAMES.join(' ') + ' (or 1–13). Steps 1–64.',
        ops: AR.ops.OPS_HELP,
        notes: [
          'apply() is a transaction per slot: if any op fails, that slot is left unchanged (atomic:false keeps the ops that worked).',
          'Every apply is one undo step. undo() reverts the latest apply on every slot it changed, open or not; if something else was edited since, it steps the open pattern instead — the result lists the slots it stepped.',
          'Moving a trig carries its condition, micro-timing, note/velocity/length, retrig, sound lock and locks; the swing mask stays per step.',
          'Lock values are raw 0–127 as stored; describe() shows what is set. SRC params are SRC.P1–P8 (describe lists the machine names).',
        ],
      };
    },

    status() {
      const keys = new Set([...B().entries.keys()]);
      if (S.pattern.raw) keys.add(B().active);
      return {
        open: slotLabel(B().active),
        rytmConnected: AR.midiConnected(),
        linkedEdits: B().linked,
        selected: [...B().selected].sort((a, b) => a - b).map(patternSlotName),
        testBank: String.fromCharCode(65 + B().testBank),
        busy: B().busy,
        loaded: [...keys].sort((a, b) => (a === 'wb' ? -1 : b === 'wb' ? 1 : a - b)).map(slotInfo),
      };
    },

    describe(params) {
      const k = slotKey(params && params.slot);
      const e = AR.bank.view(k);
      if (!e || !e.raw) throw new Error(slotLabel(k) + ' is not loaded — fetch it or open it first');
      return AR.ops.describe(e.raw, { kit: kitFor(k), name: slotLabel(k) });
    },

    async open(params) {
      const k = slotKey(params && params.slot);
      if (k === 'wb') { if (!AR.bank.has('wb')) throw new Error('no workbuffer pattern loaded'); AR.bank.activate('wb'); }
      else await AR.bank.openSlot(k);
      if (B().active !== k) throw new Error('could not open ' + slotLabel(k) + ' — see the status bar in Plock');
      return slotInfo(k);
    },

    // Read slots from the Rytm (never writes).  Slots with local edits are kept.
    async fetch(params) {
      const keys = slotKeys(params && params.slots).filter(k => k !== 'wb');
      if (!keys.length) throw new Error('give stored slots to fetch, e.g. ["A01","A02"]');
      const ok = await AR.bank.fetchSlots(keys);
      return { ok, message: AR.log[AR.log.length - 1].msg, slots: keys.map(slotInfo) };
    },

    // Apply JSON ops to one or more loaded slots (default: the open one).
    apply(params) {
      const ops = params && params.ops;
      if (!Array.isArray(ops) || !ops.length) throw new Error('ops must be a non-empty array — see help()');
      const keys = [...new Set(slotKeys(params.slots))];
      const dryRun = !!params.dryRun;
      const atomic = params.atomic !== false;
      const link = 'C' + (++applySeq);
      const bank = B();
      const savedLinked = bank.linked, savedProvider = AR.history.linkProvider;
      bank.linked = false;                                   // explicit slots only, no linked replay
      AR.history.linkProvider = () => link;                  // one id per apply: joint undo, see stepApply
      const out = [], changedKeys = [];
      try {
        for (const k of keys) {
          const label = slotLabel(k);
          if (!AR.bank.has(k)) { out.push({ slot: label, ok: false, changed: false, error: 'not loaded — fetch or open it first' }); continue; }
          let res;
          if (k === bank.active) {
            res = AR.applyOps(ops, { dryRun, atomic, kit: kitFor(k) });
          } else {
            const e = bank.entries.get(k);
            const prev = e.raw.slice();
            res = AR.ops.apply(e.raw, ops, { dryRun, atomic, kit: kitFor(k) });
            if (res.changed && !dryRun) {
              if (!e.history) e.history = AR.history.create(prev, {});
              AR.history.commitDoc(e.history, e.raw, {}, link);
              e.dirty = true;
            }
          }
          if (res.changed && !dryRun) changedKeys.push(k);
          out.push({ slot: label, ok: res.ok, changed: res.changed && !dryRun, wouldChange: dryRun ? res.changed : undefined,
                     results: res.results.filter(r => r.status !== 'ok' || r.message) });
        }
      } finally {
        bank.linked = savedLinked;
        AR.history.linkProvider = savedProvider;
        AR.bank.render();
      }
      if (changedKeys.length) {
        applied.push({ link, keys: changedKeys });
        if (applied.length > KEEP) applied.shift();
        undone.length = 0;
      }
      const changed = out.filter(o => o.changed).map(o => o.slot);
      AR.setStatus('Claude ' + (dryRun ? 'checked' : 'applied') + ' ' + ops.length + ' op' + (ops.length > 1 ? 's' : '') +
        (dryRun ? '' : changed.length ? ' → ' + changed.join(' ') : ' (no change)'), out.every(o => o.ok) ? 'ok' : 'err');
      return out;
    },

    // Undo / redo the latest apply() on every slot it changed, open or not.
    // If that apply is not the latest edit on all its slots, or there is none,
    // this steps the open pattern like the Undo / Redo buttons.  `slots`
    // lists what was stepped.
    undo() { const r = stepApply('undo'); return { undone: r.done, slots: r.slots, open: slotLabel(B().active) }; },
    redo() { const r = stepApply('redo'); return { redone: r.done, slots: r.slots, open: slotLabel(B().active) }; },

    // Select slots in the bank browser (e.g. so the user can press Write).
    select(params) {
      const keys = slotKeys(params && params.slots).filter(k => k !== 'wb');
      B().selected = new Set(keys);
      if (params && params.link !== undefined) B().linked = !!params.link;
      AR.bank.render();
      return { selected: keys.map(patternSlotName), linkedEdits: B().linked };
    },
  };
  window.Plock = Plock;

  // ─── WebSocket bridge ────────────────────────────────────────────────────
  const LS_PORT = 'plock.bridge.port';
  // The page only loads this file where the adapter is allowed (see the
  // loader in plock.html), so the button is added here rather than in the markup.
  let btn = document.getElementById('btn-claude');
  const controls = document.querySelector('.controls');
  if (!btn && controls) {
    const sep = document.createElement('span');
    sep.className = 'ctrl-sep';
    btn = document.createElement('button');
    btn.id = 'btn-claude';
    controls.appendChild(sep);
    controls.appendChild(btn);
  }
  let ws = null, want = false, retry = null, state = 'off';
  let delay = 2000;   // reconnect delay, backs off to 15 s while no server answers

  function port() {
    let p = 8766;
    try { p = parseInt(localStorage.getItem(LS_PORT), 10) || 8766; } catch (e) {}
    return p;
  }
  function show(st) {
    state = st;
    if (!btn) return;
    btn.classList.toggle('claude-on', st === 'on');
    btn.classList.toggle('claude-wait', st === 'connecting');
    btn.textContent = st === 'on' ? 'Claude ●' : st === 'connecting' ? 'Claude …' : 'Claude';
    btn.title = st === 'off'
      ? 'Let a Claude Code session read and edit patterns here (needs the plock MCP server running; it can\'t write to the Rytm)'
      : 'Connected to ws://127.0.0.1:' + port() + ' — click to disconnect';
  }

  function connect() {
    clearTimeout(retry);
    if (!want) return;
    show('connecting');
    try { ws = new WebSocket('ws://127.0.0.1:' + port()); }
    catch (e) { retry = setTimeout(connect, delay); return; }
    ws.onopen = () => {
      delay = 2000;
      show('on');
      ws.send(JSON.stringify({ type: 'hello', app: 'plock', version: 1 }));
      AR.setStatus('Claude link connected', 'ok');
    };
    ws.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || msg.id === undefined || typeof msg.method !== 'string') return;
      const fn = Object.prototype.hasOwnProperty.call(Plock, msg.method) ? Plock[msg.method] : null;
      let reply;
      try {
        if (!fn) throw new Error('unknown method ' + msg.method);
        reply = { id: msg.id, result: await fn(msg.params || {}) };
      } catch (e) {
        reply = { id: msg.id, error: e.message || String(e) };
      }
      try { ws.send(JSON.stringify(reply)); } catch (e) {}
    };
    ws.onclose = () => {
      ws = null;
      if (want) { show('connecting'); retry = setTimeout(connect, delay); delay = Math.min(15000, delay * 1.5); }
      else show('off');
    };
    ws.onerror = () => {};   // onclose follows
  }

  // A page opened from disk has the origin "null", which the server refuses
  // (any website can send it): the link needs Plock served over http.
  const fromDisk = location.protocol === 'file:';
  const DISK_MSG = 'The Claude link needs Plock served over http://localhost (python3 -m http.server 8765 in the Plock folder) — it does not work from a file:// page';

  function toggle() {
    if (!want && fromDisk) { AR.setStatus(DISK_MSG, 'err'); return; }
    want = !want;
    if (want) connect();
    else { clearTimeout(retry); if (ws) ws.close(); show('off'); AR.setStatus('Claude link off'); }
  }

  if (btn) { btn.addEventListener('click', toggle); show('off'); }
  AR.bridge = { connect: () => { if (fromDisk) { AR.setStatus(DISK_MSG, 'err'); return; } want = true; connect(); }, disconnect: () => { if (want) toggle(); }, state: () => state, slotKey };
})();
