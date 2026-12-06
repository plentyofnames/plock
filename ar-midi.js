// ─── WebMIDI connection, SysEx dispatch, file I/O ────────────────────────────
// Depends on: ar-state.js, ar-constants.js, ar-sysex.js, ar-editor.js
var S = AR.state;
var U = AR.ui;
var setStatus = AR.setStatus;

// ─── MIDI connect ─────────────────────────────────────────────────────────

const MIDI_LS_KEY = 'plock.midi.device';

function lsGetDevice() {
  try { return localStorage.getItem(MIDI_LS_KEY) || null; } catch (e) { return null; }
}
function lsSetDevice(name) {
  try { localStorage.setItem(MIDI_LS_KEY, name); } catch (e) {}
}

// Returns array of device names that appear as both an input and an output
// and whose name matches /rytm/i.
function listRytmDevices() {
  if (!S.midi.access) return [];
  const ins = new Set();
  const outs = new Set();
  for (const [, p] of S.midi.access.inputs)  if (/rytm/i.test(p.name)) ins.add(p.name);
  for (const [, p] of S.midi.access.outputs) if (/rytm/i.test(p.name)) outs.add(p.name);
  const both = [];
  for (const n of ins) if (outs.has(n)) both.push(n);
  both.sort();
  return both;
}

async function requestAccess() {
  if (S.midi.access) return true;
  if (!navigator.requestMIDIAccess) {
    setStatus('Web MIDI not supported in this browser', 'err');
    return false;
  }
  try {
    S.midi.access = await navigator.requestMIDIAccess({ sysex: true });
  } catch (e) {
    setStatus('MIDI access denied', 'err');
    return false;
  }
  S.midi.access.onstatechange = onMidiStateChange;
  return true;
}

function onMidiStateChange() {
  // If currently connected device disappeared, drop it.
  if (S.midi.input || S.midi.output) {
    const name = (S.midi.input && S.midi.input.name) || (S.midi.output && S.midi.output.name);
    const stillThere = listRytmDevices().includes(name);
    if (!stillThere) {
      S.midi.input = null;
      S.midi.output = null;
      updateConnectUI(null);
      setStatus('MIDI device disconnected');
      U.btnRefresh.disabled = true;
      updateSendBtn();
      return;
    }
  } else {
    // Not connected — try to silently reconnect to remembered device if it appeared.
    const remembered = lsGetDevice();
    if (remembered && listRytmDevices().includes(remembered)) {
      connectToNamedDevice(remembered, /*requestOnConnect=*/false);
    }
  }
  // Refresh picker if it's open
  if (!U.midiPicker.hidden) renderPicker();
}

function connectToNamedDevice(name, requestOnConnect) {
  if (!S.midi.access) return false;
  let inp = null, out = null;
  for (const [, p] of S.midi.access.inputs)  if (p.name === name) { inp = p; break; }
  for (const [, p] of S.midi.access.outputs) if (p.name === name) { out = p; break; }
  if (!inp || !out) return false;
  S.midi.input  = inp;
  S.midi.output = out;
  S.midi.input.onmidimessage = onMidiMessage;
  lsSetDevice(name);
  updateConnectUI(name);
  U.btnRefresh.disabled = false;
  updateSendBtn();
  setStatus('MIDI: ' + name, 'ok');
  if (requestOnConnect) requestPattern();
  return true;
}

// Short device label for the toolbar ("Elektron Analog Rytm MKII" → "Rytm MKII");
// the full port name stays in the tooltip.
function shortDeviceName(name) {
  const s = name.replace(/elektron|analog|\bport\b\s*\d*|\(.*?\)|\[.*?\]/gi, '').replace(/\s+/g, ' ').trim();
  return s || 'Rytm';
}

function updateConnectUI(name) {
  if (name) {
    U.btnConnectLabel.textContent = '● ' + shortDeviceName(name);
    U.btnConnect.title = 'Connected to ' + name + ' — click to switch or disconnect';
    U.btnConnect.classList.add('connected');
  } else {
    U.btnConnectLabel.textContent = 'Connect';
    U.btnConnect.title = 'Connect to an Analog Rytm over MIDI';
    U.btnConnect.classList.remove('connected');
  }
}

function renderPicker() {
  const picker = U.midiPicker;
  picker.innerHTML = '';
  const devices = listRytmDevices();
  const current = (S.midi.input && S.midi.input.name) || null;
  if (devices.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pick-empty';
    empty.textContent = 'No Analog Rytm found';
    picker.appendChild(empty);
  } else {
    for (const name of devices) {
      const item = document.createElement('div');
      item.className = 'pick-item' + (name === current ? ' current' : '');
      item.textContent = name;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        hidePicker();
        connectToNamedDevice(name, /*requestOnConnect=*/false);
      });
      picker.appendChild(item);
    }
  }
  if (current) {
    const sep = document.createElement('div');
    sep.className = 'pick-sep';
    picker.appendChild(sep);
    const dis = document.createElement('div');
    dis.className = 'pick-item pick-disconnect';
    dis.textContent = 'Disconnect';
    dis.addEventListener('click', (e) => {
      e.stopPropagation();
      hidePicker();
      disconnectMidi();
    });
    picker.appendChild(dis);
  }
}

function disconnectMidi() {
  if (S.midi.input)  { try { S.midi.input.onmidimessage = null; } catch (e) {} }
  S.midi.input  = null;
  S.midi.output = null;
  try { localStorage.removeItem(MIDI_LS_KEY); } catch (e) {}
  updateConnectUI(null);
  U.btnRefresh.disabled = true;
  updateSendBtn();
  setStatus('Disconnected');
}

function showPicker() {
  renderPicker();
  U.midiPicker.hidden = false;
  // Close on outside click
  setTimeout(() => document.addEventListener('click', onDocClickForPicker), 0);
}
function hidePicker() {
  U.midiPicker.hidden = true;
  document.removeEventListener('click', onDocClickForPicker);
}
function onDocClickForPicker(e) {
  if (!U.midiPicker.contains(e.target) && e.target !== U.btnConnect && !U.btnConnect.contains(e.target)) {
    hidePicker();
  }
}

async function onConnectClick() {
  const ok = await requestAccess();
  if (!ok) return;
  const devices = listRytmDevices();
  // First-ever connect with exactly one device → skip picker
  if (!S.midi.input && devices.length === 1) {
    connectToNamedDevice(devices[0], /*requestOnConnect=*/false);
    return;
  }
  if (U.midiPicker.hidden) showPicker(); else hidePicker();
}

// Silent reconnect on page load: only if permission already granted.
async function trySilentReconnect() {
  const remembered = lsGetDevice();
  if (!remembered) return;
  if (!navigator.permissions || !navigator.requestMIDIAccess) return;
  let perm;
  try {
    perm = await navigator.permissions.query({ name: 'midi', sysex: true });
  } catch (e) { return; }
  if (perm.state !== 'granted') return;
  try {
    S.midi.access = await navigator.requestMIDIAccess({ sysex: true });
  } catch (e) { return; }
  S.midi.access.onstatechange = onMidiStateChange;
  if (listRytmDevices().includes(remembered)) {
    connectToNamedDevice(remembered, /*requestOnConnect=*/false);
  }
}

// Would loading over this pattern ('wb' = the workbuffer pattern, or a slot
// number) lose edits that are neither on the Rytm nor in a file?  That is:
// edited in this editor, and since then not sent to the workbuffer, written
// to its slot or saved as .syx.
function unsavedEdits(key) {
  const B = S.bank;
  const open = !B || key === B.active;
  const e = open ? null : B.entries.get(key);
  const raw = open ? S.pattern.raw : (e && e.raw);
  const dirty = open ? S.pattern.dirty : (e && e.dirty);
  if (!raw || !dirty) return false;
  if (typeof key === 'number' && AR.bank && !AR.bank.edited(key)) return false;   // the Rytm has it
  return !AR.isSafe(raw);
}
const UNSAVED_WHAT = ' edits that were not sent to the Rytm or saved to a file.';

function requestPattern() {
  if (!S.midi.output) return;
  if (unsavedEdits('wb') &&
      !window.confirm('The workbuffer pattern has' + UNSAVED_WHAT + '\n\nReplace it with the pattern from the Rytm?')) {
    setStatus('Get from AR cancelled — the edited pattern was kept');
    return;
  }
  S.midi.sysexBuf = [];
  S.midi.inSysex  = false;
  setStatus('Requesting pattern…');
  S.midi.output.send(PATTERN_REQUEST_X);
  S.midi.output.send(KIT_REQUEST_X);
  S.midi.output.send(SETTINGS_REQUEST_X);
  S.midi.output.send(GLOBAL_REQUEST_X);
}

function requestAllSoundPool() {
  if (!S.midi.output) return;
  for (let i = 0; i < 128; i++) {
    if (S.pattern.soundPool.has(i)) continue;
    S.requests.pendingSounds.add(i);
    const req = new Uint8Array([
      SYSEX_START, 0x00, AR_ELEKTRON_MFR_1, AR_ELEKTRON_MFR_2, AR_PRODUCT_ID,
      0x00, AR_SYSEX_REQUEST_ID_SOUND, 0x01, 0x01, i & 0x7F,
      0x00, 0x00, 0x00, 0x05, SYSEX_END
    ]);
    S.midi.output.send(req);
  }
}

function updateSendBtn() {
  U.btnSend.disabled = !(S.midi.output && S.pattern.raw);
}

// ─── Receive & reassemble SysEx ───────────────────────────────────────────

function onMidiMessage(ev) {
  const data = ev.data;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    // Realtime bytes (clock, start / stop, active sensing) may come in the
    // middle of any message, a SysEx included, and are not part of it.
    if (b >= 0xF8) continue;
    if (b === SYSEX_START) {
      S.midi.inSysex  = true;
      S.midi.sysexBuf = [SYSEX_START];
    } else if (S.midi.inSysex) {
      if (b === SYSEX_END) {
        S.midi.sysexBuf.push(b);
        S.midi.inSysex = false;
        handleSysex(new Uint8Array(S.midi.sysexBuf));
        S.midi.sysexBuf = [];
      } else if (b >= 0x80) {
        // Any other status byte means the SysEx was cut short: drop it.
        S.midi.inSysex  = false;
        S.midi.sysexBuf = [];
      } else {
        S.midi.sysexBuf.push(b);
      }
    }
  }
}

// ─── SysEx handler ────────────────────────────────────────────────────────

// Which object a dump ID carries (stored and workbuffer variants share a kind).
function dumpKind(dumpId) {
  switch (dumpId) {
    case AR_SYSEX_DUMP_ID_PATTERN:  case AR_SYSEX_DUMPX_ID_PATTERN:  return 'pattern';
    case AR_SYSEX_DUMP_ID_KIT:      case AR_SYSEX_DUMPX_ID_KIT:      return 'kit';
    case AR_SYSEX_DUMP_ID_SOUND:                                     return 'sound';
    case AR_SYSEX_DUMP_ID_SETTINGS: case AR_SYSEX_DUMPX_ID_SETTINGS: return 'settings';
    case AR_SYSEX_DUMP_ID_GLOBAL:   case AR_SYSEX_DUMPX_ID_GLOBAL:   return 'global';
    default: return null;
  }
}

// Kind of object a complete SysEx message carries ('pattern', 'kit', …), or
// null when it is not an Analog Rytm dump.
function rytmDumpKind(syx) {
  if (syx.length < 20) return null;
  if (syx[0] !== SYSEX_START)        return null;
  if (syx[1] !== 0x00)              return null;
  if (syx[2] !== AR_ELEKTRON_MFR_1) return null;
  if (syx[3] !== AR_ELEKTRON_MFR_2) return null;
  if (syx[4] !== AR_PRODUCT_ID)     return null;
  return dumpKind(syx[6]);
}

// Decode a dump after checking it arrived intact and, for patterns, kits and
// sounds, that it has the FW1.70+ layout every offset in this editor assumes.
// Returns the raw bytes, or null after reporting why the dump was rejected.
function decodeDump(kind, syx) {
  const frameErr = checkSysexFrame(syx);
  if (frameErr) { setStatus('Rejected ' + kind + ' dump: ' + frameErr, 'err'); return null; }
  let raw;
  try { raw = decodeSysex7to8(syx); } catch (e) {
    setStatus('Rejected ' + kind + ' dump: ' + e.message, 'err'); return null;
  }
  if (kind === 'pattern' || kind === 'kit' || kind === 'sound') {
    const layoutErr = checkRawLayout(kind, raw);
    if (layoutErr) { setStatus('Rejected ' + kind + ' dump: ' + layoutErr, 'err'); return null; }
  }
  return raw;
}

// ─── Request queue for stored objects ────────────────────────────────────
// Bank patterns and stored kits are fetched one request at a time; the reply
// is matched by dump ID and object number and handed back to the caller (it
// never replaces the open pattern).  A request is re-sent once on timeout.
//
// A request that was re-sent, or that gave up, can still be answered later.
// Such a stray reply must not be taken for an unsolicited dump (that would
// load it over the open pattern), nor for the answer to a later request for
// the same object.  So strays are counted per object and swallowed as they
// arrive, and a new request for that object waits until they are in or have
// expired.
const REQ_IDS = {
  pattern: { req: AR_SYSEX_REQUEST_ID_PATTERN, dump: AR_SYSEX_DUMP_ID_PATTERN },
  kit:     { req: AR_SYSEX_REQUEST_ID_KIT,     dump: AR_SYSEX_DUMP_ID_KIT },
};
// Reply timeouts: a pattern dump is about 15 kB — instant over USB, roughly
// 5 s over a DIN cable — so it gets longer than a 3 kB kit.
const REQ_TIMEOUT_MS = { pattern: 6000, kit: 3000 };
const STRAY_MS = 10000;      // how long a stray reply is still expected
const reqQueue = [];
let reqInflight = null;
const strays = new Map();    // 'pattern:5' → { n, until }
let pumpTimer = null;

const reqKey = (kind, nr) => kind + ':' + nr;
function strayFor(key) {
  const st = strays.get(key);
  if (!st) return null;
  if (Date.now() >= st.until) { strays.delete(key); return null; }
  return st;
}
function takeStray(key) {
  const st = strayFor(key);
  if (!st) return false;
  if (--st.n <= 0) strays.delete(key);
  return true;
}

function storedRequestMsg(reqId, nr) {
  return new Uint8Array([
    SYSEX_START, 0x00, AR_ELEKTRON_MFR_1, AR_ELEKTRON_MFR_2, AR_PRODUCT_ID,
    0x00, reqId, 0x01, 0x01, nr & 0x7F, 0x00, 0x00, 0x00, 0x05, SYSEX_END,
  ]);
}

function pumpQueue() {
  if (reqInflight || !reqQueue.length) return;
  if (!S.midi.output) {
    for (const r of reqQueue.splice(0)) r.reject(new Error('not connected to a Rytm'));
    return;
  }
  // Strays for the same object still on their way: let them arrive first.
  const st = strayFor(reqKey(reqQueue[0].kind, reqQueue[0].nr));
  if (st) {
    clearTimeout(pumpTimer);
    pumpTimer = setTimeout(pumpQueue, Math.max(0, st.until - Date.now()) + 5);
    return;
  }
  reqInflight = reqQueue.shift();
  sendInflight();
}

function sendInflight() {
  const r = reqInflight;
  r.tries++;
  try {
    S.midi.output.send(storedRequestMsg(REQ_IDS[r.kind].req, r.nr));
  } catch (e) {
    finishInflight(new Error('MIDI send failed: ' + e.message));
    return;
  }
  r.sent++;
  r.timer = setTimeout(() => {
    if (reqInflight !== r) return;
    if (r.tries < 2) sendInflight();
    else finishInflight(new Error('no reply from the Rytm for ' + r.kind + ' ' + (r.nr + 1)));
  }, r.timeout);
}

function finishInflight(err, value) {
  const r = reqInflight;
  if (!r) return;
  reqInflight = null;
  clearTimeout(r.timer);
  // Every send that has not been answered yet may still be: expect strays.
  const left = r.sent - (r.got ? 1 : 0);
  if (left > 0) {
    const key = reqKey(r.kind, r.nr), st = strayFor(key);
    strays.set(key, { n: (st ? st.n : 0) + left, until: Date.now() + STRAY_MS });
  }
  if (err) r.reject(err); else r.resolve(value);
  pumpQueue();
}

// Fetch a stored object: kind 'pattern' (nr 0–127 = A01…H16) or 'kit'
// (nr 0–127).  Resolves to { raw, syx }; rejects when not connected, on
// timeout, or when the dump fails validation.
AR.midiRequest = function (kind, nr, opts) {
  return new Promise((resolve, reject) => {
    reqQueue.push({ kind, nr, resolve, reject, tries: 0, sent: 0, got: false,
                    timeout: (opts && opts.timeout) || REQ_TIMEOUT_MS[kind] });
    pumpQueue();
  });
};

// Send a complete SysEx message (e.g. a pattern dump to a slot).
AR.midiSend = function (syx) {
  if (!S.midi.output) throw new Error('not connected to a Rytm');
  S.midi.output.send(syx);
};
AR.midiConnected = function () { return !!S.midi.output; };

// Refresh once the last requested pool sound has arrived from the device.
function onSoundPoolComplete() {
  if (!S.pattern.raw) return;
  renderGrid(S.pattern.raw, S.ui.stepPage);
  if (S.ui.openPanel) {
    const { t, s } = S.ui.openPanel;
    S.ui.openPanel.el.replaceWith(buildStepPanel(t, s));
    S.ui.openPanel.el = U.gridEl.querySelector('.step-panel');
  }
  if (S.requests.savePending) { S.requests.savePending = false; doSaveBundle(); }
  AR.saveSessionDebounced();
}

// Handle one complete SysEx message.  fromFile = true when it comes from a
// loaded .syx file rather than the MIDI input.  Returns the kind of object
// that was accepted ('pattern', 'kit', 'sound', …) or null.
function handleSysex(syx, fromFile) {
  const kind = rytmDumpKind(syx);
  if (!kind) return null;
  const dumpId = syx[6];

  // ── Reply to a queued request (bank pattern / kit): goes to the caller,
  //    not into the editor.
  const storedKey = !fromFile && REQ_IDS[kind] && dumpId === REQ_IDS[kind].dump ? reqKey(kind, syx[9]) : null;
  if (storedKey && reqInflight && storedKey === reqKey(reqInflight.kind, reqInflight.nr)) {
    reqInflight.got = true;
    const raw = decodeDump(kind, syx);
    if (raw) finishInflight(null, { raw, syx: syx.slice() });
    else finishInflight(new Error(kind + ' ' + reqInflight.nr + ' was rejected (see log)'));
    return kind;
  }

  // ── A second or late reply to a request that has already finished: drop
  //    it (see the request queue above), then let a waiting request go.
  if (storedKey && takeStray(storedKey)) { pumpQueue(); return null; }

  // ── Stored (bank) pattern from a .syx file: into the bank working set,
  //    so a file with a whole bank fills the bank browser.
  if (fromFile && dumpId === AR_SYSEX_DUMP_ID_PATTERN && AR.bank) {
    const raw = decodeDump(kind, syx);
    if (!raw) return null;
    AR.bank.addFromFile(syx[9], raw, {
      devId: syx[5], dumpId: syx[6], verHi: syx[7], verLo: syx[8], objNr: syx[9],
    });
    return 'bankPattern';
  }

  // ── Sound pool dump ──────────────────────────────────────────────────
  if (kind === 'sound') {
    const slotNr = syx[9];
    // From the device, only take sounds we asked for.  A reply still in
    // flight when a .syx bundle is loaded must not replace the file's sound.
    if (!fromFile && !S.requests.pendingSounds.has(slotNr)) return null;
    S.requests.pendingSounds.delete(slotNr);
    const raw = decodeDump(kind, syx);
    if (raw) {
      S.pattern.soundPool.set(slotNr, raw);
      S.pattern.soundPoolSyx.set(slotNr, syx.slice());
    }
    // File loads refresh once at the end (see the .syx loader); device
    // replies refresh when the last requested sound is in.
    if (!fromFile && S.requests.pendingSounds.size === 0) onSoundPoolComplete();
    return raw ? kind : null;
  }

  const raw = decodeDump(kind, syx);
  if (!raw) return null;

  // ── Kit dump ──────────────────────────────────────────────────────────
  if (kind === 'kit') {
    // A file's kit is placed once the whole file is read (loadSyxBytes): next
    // to stored patterns it belongs to those slots, not to the open pattern.
    if (fromFile) { fileKit = { raw, syx: syx.slice() }; return kind; }
    AR.loadKit(raw, syx.slice());
    // Re-render grid to show machine names, and update open panels
    if (S.pattern.raw) {
      renderGrid(S.pattern.raw, S.ui.stepPage);
    }
    AR.saveSessionDebounced();
    return kind;
  }

  // ── Settings dump (project BPM at 0x04-0x05) ─────────────────────────
  if (kind === 'settings') {
    S.settings.raw = raw;
    setStatus('Settings received (' + raw.length + ' bytes)', 'ok');
    if (S.pattern.raw) renderMeta();
    return kind;
  }

  // ── Global dump (MIDI config, routing, etc.) ────────────────────────
  if (kind === 'global') {
    S.global.raw = raw;
    setStatus('Global received (' + raw.length + ' bytes)', 'ok');
    return kind;
  }

  // ── Pattern dump ─────────────────────────────────────────────────────
  const objNr  = syx[9];
  const isWB   = (dumpId === AR_SYSEX_DUMPX_ID_PATTERN);
  const patName = isWB ? 'Workbuffer' : patternSlotName(objNr);

  const meta = {
    devId: syx[5], dumpId: syx[6],
    verHi: syx[7], verLo: syx[8], objNr: syx[9]
  };
  AR.loadPattern(raw, meta, patName);
  renderMeta();
  U.btnSaveSyx.disabled = false;
  updateSendBtn();
  parsePlocks(raw);
  renderGrid(raw, S.ui.stepPage);

  // Request the entire sound pool from the device (fast over USB).  A file
  // brings its own sounds; the .syx loader decides afterwards whether to ask.
  if (S.midi.output && !fromFile) {
    requestAllSoundPool();
  }

  AR.saveSession();
  if (U.btnNew) U.btnNew.textContent = 'New';
  if (raw[3] !== AR_PATTERN_V5_MAGIC) {
    setStatus('warn: pattern format version ' + raw[3] + ' (expected ' + AR_PATTERN_V5_MAGIC +
              ') — check edits on the Rytm before relying on them');
  } else {
    setStatus('Ready', 'ok');
  }
  return kind;
}

// ─── Load / Save .syx ──────────────────────────────────────────────────

let fileKit = null;   // kit dump of the .syx file being read (see handleSysex)

// Load every SysEx message of a .syx file: a workbuffer pattern, kit and
// sounds go into the editor, stored (bank) patterns into the bank browser.
// A file without usable Analog Rytm data changes nothing.
function loadSyxBytes(bytes) {
  // Split the file into SysEx messages and see what each one is, before
  // anything in the editor is touched.
  const frames = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] === SYSEX_START) {
      let j = i + 1;
      while (j < bytes.length && bytes[j] !== SYSEX_END) j++;
      if (j >= bytes.length) break;
      const syx = bytes.subarray(i, j + 1);
      frames.push({ syx, kind: rytmDumpKind(syx) });
      i = j + 1;
    } else {
      i++;
    }
  }
  if (frames.length === 0) {
    setStatus('No valid sysex messages found in file', 'err');
    return;
  }
  const kinds = new Set(frames.map(f => f.kind).filter(Boolean));
  if (kinds.size === 0) {
    setStatus('No Analog Rytm data in this file (' + frames.length + ' SysEx message' +
              (frames.length > 1 ? 's' : '') + ' from another device)', 'err');
    return;
  }

  // Patterns in the file that would replace one whose edits exist only here:
  // a workbuffer pattern replaces the workbuffer pattern, a stored pattern
  // the slot of that number in the bank browser.  Ask before anything changes.
  const losing = [];
  for (const f of frames) {
    if (f.kind !== 'pattern') continue;
    const key = (f.syx[6] === AR_SYSEX_DUMP_ID_PATTERN && AR.bank) ? f.syx[9] : 'wb';
    if (!losing.includes(key) && unsavedEdits(key)) losing.push(key);
  }
  if (losing.length) {
    const names = losing.map(k => k === 'wb' ? 'the workbuffer pattern' : patternSlotName(k));
    const what = names.length === 1
      ? names[0].charAt(0).toUpperCase() + names[0].slice(1) + ' has'
      : names.join(', ') + ' have';
    if (!window.confirm(what + UNSAVED_WHAT + '\n\nReplace ' + (names.length === 1 ? 'it' : 'them') +
                        ' with the file\'s version?')) {
      setStatus('Load cancelled — nothing was changed');
      return;
    }
  }

  // A file with patterns or sounds brings its own sound pool (or borrows the
  // Rytm's, below), so the current one goes; a kit, settings or global file
  // leaves it alone.  The old pool is put back if the file turns out to hold
  // nothing usable.
  const P = S.pattern, R = S.requests;
  const oldPool = (kinds.has('pattern') || kinds.has('sound')) ? {
    pool: new Map(P.soundPool), syx: new Map(P.soundPoolSyx),
    pending: new Set(R.pendingSounds), savePending: R.savePending,
  } : null;
  if (oldPool) {
    P.soundPool.clear();
    P.soundPoolSyx.clear();
    R.pendingSounds.clear();
    R.savePending = false;
  }

  const got = new Set();   // kinds accepted from this file
  fileKit = null;
  for (const f of frames) {
    if (!f.kind) continue;
    const kind = handleSysex(f.syx, /*fromFile=*/true);
    if (kind) got.add(kind);
  }
  if (got.size === 0) {
    // Every dump was rejected; the log has the reason for each.
    if (oldPool) {
      oldPool.pool.forEach((v, k) => P.soundPool.set(k, v));
      oldPool.syx.forEach((v, k) => P.soundPoolSyx.set(k, v));
      oldPool.pending.forEach((k) => R.pendingSounds.add(k));
      R.savePending = oldPool.savePending;
    }
    fileKit = null;
    setStatus('Nothing was loaded: the file\'s Analog Rytm data was rejected (see the log)', 'err');
    return;
  }
  if (fileKit) {
    // With stored patterns and no workbuffer pattern in the file, the kit is
    // theirs; otherwise it is the open pattern's, as before.
    const fk = fileKit;
    fileKit = null;
    const toSlots = got.has('bankPattern') && !got.has('pattern') && AR.bank && AR.bank.kitFromFile(fk.raw, fk.syx);
    if (!toSlots) {
      AR.loadKit(fk.raw, fk.syx);
      if (S.pattern.raw) renderGrid(S.pattern.raw, S.ui.stepPage);
    }
  }
  if (got.has('sound') && S.pattern.raw) {
    // One refresh for all the file's sounds (sound-lock machine names)
    renderGrid(S.pattern.raw, S.ui.stepPage);
  }
  // A pattern-only file borrows the connected Rytm's sound pool so sound
  // locks still resolve.  A bundle with its own sounds is kept as-is.
  // Stored patterns from the file went into the bank browser; open the
  // first one unless the file also had a workbuffer pattern.
  if (got.has('bankPattern') && AR.bank) AR.bank.afterFileLoad(!got.has('pattern'));
  if ((got.has('pattern') || got.has('bankPattern')) && !got.has('sound') && S.midi.output) {
    requestAllSoundPool();
  }
  if (got.size > 0) AR.saveSession();
}
AR.loadSyxBytes = loadSyxBytes;

function doSaveBundle() {
  if (!S.pattern.raw || !S.pattern.syxMeta) return;
  const parts = [];
  // Pattern
  parts.push(buildSysexMessage(S.pattern.raw, S.pattern.syxMeta));
  // Kit
  if (S.pattern.kitSyx) parts.push(S.pattern.kitSyx);
  // Sound pool
  for (let i = 0; i < 128; i++) {
    if (S.pattern.soundPoolSyx.has(i)) parts.push(S.pattern.soundPoolSyx.get(i));
  }

  const totalLen = parts.reduce((sum, p) => sum + p.length, 0);
  const bundle = new Uint8Array(totalLen);
  let off = 0;
  for (const p of parts) { bundle.set(p, off); off += p.length; }

  const blob = new Blob([bundle], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const patInfo = U.metaEl.querySelector('span');
  const name = patInfo ? patInfo.textContent.replace(/\s+/g, '_') : 'pattern';
  a.href = url;
  a.download = name + '.syx';
  a.click();
  URL.revokeObjectURL(url);
  AR.markSafe(S.pattern.raw);          // the file has these edits now
  AR.saveSessionDebounced();
  setStatus('Saved ' + parts.length + ' sysex messages', 'ok');
}

function requestSoundPoolSlots(slots) {
  if (!S.midi.output) return;
  for (const nr of slots) {
    if (S.pattern.soundPool.has(nr)) continue;
    S.requests.pendingSounds.add(nr);
    const req = new Uint8Array([
      SYSEX_START, 0x00, AR_ELEKTRON_MFR_1, AR_ELEKTRON_MFR_2, AR_PRODUCT_ID,
      0x00, AR_SYSEX_REQUEST_ID_SOUND, 0x01, 0x01, nr & 0x7F,
      0x00, 0x00, 0x00, 0x05, SYSEX_END
    ]);
    S.midi.output.send(req);
  }
}

// ─── Send pattern to AR workbuffer ──────────────────────────────────────

function sendPatternToAR() {
  if (!S.midi.output || !S.pattern.raw || !S.pattern.syxMeta) return;
  // Force workbuffer dump ID regardless of how pattern was loaded
  const meta = Object.assign({}, S.pattern.syxMeta, {
    dumpId: AR_SYSEX_DUMPX_ID_PATTERN
  });
  const syx = buildSysexMessage(S.pattern.raw, meta);
  S.midi.output.send(syx);
  AR.markSafe(S.pattern.raw);          // the Rytm has these edits now
  AR.saveSessionDebounced();
  setStatus('Pattern sent to workbuffer (' + syx.length + ' bytes)', 'ok');
}

// ─── Init: wire up event listeners ───────────────────────────────────────

AR.midiInit = function() {
  // Browser compatibility check — Web MIDI is Chromium-only (Chrome, Edge,
  // Brave, Opera, Arc). Firefox and Safari have no Web MIDI at all.
  if (!navigator.requestMIDIAccess) {
    const warn = document.getElementById('browser-warn');
    if (warn) {
      warn.innerHTML =
        '<b>This browser does not support Web MIDI.</b> ' +
        'You can still load and edit <code>.syx</code> files, but talking to ' +
        'an Analog Rytm requires a Chromium-based browser ' +
        '(Chrome, Edge, Brave, Opera, or Arc).';
      warn.hidden = false;
    }
    U.btnConnect.disabled = true;
    U.btnConnect.title = 'Web MIDI not supported in this browser';
    setStatus('Web MIDI not supported — load a .syx file to edit offline');
  }

  U.btnConnect.addEventListener('click', (e) => { e.stopPropagation(); onConnectClick(); });
  U.btnRefresh.addEventListener('click', requestPattern);
  U.btnNew.addEventListener('click', () => {
    if (U.btnNew.textContent === 'Restore') {
      if (AR.loadSession()) {
        setStatus('Pattern restored', 'ok');
      }
      U.btnNew.textContent = 'New';
      return;
    }
    AR.newPattern();
    if (AR.hasSavedSession()) {
      U.btnNew.textContent = 'Restore';
    }
  });
  U.btnLoadSyx.addEventListener('click', () => U.syxFileIn.click());

  U.syxFileIn.addEventListener('change', () => {
    const file = U.syxFileIn.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadSyxBytes(new Uint8Array(reader.result));
    reader.readAsArrayBuffer(file);
    U.syxFileIn.value = '';
  });

  U.btnSaveSyx.addEventListener('click', () => {
    if (!S.pattern.raw || !S.pattern.syxMeta) return;
    if (S.midi.output) {
      const allSlots = new Set();
      for (let i = 0; i < 128; i++) allSlots.add(i);
      const needed = [...allSlots].filter(s => !S.pattern.soundPool.has(s));
      if (needed.length > 0) {
        S.requests.savePending = true;
        setStatus('Requesting sound pool (' + needed.length + ' sounds)…');
        requestSoundPoolSlots(new Set(needed));
        setTimeout(() => {
          if (S.requests.savePending) { S.requests.savePending = false; doSaveBundle(); }
        }, 10000);
        return;
      }
    }
    doSaveBundle();
  });

  U.btnSend.addEventListener('click', sendPatternToAR);

  U.btnPage0.addEventListener('click', () => {
    S.ui.stepPage = 0;
    U.btnPage0.classList.add('active');
    U.btnPage1.classList.remove('active');
    if (S.pattern.raw) renderGrid(S.pattern.raw, S.ui.stepPage);
  });

  U.btnPage1.addEventListener('click', () => {
    S.ui.stepPage = 1;
    U.btnPage1.classList.add('active');
    U.btnPage0.classList.remove('active');
    if (S.pattern.raw) renderGrid(S.pattern.raw, S.ui.stepPage);
  });

  trySilentReconnect();
};
