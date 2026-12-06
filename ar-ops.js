// ─── Pattern operations ──────────────────────────────────────────────────────
// Semantic editing of a raw FW1.70 pattern buffer (Uint8Array, 13101 bytes).
// Every function takes the buffer explicitly, so the same code edits the open
// pattern, a bank slot that is not open, or a scratch copy.
//
//   Primitives (AR.ops.*)  0-based track (0–12) and step (0–63) indices.
//   JSON ops (AR.ops.apply, AR.applyOps)  the vocabulary for batch edits and
//     the Claude adapter: tracks by name ("CH") or number 1–13, steps 1–64,
//     parameters by name ("FLTR.FRQ"), conditions by name ("1:2").  Applied
//     as a transaction on a copy — by default all ops succeed or nothing is
//     written.  See OPS_HELP below for the full list.
//   diff / replay  turn "what changed between two versions of a pattern" into
//     edits that can be re-applied to other patterns (linked bank edits).
//     Edits are by meaning (track/step/parameter), never by byte offset: the
//     same lock lives in a different plock slot in every pattern.
//
// Step data that belongs to the position, not the trig: the SWING flag is
// the pattern's swing mask (which steps swing), so moving or clearing a trig
// leaves it where it is.
//
// Depends on: ar-state.js, ar-constants.js, ar-sysex.js (get/setTrigFlags)

(function () {
  'use strict';

  const S = AR.state;
  const NO = PLOCK_NO_VALUE;
  const POSITION_FLAGS = AR_TRIG_SWING;
  const SYN_SMP_SW = AR_TRIG_SYN_PL_SW | AR_TRIG_SMP_PL_SW;
  const SYN_SMP_EN = AR_TRIG_SYN_PL_EN | AR_TRIG_SMP_PL_EN;

  const tb       = (t) => 4 + t * AR_TRACK_V5_SZ;
  const slotBase = (i) => PLOCK_SEQS_BASE + i * PLOCK_SEQ_SZ;
  const clamp    = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ─── Trig flags ─────────────────────────────────────────────────────────
  function trigBits(raw, t) { const b = tb(t) + TRIG_BITS_OFFSET; return raw.subarray(b, b + 112); }
  function getFlags(raw, t, s)    { return getTrigFlags(trigBits(raw, t), s); }
  function setFlags(raw, t, s, f) { setTrigFlags(trigBits(raw, t), s, f & 0x3FFF); }
  function isOn(raw, t, s)        { return (getFlags(raw, t, s) & AR_TRIG_ENABLE) !== 0; }

  // Turn a trig on the way a click in the grid does: an untouched step takes
  // the track's default trig flags; a step that still carries flags keeps them.
  function setTrigOn(raw, t, s, on) {
    const f = getFlags(raw, t, s);
    if (!on) { setFlags(raw, t, s, f & ~AR_TRIG_ENABLE); return; }
    if (f & AR_TRIG_ENABLE) return;
    let nf;
    if ((f & ~POSITION_FLAGS) === 0) {
      nf = f | readU16BE(raw, tb(t) + DEFAULT_TRIG_FLAGS_OFFSET) | AR_TRIG_ENABLE;
    } else {
      nf = f | AR_TRIG_ENABLE;
      if ((nf & SYN_SMP_SW) === 0) nf = (nf | SYN_SMP_SW) & ~SYN_SMP_EN;
    }
    setFlags(raw, t, s, nf);
  }

  // ─── Per-step bytes ─────────────────────────────────────────────────────
  // Value bits of each per-step byte; the rest of note / µT / retrig bytes
  // carry trig-condition bits and must survive a value write.
  const STEP_FIELDS = {
    note:           { off: NOTE_OFFSET,          mask: NOTE_VALUE_MASK },
    velocity:       { off: VELOCITY_OFFSET,      mask: 0xFF },
    length:         { off: NOTE_LEN_OFFSET,      mask: 0xFF },
    micro:          { off: MICRO_TIMING_OFFSET,  mask: UTIME_VALUE_MASK },
    retrigLength:   { off: RETRIG_LENGTH_OFFSET, mask: RETRIG_LEN_VALUE_MASK },
    retrigRate:     { off: RETRIG_RATE_OFFSET,   mask: RETRIG_RATE_MASK },
    retrigVelocity: { off: RETRIG_VELO_OFFSET,   mask: 0xFF },
    soundLock:      { off: SOUND_LOCK_OFFSET,    mask: 0xFF },
  };
  const FIELD_NAMES  = Object.keys(STEP_FIELDS);
  const STEP_OFFSETS = FIELD_NAMES.map(k => STEP_FIELDS[k].off);

  function getField(raw, t, s, name) {
    const F = STEP_FIELDS[name];
    return raw[tb(t) + F.off + s] & F.mask;
  }
  function setField(raw, t, s, name, v) {
    const F = STEP_FIELDS[name];
    const o = tb(t) + F.off + s;
    raw[o] = (raw[o] & ~F.mask & 0xFF) | (v & F.mask);
  }

  // The AR's empty-step defaults: no note / velocity / length lock, µT 0,
  // retrig length 0x2E and rate 1/16, no retrig velocity offset, no sound lock,
  // trig condition 127 (none, in the top bits of note / µT / retrig bytes).
  function resetStepBytesAt(raw, base, s) {
    raw[base + NOTE_OFFSET          + s] = NOTE_CONDITION_BIT | NOTE_UNLOCKED;  // 0xFF
    raw[base + VELOCITY_OFFSET      + s] = NO;
    raw[base + NOTE_LEN_OFFSET      + s] = NO;
    raw[base + MICRO_TIMING_OFFSET  + s] = 0xC0;
    raw[base + RETRIG_LENGTH_OFFSET + s] = 0xAE;
    raw[base + RETRIG_RATE_OFFSET   + s] = 0xE9;
    raw[base + RETRIG_VELO_OFFSET   + s] = 0x00;
    raw[base + SOUND_LOCK_OFFSET    + s] = SOUND_LOCK_NONE;
  }
  function resetStepBytes(raw, t, s) { resetStepBytesAt(raw, tb(t), s); }

  function getCondition(raw, t, s)    { return readTrigCondition(raw, tb(t), s); }
  function setCondition(raw, t, s, v) { writeTrigCondition(raw, tb(t), s, v); }

  // ─── Parameter locks ────────────────────────────────────────────────────
  // 72 slots of { type, track, value[64] }.  A fine companion (type = track =
  // 0x80) must sit in the slot right after its coarse slot.  See the plock
  // notes in ar-constants.js.
  function findLockSlot(raw, t, pt) {
    for (let i = 0; i < NUM_PLOCK_SEQS; i++) {
      const b = slotBase(i);
      if (raw[b] === pt && raw[b + 1] === t) return i;
    }
    return -1;
  }
  function slotFree(raw, i)  { return i < NUM_PLOCK_SEQS && raw[slotBase(i)] === PLOCK_TYPE_UNUSED; }
  function hasFine(raw, i) {
    if (i + 1 >= NUM_PLOCK_SEQS) return false;
    const b = slotBase(i + 1);
    return raw[b] === PLOCK_FINE_FLAG && raw[b + 1] === PLOCK_FINE_FLAG;
  }
  function slotEmpty(raw, i) {
    const b = slotBase(i);
    for (let s = 0; s < AR_NUM_STEPS; s++) if (raw[b + 2 + s] !== NO) return false;
    return true;
  }
  function initSlot(raw, i, type, track) {
    const b = slotBase(i);
    raw[b] = type; raw[b + 1] = track;
    for (let s = 0; s < AR_NUM_STEPS; s++) raw[b + 2 + s] = NO;
  }
  function freeSlot(raw, i) {
    const b = slotBase(i);
    raw[b] = PLOCK_TYPE_UNUSED; raw[b + 1] = PLOCK_TYPE_UNUSED;
  }
  // First run of n adjacent free slots, or -1.
  function allocSlots(raw, n) {
    for (let i = 0; i + n <= NUM_PLOCK_SEQS; i++) {
      let ok = true;
      for (let k = 0; k < n; k++) if (!slotFree(raw, i + k)) { ok = false; break; }
      if (ok) return i;
    }
    return -1;
  }
  function usedSlots(raw) {
    let n = 0;
    for (let i = 0; i < NUM_PLOCK_SEQS; i++) if (!slotFree(raw, i)) n++;
    return n;
  }

  // { value, fine } of the lock on (t, s, pt), or null.  fine is null when absent.
  function getLock(raw, t, s, pt) {
    const i = findLockSlot(raw, t, pt);
    if (i < 0) return null;
    const v = raw[slotBase(i) + 2 + s];
    if (v === NO) return null;
    const f = hasFine(raw, i) ? raw[slotBase(i + 1) + 2 + s] : NO;
    return { value: v, fine: f === NO ? null : f };
  }

  // All locks on one step: [{ pt, value, fine }].
  function locksAt(raw, t, s) {
    const out = [];
    for (let i = 0; i < NUM_PLOCK_SEQS; i++) {
      const b = slotBase(i);
      const pt = raw[b];
      if (raw[b + 1] !== t || pt === PLOCK_TYPE_UNUSED || pt === PLOCK_FINE_FLAG) continue;
      const v = raw[b + 2 + s];
      if (v === NO) continue;
      const f = hasFine(raw, i) ? raw[slotBase(i + 1) + 2 + s] : NO;
      out.push({ pt, value: v, fine: f === NO ? null : f });
    }
    return out;
  }

  // Lock parameter pt on step s to value (0–127).  fine: undefined = leave the
  // fine value alone, null = clear it, 0–127 = set it.  A fine value needs its
  // companion right after the coarse slot; if that slot is taken the lock is
  // moved to two adjacent free slots.  Returns null, or an error message
  // (buffer unchanged) when the 72 slots can't hold it.
  function setLock(raw, t, s, pt, value, fine) {
    value = clamp(value | 0, 0, 127);
    const wantFine = fine !== undefined && fine !== null;
    let i = findLockSlot(raw, t, pt);
    if (i < 0) {
      i = allocSlots(raw, wantFine ? 2 : 1);
      if (i < 0) return wantFine
        ? 'no room for this lock: needs two adjacent free lock slots (' + usedSlots(raw) + ' of 72 used)'
        : 'no free lock slots (all 72 in use)';
      initSlot(raw, i, pt, t);
      if (wantFine) initSlot(raw, i + 1, PLOCK_FINE_FLAG, PLOCK_FINE_FLAG);
    } else if (wantFine && !hasFine(raw, i)) {
      if (slotFree(raw, i + 1)) {
        initSlot(raw, i + 1, PLOCK_FINE_FLAG, PLOCK_FINE_FLAG);
      } else {
        const j = allocSlots(raw, 2);
        if (j < 0) return 'no room for the fine part of this lock: needs two adjacent free lock slots';
        raw.copyWithin(slotBase(j), slotBase(i), slotBase(i) + PLOCK_SEQ_SZ);
        freeSlot(raw, i);
        initSlot(raw, j + 1, PLOCK_FINE_FLAG, PLOCK_FINE_FLAG);
        i = j;
      }
    }
    raw[slotBase(i) + 2 + s] = value;
    if (fine !== undefined) setFineAt(raw, i, s, fine);
    return null;
  }

  // Set or clear (null) the fine value of an existing lock at slot i.
  function setFineAt(raw, i, s, fine) {
    if (fine === null) {
      if (!hasFine(raw, i)) return;
      raw[slotBase(i + 1) + 2 + s] = NO;
      if (slotEmpty(raw, i + 1)) freeSlot(raw, i + 1);
      return;
    }
    if (hasFine(raw, i)) raw[slotBase(i + 1) + 2 + s] = clamp(fine | 0, 0, 127);
  }

  // Fine value only, for a lock whose coarse value is already set.
  function setFine(raw, t, s, pt, fine) {
    const i = findLockSlot(raw, t, pt);
    if (i < 0 || raw[slotBase(i) + 2 + s] === NO) return fine === null ? null : 'no coarse lock to add a fine value to';
    if (fine === null) { setFineAt(raw, i, s, null); return null; }
    return setLock(raw, t, s, pt, raw[slotBase(i) + 2 + s], fine);
  }

  // Remove the lock (coarse + fine); frees slots that end up empty.
  function clearLock(raw, t, s, pt) {
    const i = findLockSlot(raw, t, pt);
    if (i < 0) return;
    raw[slotBase(i) + 2 + s] = NO;
    if (hasFine(raw, i)) {
      raw[slotBase(i + 1) + 2 + s] = NO;
      if (slotEmpty(raw, i + 1)) freeSlot(raw, i + 1);
    }
    if (slotEmpty(raw, i)) {
      if (hasFine(raw, i)) freeSlot(raw, i + 1);
      freeSlot(raw, i);
    }
  }
  function clearLocksAt(raw, t, s) {
    for (const L of locksAt(raw, t, s)) clearLock(raw, t, s, L.pt);
  }

  // ─── Whole steps ────────────────────────────────────────────────────────
  function occupied(raw, t, s) { return isOn(raw, t, s) || locksAt(raw, t, s).length > 0; }

  // Anything on the step besides its swing mark: a trig or other trig flags,
  // parameter locks, or step data that is not at its empty-step default.
  function holdsData(raw, t, s) {
    if ((getFlags(raw, t, s) & ~POSITION_FLAGS) !== 0 || locksAt(raw, t, s).length > 0) return true;
    const empty = new Uint8Array(AR_TRACK_V5_SZ);
    resetStepBytesAt(empty, 0, s);
    const b = tb(t);
    return STEP_OFFSETS.some(o => raw[b + o + s] !== empty[o + s]);
  }

  function readStep(raw, t, s) {
    const b = tb(t);
    return { flags: getFlags(raw, t, s), bytes: STEP_OFFSETS.map(o => raw[b + o + s]), locks: locksAt(raw, t, s) };
  }
  // Write a step snapshot over an empty step (clearStep first).  Keeps the
  // position's own swing bit.  Returns null or an error message.
  function writeStep(raw, t, s, d) {
    const b = tb(t);
    const keep = getFlags(raw, t, s) & POSITION_FLAGS;
    setFlags(raw, t, s, (d.flags & ~POSITION_FLAGS) | keep);
    STEP_OFFSETS.forEach((o, k) => { raw[b + o + s] = d.bytes[k]; });
    for (const L of d.locks) {
      const err = setLock(raw, t, s, L.pt, L.value, L.fine);
      if (err) return err;
    }
    return null;
  }
  // Remove the trig and everything on the step (keeps the swing-mask bit).
  function clearStep(raw, t, s) {
    setFlags(raw, t, s, getFlags(raw, t, s) & POSITION_FLAGS);
    resetStepBytes(raw, t, s);
    clearLocksAt(raw, t, s);
  }

  const OK = { status: 'ok' };
  const skip = (m) => ({ status: 'skipped', message: m });
  const fail = (m) => ({ status: 'error', message: m });

  // Move a trig with all its step data and locks.
  function moveStep(raw, t, from, to, overwrite) {
    if (from === to) return OK;
    if (!occupied(raw, t, from)) return skip('no trig on step ' + (from + 1));
    if (occupied(raw, t, to) && !overwrite) return skip('step ' + (to + 1) + ' already has a trig');
    const d = readStep(raw, t, from);
    clearStep(raw, t, to);
    clearStep(raw, t, from);
    const err = writeStep(raw, t, to, d);
    return err ? fail(err) : OK;
  }

  function copyStep(raw, t, from, toTrack, to, overwrite) {
    if ((t === 12) !== (toTrack === 12)) return fail('the FX track and drum tracks have different parameters');
    if (t === toTrack && from === to) return OK;
    if (!occupied(raw, t, from)) return skip('no trig on step ' + (from + 1));
    if (occupied(raw, toTrack, to) && !overwrite) return skip('step ' + (to + 1) + ' already has a trig');
    const d = readStep(raw, t, from);
    clearStep(raw, toTrack, to);
    const err = writeStep(raw, toTrack, to, d);
    return err ? fail(err) : OK;
  }

  // ─── Names ──────────────────────────────────────────────────────────────
  const SEC_ALIASES = { FLT: 'FLTR', FILTER: 'FLTR', SMP: 'SMPL', SAMPLE: 'SMPL', SYN: 'SRC', SYNTH: 'SRC',
                        DEL: 'DELAY', REV: 'REVERB', DIS: 'DIST', CMP: 'COMP', FXLFO: 'FX_LFO', 'FX-LFO': 'FX_LFO' };

  function resolveTrack(x) {
    if (typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= AR_NUM_TRACKS) return x - 1;
    if (typeof x === 'string') {
      const i = TRACK_NAMES.indexOf(x.trim().toUpperCase());
      if (i >= 0) return i;
      if (/^\d+$/.test(x.trim())) return resolveTrack(parseInt(x, 10));
    }
    throw new Error('unknown track ' + JSON.stringify(x) + ' (use ' + TRACK_NAMES.join('/') + ' or 1–13)');
  }
  function resolveStep(x, what) {
    const n = typeof x === 'string' ? parseInt(x, 10) : x;
    if (Number.isInteger(n) && n >= 1 && n <= AR_NUM_STEPS) return n - 1;
    throw new Error((what || 'step') + ' must be 1–64, got ' + JSON.stringify(x));
  }

  function machineOf(kit, t) {
    if (!kit || t >= 12) return null;
    const off = KIT_TRACKS_BASE + t * AR_SOUND_V5_SZ + MACHINE_TYPE_OFFSET;
    const m = kit[off];
    return (m !== undefined && m < MACHINES.length) ? m : null;
  }

  // Canonical lock name: "SEC.LBL", with SRC params as SRC.P1–P8 so the name
  // means the same in every pattern whatever machine the kit has.
  function paramName(t, pt) {
    if (t === 12) { const I = FX_PLOCK_INFO[pt]; return I ? I.sec + '.' + I.lbl : 'FX#' + pt; }
    if (pt <= 7) return 'SRC.P' + (pt + 1);
    const I = PLOCK_INFO[pt];
    return I ? I.sec + '.' + I.lbl : '#' + pt;
  }

  // Accepts a plock type number, "SEC.LBL" (sections SRC SMPL FLTR AMP LFO, or
  // DELAY REVERB DIST COMP FX_LFO on the FX track; common aliases allowed), or
  // "SRC.<machine param>" when the track's machine is known from the kit.
  function resolveParam(t, x, kit) {
    if (typeof x === 'number') {
      const table = t === 12 ? FX_PLOCK_INFO : PLOCK_INFO;
      if (table[x] || (t < 12 && x >= 0 && x <= 7)) return x;
      throw new Error('unknown parameter type ' + x + ' for ' + TRACK_NAMES[t]);
    }
    const m = /^\s*([A-Za-z_-]+)\s*[.:]\s*([A-Za-z0-9#]+)\s*$/.exec(String(x));
    if (!m) throw new Error('parameter must look like "FLTR.FRQ", got ' + JSON.stringify(x));
    let sec = m[1].toUpperCase(); const lbl = m[2].toUpperCase();
    sec = SEC_ALIASES[sec] || sec;
    if (t === 12) {
      for (const k of Object.keys(FX_PLOCK_INFO)) {
        const I = FX_PLOCK_INFO[k];
        if (I.sec === sec && I.lbl === lbl) return +k;
      }
      throw new Error('unknown FX parameter ' + sec + '.' + lbl);
    }
    if (sec === 'SRC') {
      const p = /^P([1-8])$/.exec(lbl);
      if (p) return +p[1] - 1;
      const mt = machineOf(kit, t);
      if (mt !== null) {
        const i = MACHINES[mt].params.findIndex(n => n && n.toUpperCase() === lbl);
        if (i >= 0) return i;
      }
      throw new Error('unknown SRC parameter ' + lbl + ' (use SRC.P1–P8' + (mt !== null ? ' or ' + MACHINES[mt].params.filter(n => n && n !== '-').join('/') : '') + ')');
    }
    for (const k of Object.keys(PLOCK_INFO)) {
      const I = PLOCK_INFO[k];
      if (I.sec === sec && I.lbl === lbl) return +k;
    }
    throw new Error('unknown parameter ' + sec + '.' + lbl);
  }

  function resolveCondition(x) {
    if (x === null || x === undefined || x === 'none' || x === 'NONE') return TRIG_CONDITION_NONE;
    if (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < TRIG_COND_NAMES.length) return x;
    const i = TRIG_COND_NAMES.indexOf(String(x).trim().toUpperCase());
    if (i >= 0) return i;
    throw new Error('unknown trig condition ' + JSON.stringify(x) + ' (e.g. "1:2", "50%", "FILL", "!PRE", null)');
  }
  function conditionName(v) { return v === TRIG_CONDITION_NONE ? null : (TRIG_COND_NAMES[v] || ('?' + v)); }

  function resolveIndex(x, labels, what) {
    if (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < labels.length) return x;
    const i = labels.indexOf(String(x).trim());
    if (i >= 0) return i;
    throw new Error('unknown ' + what + ' ' + JSON.stringify(x) + ' (one of ' + labels.join(' ') + ')');
  }

  function intIn(x, lo, hi, what) {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < lo || x > hi) {
      throw new Error(what + ' must be an integer ' + lo + '–' + hi + ', got ' + JSON.stringify(x));
    }
    return x;
  }

  // ─── JSON ops ───────────────────────────────────────────────────────────
  const OPS_HELP = {
    trig:      '{op:"trig", track, step, on?, accent?, mute?, swing?, slide?, retrig?}  on:true uses the track\'s default trig flags',
    clear:     '{op:"clear", track, step}  remove the trig and all its step data and locks',
    move:      '{op:"move", track, from, to | by, overwrite?}  move a trig with all its data; the swing mask stays per step',
    copy:      '{op:"copy", track, from, to, toTrack?, overwrite?}',
    lock:      '{op:"lock", track, step, param:"FLTR.FRQ", value:0–127|null, fine?:0–127|null}',
    cond:      '{op:"cond", track, step, value:"1:2"|"50%"|"FILL"|null}',
    micro:     '{op:"micro", track, step, value:-23–23}  1 unit = 1/24 step',
    note:      '{op:"note", track, step, value:0–126|null}  MIDI note lock; null = track default',
    velocity:  '{op:"velocity", track, step, value:1–127|null}',
    length:    '{op:"length", track, step, value:0–127|null}  note-length code, 127 = ∞',
    retrig:    '{op:"retrig", track, step, rate?:"1/16"|0–16, length?:0–127, velocity?:-128–127}  (turn retrig on with op:"trig")',
    soundLock: '{op:"soundLock", track, step, value:1–128|null}',
    track:     '{op:"track", track, steps?:1–64, speed?:"1x", note?, velocity?, length?, probability?:0–100}',
    pattern:   '{op:"pattern", bpm?:30–300, swing?:50–80}',
  };

  const FLAG_KEYS = { accent: AR_TRIG_ACCENT, mute: AR_TRIG_MUTE, swing: AR_TRIG_SWING, slide: AR_TRIG_SLIDE, retrig: AR_TRIG_RETRIG };

  function applyOne(raw, op, ctx) {
    if (!op || typeof op !== 'object') return fail('op must be an object');
    const kind = op.op;
    if (!OPS_HELP[kind]) return fail('unknown op ' + JSON.stringify(kind) + '; known: ' + Object.keys(OPS_HELP).join(', '));

    if (kind === 'pattern') {
      if (op.bpm !== undefined) {
        if (typeof op.bpm !== 'number' || op.bpm < 30 || op.bpm > 300) throw new Error('bpm must be 30–300');
        writeU16BE(raw, BPM_MSB_OFFSET, Math.round(op.bpm * 120));
      }
      if (op.swing !== undefined) raw[SWING_AMOUNT_OFFSET] = intIn(op.swing, 50, 80, 'swing') - 50;
      return OK;
    }

    const t = resolveTrack(op.track);
    const base = tb(t);

    if (kind === 'track') {
      if (op.steps !== undefined)       raw[base + NUM_STEPS_OFFSET] = intIn(op.steps, 1, 64, 'steps');
      if (op.speed !== undefined) {
        const i = resolveIndex(op.speed, TRACK_SPEED_LABELS, 'speed');
        raw[base + TRACK_SPEED_OFFSET] = (raw[base + TRACK_SPEED_OFFSET] & SPEED_FLAGS_MASK) | i;
      }
      if (op.note !== undefined)        raw[base + DEFAULT_NOTE_OFFSET]     = intIn(op.note, 0, 127, 'note');
      if (op.velocity !== undefined)    raw[base + DEFAULT_VELOCITY_OFFSET] = intIn(op.velocity, 1, 127, 'velocity');
      if (op.length !== undefined)      raw[base + DEFAULT_NOTE_LEN_OFFSET] = intIn(op.length, 0, 127, 'length');
      if (op.probability !== undefined) raw[base + TRIG_PROBABILITY_OFFSET] = intIn(op.probability, 0, 100, 'probability');
      return OK;
    }

    if (kind === 'move') {
      const from = resolveStep(op.from, 'from');
      const to = op.by !== undefined ? from + intIn(op.by, -63, 63, 'by') : resolveStep(op.to, 'to');
      if (to < 0 || to >= AR_NUM_STEPS) return skip('step ' + (from + 1) + ' moved by ' + op.by + ' is outside 1–64');
      return moveStep(raw, t, from, to, !!op.overwrite);
    }
    if (kind === 'copy') {
      const toTrack = op.toTrack !== undefined ? resolveTrack(op.toTrack) : t;
      return copyStep(raw, t, resolveStep(op.from, 'from'), toTrack, resolveStep(op.to, 'to'), !!op.overwrite);
    }

    const s = resolveStep(op.step);
    const noTrig = isOn(raw, t, s) ? '' : 'no trig on step ' + (s + 1) + ' — the value is stored but only plays with a trig there';

    switch (kind) {
      case 'trig': {
        if (op.on !== undefined) setTrigOn(raw, t, s, !!op.on);
        for (const k of Object.keys(FLAG_KEYS)) {
          if (op[k] === undefined) continue;
          const f = getFlags(raw, t, s);
          setFlags(raw, t, s, op[k] ? (f | FLAG_KEYS[k]) : (f & ~FLAG_KEYS[k]));
        }
        return OK;
      }
      case 'clear':
        if (!occupied(raw, t, s)) return skip('step ' + (s + 1) + ' is already empty');
        clearStep(raw, t, s);
        return OK;
      case 'lock': {
        const pt = resolveParam(t, op.param, ctx.kit);
        if (op.value === null) { clearLock(raw, t, s, pt); return OK; }
        const v = intIn(op.value, 0, 127, 'value');
        const fine = op.fine === undefined ? undefined : (op.fine === null ? null : intIn(op.fine, 0, 127, 'fine'));
        const err = setLock(raw, t, s, pt, v, fine);
        if (err) return fail(err);
        return noTrig ? { status: 'ok', message: noTrig } : OK;
      }
      case 'cond':
        setCondition(raw, t, s, resolveCondition(op.value));
        return noTrig ? { status: 'ok', message: noTrig } : OK;
      case 'micro': {
        const v = intIn(op.value, -23, 23, 'micro');
        setField(raw, t, s, 'micro', v & UTIME_VALUE_MASK);
        return OK;
      }
      case 'note':
        setField(raw, t, s, 'note', op.value === null ? NOTE_UNLOCKED : intIn(op.value, 0, 126, 'note'));
        return OK;
      case 'velocity':
        setField(raw, t, s, 'velocity', op.value === null ? NO : intIn(op.value, 1, 127, 'velocity'));
        return OK;
      case 'length':
        setField(raw, t, s, 'length', op.value === null ? NO : intIn(op.value, 0, 127, 'length'));
        return OK;
      case 'retrig':
        if (op.rate !== undefined)     setField(raw, t, s, 'retrigRate', resolveIndex(op.rate, RETRIG_RATE_LABELS, 'retrig rate'));
        if (op.length !== undefined)   setField(raw, t, s, 'retrigLength', intIn(op.length, 0, 127, 'retrig length'));
        if (op.velocity !== undefined) setField(raw, t, s, 'retrigVelocity', intIn(op.velocity, -128, 127, 'retrig velocity') & 0xFF);
        return OK;
      case 'soundLock':
        setField(raw, t, s, 'soundLock', op.value === null ? SOUND_LOCK_NONE : intIn(op.value, 1, 128, 'sound lock') - 1);
        return OK;
    }
    return fail('unhandled op ' + kind);
  }

  // Apply JSON ops to raw.  Each op runs on its own copy, so a failing op never
  // leaves half its changes behind.  opts.atomic (default true): any error
  // discards every op.  opts.dryRun: report only.  opts.kit: the pattern's kit
  // bytes, for machine-specific SRC parameter names.
  // Returns { ok, changed, results: [{ index, op, status, message? }] }.
  function apply(raw, ops, opts) {
    opts = opts || {};
    const atomic = opts.atomic !== false;
    if (!Array.isArray(ops)) ops = [ops];
    let work = raw.slice();
    const results = [];
    let failed = false;
    for (let i = 0; i < ops.length; i++) {
      const tmp = work.slice();
      let r;
      try { r = applyOne(tmp, ops[i], { kit: opts.kit || null }); }
      catch (e) { r = fail(e.message); }
      results.push(Object.assign({ index: i, op: ops[i] && ops[i].op }, r));
      if (r.status === 'error') failed = true;
      else work = tmp;
    }
    const ok = !failed;
    const keep = ok || !atomic;
    const changed = keep && !AR.history.sameBytes(work, raw);
    if (changed && !opts.dryRun) raw.set(work);
    return { ok, changed, results };
  }

  // ─── Semantic diff / replay ─────────────────────────────────────────────
  // Per-track setting bytes and pattern settings compared as absolute bytes.
  // The kit number is left out on purpose: a linked edit must not repoint
  // other patterns at a different kit.
  const TRACK_SETTING_OFFS = [DEFAULT_NOTE_OFFSET, DEFAULT_VELOCITY_OFFSET, DEFAULT_NOTE_LEN_OFFSET,
    DEFAULT_TRIG_FLAGS_OFFSET, DEFAULT_TRIG_FLAGS_OFFSET + 1, NUM_STEPS_OFFSET, TRACK_SPEED_OFFSET,
    TRIG_PROBABILITY_OFFSET];
  const META_OFFS = [];
  for (let o = MASTER_LENGTH_OFFSET; o <= BPM_LSB_OFFSET; o++) if (o !== KIT_NUMBER_OFFSET) META_OFFS.push(o);

  function lockMap(list) { const m = new Map(); for (const L of list) m.set(L.pt, L); return m; }

  // Edits that turn `before` into `after`, by meaning:
  //   { k:'flags', t, s, set, clear }   bits switched on / off
  //   { k:'field', t, s, f, v }          value bits of a per-step byte
  //   { k:'cond',  t, s, v }
  //   { k:'lock',  t, s, pt, value|null, fine|null }
  //   { k:'byte',  off, v }              track / pattern settings
  function diff(before, after) {
    const out = [];
    for (let t = 0; t < AR_NUM_TRACKS; t++) {
      const b = tb(t);
      for (let s = 0; s < AR_NUM_STEPS; s++) {
        const f0 = getFlags(before, t, s), f1 = getFlags(after, t, s);
        if (f0 !== f1) out.push({ k: 'flags', t, s, set: f1 & ~f0, clear: f0 & ~f1 });
        for (const name of FIELD_NAMES) {
          const v0 = getField(before, t, s, name), v1 = getField(after, t, s, name);
          if (v0 !== v1) out.push({ k: 'field', t, s, f: name, v: v1 });
        }
        const c0 = getCondition(before, t, s), c1 = getCondition(after, t, s);
        if (c0 !== c1) out.push({ k: 'cond', t, s, v: c1 });
      }
      for (const o of TRACK_SETTING_OFFS) {
        if (before[b + o] !== after[b + o]) out.push({ k: 'byte', off: b + o, v: after[b + o] });
      }
    }
    // Locks: compare per (track, step) through the slot tables of each side.
    if (!AR.history.sameBytes(before.subarray(PLOCK_SEQS_BASE, PLOCK_SEQS_BASE + NUM_PLOCK_SEQS * PLOCK_SEQ_SZ),
                              after.subarray(PLOCK_SEQS_BASE, PLOCK_SEQS_BASE + NUM_PLOCK_SEQS * PLOCK_SEQ_SZ))) {
      for (let t = 0; t < AR_NUM_TRACKS; t++) {
        for (let s = 0; s < AR_NUM_STEPS; s++) {
          const m0 = lockMap(locksAt(before, t, s)), m1 = lockMap(locksAt(after, t, s));
          for (const pt of new Set([...m0.keys(), ...m1.keys()])) {
            const a = m0.get(pt), c = m1.get(pt);
            if (!c) out.push({ k: 'lock', t, s, pt, value: null, fine: null });
            else if (!a || a.value !== c.value || a.fine !== c.fine) out.push({ k: 'lock', t, s, pt, value: c.value, fine: c.fine });
          }
        }
      }
    }
    for (const o of META_OFFS) if (before[o] !== after[o]) out.push({ k: 'byte', off: o, v: after[o] });
    return out;
  }

  // Apply diff() edits to another pattern.  Never fails as a whole: returns
  // { changed, notes: [...], errors: [...] } — e.g. a lock that can't fit.
  function replay(raw, edits) {
    const notes = [], errors = [];
    const before = raw.slice();
    for (const e of edits) {
      if (e.k === 'flags') {
        setFlags(raw, e.t, e.s, (getFlags(raw, e.t, e.s) | e.set) & ~e.clear);
      } else if (e.k === 'field') {
        setField(raw, e.t, e.s, e.f, e.v);
      } else if (e.k === 'cond') {
        setCondition(raw, e.t, e.s, e.v);
      } else if (e.k === 'lock') {
        if (e.value === null) { clearLock(raw, e.t, e.s, e.pt); continue; }
        const err = setLock(raw, e.t, e.s, e.pt, e.value, e.fine);
        if (err) errors.push(TRACK_NAMES[e.t] + ' step ' + (e.s + 1) + ' ' + paramName(e.t, e.pt) + ': ' + err);
        else if (!isOn(raw, e.t, e.s)) notes.push('no trig on ' + TRACK_NAMES[e.t] + ' step ' + (e.s + 1));
      } else if (e.k === 'byte') {
        raw[e.off] = e.v;
      }
    }
    return { changed: !AR.history.sameBytes(before, raw), notes: [...new Set(notes)], errors };
  }

  // ─── Readable view ──────────────────────────────────────────────────────
  // JSON description of a pattern for people and models: tracks, settings and
  // every step that has a trig or locks.  Steps are 1-based; values use the
  // same names the JSON ops accept, so a description can be edited and applied.
  function describe(raw, opts) {
    opts = opts || {};
    const kit = opts.kit || null;
    const bpmRaw = readU16BE(raw, BPM_MSB_OFFSET);
    const masterLen = readU16BE(raw, MASTER_LENGTH_OFFSET);
    const out = {
      name: opts.name || null,
      bpm: bpmRaw ? bpmRaw / 120 : null,
      swing: 50 + raw[SWING_AMOUNT_OFFSET],
      scaleMode: raw[SCALE_MODE_OFFSET] ? 'advanced' : 'normal',
      masterLength: masterLen === 1 ? 'inf' : (masterLen === 0 ? 1024 : masterLen),
      masterSpeed: TRACK_SPEED_LABELS[raw[MASTER_SPEED_OFFSET] & SPEED_VALUE_MASK],
      kitNumber: raw[KIT_NUMBER_OFFSET] === 0xFF ? null : raw[KIT_NUMBER_OFFSET] + 1,
      lockSlotsUsed: usedSlots(raw),
      tracks: [],
    };
    for (let t = 0; t < AR_NUM_TRACKS; t++) {
      const b = tb(t);
      const mt = machineOf(kit, t);
      const tr = {
        track: TRACK_NAMES[t], number: t + 1,
        machine: mt !== null ? MACHINES[mt].name : null,
        srcParams: mt !== null ? MACHINES[mt].params.map((n, i) => 'P' + (i + 1) + '=' + n) : undefined,
        steps: patternTrackSteps(raw, t),
        speed: TRACK_SPEED_LABELS[raw[b + TRACK_SPEED_OFFSET] & SPEED_VALUE_MASK],
        defaultNote: raw[b + DEFAULT_NOTE_OFFSET],
        defaultVelocity: raw[b + DEFAULT_VELOCITY_OFFSET],
        defaultLength: raw[b + DEFAULT_NOTE_LEN_OFFSET],
        probability: raw[b + TRIG_PROBABILITY_OFFSET],
        trigs: [],
      };
      for (let s = 0; s < AR_NUM_STEPS; s++) {
        const f = getFlags(raw, t, s);
        const locks = locksAt(raw, t, s);
        if (!(f & AR_TRIG_ENABLE) && !locks.length) continue;
        const st = { step: s + 1 };
        if (!(f & AR_TRIG_ENABLE)) st.on = false;
        else if ((f & SYN_SMP_SW) === 0) st.lockTrig = true;
        for (const k of Object.keys(FLAG_KEYS)) if (f & FLAG_KEYS[k]) st[k] = true;
        const cond = conditionName(getCondition(raw, t, s));
        if (cond) st.cond = cond;
        const mu = getField(raw, t, s, 'micro');
        if (mu) st.micro = (mu & UTIME_SIGN_BIT) ? mu - 64 : mu;
        const note = getField(raw, t, s, 'note');
        if (note !== NOTE_UNLOCKED) st.note = note;
        const vel = getField(raw, t, s, 'velocity');
        if (vel !== NO) st.velocity = vel;
        const len = getField(raw, t, s, 'length');
        if (len !== NO) st.length = len;
        if (f & AR_TRIG_RETRIG) {
          const rv = getField(raw, t, s, 'retrigVelocity');
          st.retrigSettings = {
            rate: RETRIG_RATE_LABELS[getField(raw, t, s, 'retrigRate')] || getField(raw, t, s, 'retrigRate'),
            length: getField(raw, t, s, 'retrigLength'),
            velocity: rv > 127 ? rv - 256 : rv,
          };
        }
        const sl = getField(raw, t, s, 'soundLock');
        if (sl !== SOUND_LOCK_NONE) st.soundLock = sl + 1;
        if (locks.length) {
          st.locks = {};
          for (const L of locks) st.locks[paramName(t, L.pt)] = L.fine === null ? L.value : { value: L.value, fine: L.fine };
        }
        tr.trigs.push(st);
      }
      out.tracks.push(tr);
    }
    return out;
  }

  AR.ops = {
    // primitives (0-based)
    getFlags, setFlags, isOn, setTrigOn, getField, setField, getCondition, setCondition,
    resetStepBytes, resetStepBytesAt, getLock, locksAt, setLock, setFine, clearLock, clearLocksAt,
    usedSlots, readStep, writeStep, clearStep, moveStep, copyStep, occupied, holdsData,
    // names
    resolveTrack, resolveStep, resolveParam, resolveCondition, paramName, conditionName, machineOf,
    // JSON ops, diff / replay, view
    OPS_HELP, apply, diff, replay, describe,
    // ops most recently applied to the open pattern by AR.applyOps — a linked
    // edit replays these instead of a diff (a move must stay a move).
    pending: null,
  };

  // Apply JSON ops to the open pattern: transaction, groove baselines kept in
  // step with any micro-timing the ops changed, one undo step, one redraw.
  // opts: { atomic, dryRun, refresh (default true), kit (bytes or null, for
  // "SRC.<machine param>" names; default: the kit shown in the editor) }.
  AR.applyOps = function (ops, opts) {
    opts = opts || {};
    if (!S.pattern.raw) return { ok: false, changed: false, results: [{ index: 0, status: 'error', message: 'no pattern loaded' }] };
    const before = S.pattern.raw.slice();
    const res = apply(S.pattern.raw, ops, { atomic: opts.atomic, dryRun: opts.dryRun,
                                            kit: opts.kit !== undefined ? opts.kit : S.pattern.kit });
    if (res.changed && !opts.dryRun) {
      if (AR.groove) {
        for (let t = 0; t < AR_NUM_TRACKS; t++) {
          for (let s = 0; s < AR_NUM_STEPS; s++) {
            if (getField(before, t, s, 'micro') !== getField(S.pattern.raw, t, s, 'micro')) AR.groove.syncStep(t, s);
          }
        }
      }
      AR.ops.pending = Array.isArray(ops) ? ops : [ops];
      if (opts.refresh !== false) AR.refreshAfterEdit();
    }
    return res;
  };
})();
