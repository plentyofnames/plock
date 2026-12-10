// ─── Groove / shuffle templates (swing trigs and auto micro-timing) ──────────
// Applies a per-track timing "feel".  Three families, all anchored to the pulse
// so they never re-meter:
//
//   SHAPES (Stolperbeats timings) — the first step of every period stays; the
//     others move by a fixed pattern of whole-number factors times one
//     continuous amount p (a fraction of a 16th step; + late, − early):
//                 offset_k = factors[k] · p        k = step mod period
//     The period is a beat (4 steps) or, for the Clave shapes, half a bar
//     (8 steps), counted from the bar's first step.  The eleven shapes are
//     Shake, Push, Trip A–D and Clave A–E, measured from the Stolperbeats
//     module's trigger outputs: every Timing × Shuffle setting of the module
//     is one of these shapes at one amount, kept here as a preset (S2 … S7;
//     Shuffle 1 is straight).
//
//     Amounts are shown as swing percentages, 50 + 50 · p: 50 % is straight,
//     and at N % a factor-1 step sits where N % swing puts an off-16th.  This
//     is the scale of the Rytm's own swing and of a sequencer's shuffle
//     setting, so the same shape at the same percentage is the same timing
//     on either.
//
//     Shake — listed as "Shuffle (Shake)": it is a sequencer's shuffle — and
//     Push have only the factors 0 and 1, which is what the Rytm's
//     own swing does: they are written as SWING TRIGS on the steps with
//     factor 1 (Shake: 2 and 4 of a beat, the Rytm's default; Push: 2, 3 and
//     4), and their amount is the pattern's swing, whole percents from 50 to
//     80, shared by every track.  No micro-timing is used, so it stays free.
//
//     Trip A–D and Clave A–E need different moves per step and are written as
//     MICRO-TIMING, with an amount per track.  It is stored in % of a step
//     (100 · p) and ends where the largest move reaches the µT ceiling, so a
//     shape is never bent by single steps being clamped.  The slider moves in
//     whole percents as shown; the presets are exact.  Choosing one takes
//     the track's swing trigs off: the shape is the whole timing, and the
//     pattern's swing must not be added to it.
//     The six tuplet shuffles of earlier versions were the Trip settings:
//     "x-x-x-x" = Trip C at 1/7, "x-x--x-x-" / "xx-xx" / "xx--xx" = Trip A at
//     1/9, 1/5, 1/3, "xx---x-x" = Trip B at 1/2, "xx----x-x" = Trip D at 1/9.
//
//   PULL TO ANCHORS    — move every trig toward (or away from, slider goes ±)
//     its nearest anchor by a fraction of the distance.  Anchors are either the
//     quarters or the 3:3:2 onsets.  At +100% a note lands on its anchor (far
//     ones clamp at the ±1-step ceiling, which is the natural cap).  Not to be
//     confused with the Push and Clave shapes above.
//
//   HUMANIZE           — seeded (deterministic) random jitter.
//
// Micro-timing feels use a non-cumulative baseline model: the manual
// micro-timing is snapshotted when a feel is first engaged; the written value is recomputed each change as
//   clamp(baseline + applied_offset, ±23) ,
// so the slider is continuous and reversible.  Trig-condition bits (7..6) are
// preserved — only the low 6 bits are touched.  Manual µT edits made while a
// feel is engaged must go through AR.groove.setStepMicro, which folds them into
// the baseline; otherwise the next recompute would overwrite them.
//
// The state (template, amount, baseline per track) travels with its pattern:
// in the undo history, in the saved session, and per entry in the bank
// working set (serialize / restore / reconcile below).
//
// Depends on: ar-state.js, ar-constants.js, ar-sysex.js

(function () {
  'use strict';

  const S = AR.state;
  const LIMIT = 23;          // device-displayed micro-timing range (±23 units)
  const UNITS_PER_STEP = 24; // micro-timing units per 16th step
  const HUMAN_PEAK = 10;     // ±units at 100% humanize

  // 3:3:2 clave (tresillo) onsets within a 16-step bar.
  const CLAVE_ANCHORS = [0, 3, 6, 8, 11, 14];

  // ─── Templates ────────────────────────────────────────────────────────────
  // The Stolperbeats shapes: f = factor per step of the period (4 or 8 steps),
  // presets = Shuffle setting → amount p as [numerator, denominator] of a 16th.
  // From the Stolperbeats Analyzer's stolperbeats_groove_shapes.json (measured
  // at the module's trigger outputs; the shapes reproduce all 28 Timing ×
  // Shuffle grids exactly).  pat = the Trip settings as tuplet patterns, the
  // names they had here before: n = length, 'x' = the slot a sixteenth lands on.
  const SHAPES = [
    // (Shake is shown as Shuffle, the name a sequencer has for it; the key stays.)
    { key: 'shake',  name: 'Shuffle (Shake)', f: [0, 1, 0, 1],
      presets: { 2: [1, 7], 3: [2, 9], 4: [1, 5], 5: [1, 6], 6: [1, 4], 7: [1, 3] } },
    { key: 'push',   name: 'Push',    f: [0, 1, 1, 1],
      presets: { 2: [1, 7], 3: [1, 9], 4: [1, 5], 5: [1, 6], 6: [1, 4], 7: [2, 9] } },
    { key: 'tripA',  name: 'Trip A',  f: [0, -1, 2, 1],
      presets: { 3: [1, 9], 4: [1, 5], 5: [1, 3] }, pat: { 3: 'x-x--x-x-', 4: 'xx-xx', 5: 'xx--xx' } },
    { key: 'tripB',  name: 'Trip B',  f: [0, -1, 1, 1],
      presets: { 6: [1, 2] }, pat: { 6: 'xx---x-x' } },
    { key: 'tripC',  name: 'Trip C',  f: [0, 1, 2, 3],
      presets: { 2: [1, 7] }, pat: { 2: 'x-x-x-x' } },
    { key: 'tripD',  name: 'Trip D',  f: [0, -5, 6, 5],
      presets: { 7: [1, 9] }, pat: { 7: 'xx----x-x' } },
    { key: 'claveA', name: 'Clave A', f: [0, 1, 2,  0, 1, 2,  0, 1], presets: { 2: [1, 7], 4: [1, 5] } },
    { key: 'claveB', name: 'Clave B', f: [0, 1, 4,  0, 1, 4,  0, 1], presets: { 3: [1, 9] } },
    { key: 'claveC', name: 'Clave C', f: [0, 2, 3,  0, 2, 3,  0, 2], presets: { 5: [1, 6] } },
    { key: 'claveD', name: 'Clave D', f: [0, 1, 4,  0, 1, 4,  0, 0], presets: { 6: [1, 8] } },
    { key: 'claveE', name: 'Clave E', f: [0, 2, 5,  0, 1, 5,  0, 1], presets: { 7: [1, 9] } },
  ];

  // "0 −1 2 1", and for the 8-step shapes "0 1 2 · 0 1 2 · 0 1" (3 + 3 + 2).
  function factorText(f) {
    const txt = f.map(x => (x < 0 ? '−' + (-x) : String(x)));
    if (f.length !== 8) return txt.join(' ');
    return [txt.slice(0, 3), txt.slice(3, 6), txt.slice(6)].map(g => g.join(' ')).join(' · ');
  }

  const TEMPLATES = { none: { name: 'None' } };
  SHAPES.forEach((sh) => {
    const maxF = Math.max.apply(null, sh.f.map(Math.abs));
    TEMPLATES[sh.key] = {
      name: sh.name + ' · ' + factorText(sh.f),
      // Factors of 0 and 1 only: the Rytm's own swing does it (swing trigs on
      // the 1s).  Anything else is written as micro-timing.
      kind: sh.f.every(x => x === 0 || x === 1) ? 'swing' : 'shape',
      f: sh.f,
      // Amounts are in % of a step (100 · p).  The largest: where the step
      // that moves most reaches the µT ceiling (one decimal, rounded down).
      max: Math.floor(1000 * LIMIT / (UNITS_PER_STEP * maxF)) / 10,
      presets: Object.keys(sh.presets).map((n) => {
        const [num, den] = sh.presets[n];
        return { shuffle: Number(n), num, den, amt: 100 * num / den, pat: (sh.pat && sh.pat[n]) || null };
      }),
    };
  });
  TEMPLATES.pullQ = { name: 'Pull → Quarter', kind: 'pull', anchors: 'quarters' };
  TEMPLATES.pullC = { name: 'Pull → 3:3:2',   kind: 'pull', anchors: 'clave'   };
  TEMPLATES.human = { name: 'Humanize',       kind: 'random' };

  // Sessions saved before the shapes: the six tuplet shuffles, 0–100 % of the
  // full pattern.  Each is a Trip shape; 100 % was its preset amount 1/n.
  const LEGACY_SHAPES = {
    shape0: ['tripC', 7], shape1: ['tripA', 9], shape2: ['tripA', 5],
    shape3: ['tripA', 3], shape4: ['tripB', 2], shape5: ['tripD', 9],
  };

  function kindOf(key) { return (TEMPLATES[key] && TEMPLATES[key].kind) || null; }

  // ─── Swing trigs (Shake, Push) ────────────────────────────────────────────
  // The Rytm delays every step that carries a swing trig by the pattern's
  // swing amount, (swing % − 50) / 50 of a step.
  const SWING_MIN = 50, SWING_MAX = 80;

  function trackTrigBits(t) {
    const b = 4 + t * AR_TRACK_V5_SZ;
    return S.pattern.raw.subarray(b + TRIG_BITS_OFFSET, b + 112);
  }

  // Put swing trigs on the steps of track t whose factor is not 0 (f: factors
  // per step of the period), on none with f = null.  All 64 steps are written.
  function writeSwingMask(t, f) {
    if (!S.pattern.raw) return;
    const bits = trackTrigBits(t);
    for (let s = 0; s < AR_NUM_STEPS; s++) {
      const flags = getTrigFlags(bits, s);
      const want = !!(f && f[s % f.length]);
      setTrigFlags(bits, s, want ? (flags | AR_TRIG_SWING) : (flags & ~AR_TRIG_SWING));
    }
  }

  // The swing trigs of track t, over the steps it plays: 'none', the key of
  // the swing template they are (shake, push), or 'customSwing'.
  function swingMaskOf(t) {
    if (!S.pattern.raw) return 'none';
    const bits = trackTrigBits(t);
    const on = [];
    for (let s = 0, n = patternTrackSteps(S.pattern.raw, t); s < n; s++) {
      on.push((getTrigFlags(bits, s) & AR_TRIG_SWING) !== 0);
    }
    if (!on.includes(true)) return 'none';
    for (const sh of SHAPES) {
      if (TEMPLATES[sh.key].kind !== 'swing') continue;
      if (on.every((v, s) => v === (sh.f[s % sh.f.length] !== 0))) return sh.key;
    }
    return 'customSwing';
  }

  // A preset of a swing template as the Rytm's swing: whole percents.
  function swingOf(preset) {
    return Math.min(SWING_MAX, Math.round(SWING_MIN + 50 * preset.num / preset.den));
  }

  // "55.6" — a percentage with at most one decimal.
  function pct1(v) { return String(Math.round(v * 10) / 10); }

  // Grouped list for the dropdown of track t.
  function groups(t) {
    const first = [{ key: 'none', name: 'None (no swing trigs)' }];
    if (t !== undefined && ensure(t).tpl === 'none' && swingMaskOf(t) === 'customSwing') {
      first.push({ key: 'customSwing', name: 'Swing trigs set by hand' });
    }
    const of = (kind) => SHAPES.filter(sh => TEMPLATES[sh.key].kind === kind)
                               .map(sh => ({ key: sh.key, name: TEMPLATES[sh.key].name }));
    return [
      { label: '',                                    items: first },
      { label: 'Stolperbeats timings (swing trigs)',  items: of('swing') },
      { label: 'Stolperbeats timings (micro-timing)', items: of('shape') },
      { label: 'Pull to anchors (±)',  items: [{ key: 'pullQ', name: TEMPLATES.pullQ.name }, { key: 'pullC', name: TEMPLATES.pullC.name }] },
      { label: 'Random (0–100%)',      items: [{ key: 'human', name: TEMPLATES.human.name }] },
    ];
  }

  // The stored amount of a micro-timing template: a shape's runs from 0 to
  // its largest amount in % of a step, Pull from −100 to 100 %, Humanize from
  // 0 to 100 %.
  function amountRange(key) {
    const tpl = TEMPLATES[key];
    if (tpl && tpl.kind === 'shape') return { min: 0, max: tpl.max };
    return { min: tpl && tpl.kind === 'pull' ? -100 : 0, max: 100 };
  }

  // An amount brought into its template's range (whole numbers, except shapes).
  function clampAmount(key, val) {
    const r = amountRange(key);
    let v = Number(val);
    if (!isFinite(v)) v = 0;
    if (kindOf(key) !== 'shape') v = Math.trunc(v);
    return Math.max(r.min, Math.min(r.max, v));
  }

  // A shape's Stolperbeats settings: [{ shuffle, num, den, amt, pat }].
  function presets(key) {
    const tpl = TEMPLATES[key];
    return (tpl && tpl.presets) || [];
  }

  // ─── Anchor distance (signed steps to nearest anchor) ────────────────────
  function nearestAnchorDist(s, anchors) {
    if (anchors === 'quarters') return Math.round(s / 4) * 4 - s;
    // Clave anchors repeat every 16-step bar: measure within the step's own bar
    // (s runs 0–63), checking the neighbouring bars' anchors across the edges.
    const local = s % 16;
    let best = 999;
    for (const a of CLAVE_ANCHORS) {
      for (let k = -1; k <= 1; k++) {
        const d = (a + 16 * k) - local;
        if (Math.abs(d) < Math.abs(best)) best = d;
      }
    }
    return best;
  }

  // Largest anchor-distance over a period — used to normalise the pull slider so
  // +100% slides the *farthest* note exactly one step (the µT ceiling), with
  // nearer notes proportionally less.  Quarters → 2 (the '&'); clave → 1.
  function maxAnchorDist(anchors) {
    const span = anchors === 'quarters' ? 4 : 16;
    let m = 0;
    for (let s = 0; s < span; s++) {
      const d = Math.abs(nearestAnchorDist(s, anchors));
      if (d > m) m = d;
    }
    return m || 1;
  }

  // Deterministic per (track, step) jitter in [-1, 1].
  function seeded(s, t) {
    let x = Math.sin((t + 1) * 12.9898 + (s + 1) * 78.233) * 43758.5453;
    return (x - Math.floor(x)) * 2 - 1;
  }

  // ─── Per-track state (lives in session UI state) ─────────────────────────
  function ensure(t) {
    if (!S.ui.groove) S.ui.groove = {};
    if (!S.ui.groove[t]) S.ui.groove[t] = { tpl: 'none', amt: 0, base: null };
    return S.ui.groove[t];
  }

  function low6ToSigned(v) { return (v & UTIME_SIGN_BIT) ? v - 64 : v; }
  function clampUnit(v)    { return Math.max(-LIMIT, Math.min(LIMIT, v)); }

  // Baseline = the manual (pre-groove) micro-timing per step, signed units.
  // Signed storage lets a manual edit fold in exactly even when baseline +
  // offset leaves the ±23 range (the written value is clamped, not the baseline).
  function captureBaseline(t) {
    const raw = S.pattern.raw;
    if (!raw) return;
    const base = 4 + t * AR_TRACK_V5_SZ;
    const st = ensure(t);
    st.base = new Int8Array(AR_NUM_STEPS);
    for (let s = 0; s < AR_NUM_STEPS; s++) {
      st.base[s] = low6ToSigned(raw[base + MICRO_TIMING_OFFSET + s] & UTIME_VALUE_MASK);
    }
  }

  // Offset (µT units) the active template applies to step s, before strength=0 short-circuit.
  function templateOffset(tpl, s, t, amt) {
    if (tpl.kind === 'shape')  return (amt / 100) * tpl.f[s % tpl.f.length] * UNITS_PER_STEP;
    if (tpl.kind === 'pull') {
      if (tpl._maxD === undefined) tpl._maxD = maxAnchorDist(tpl.anchors);
      return (amt / 100) * (nearestAnchorDist(s, tpl.anchors) / tpl._maxD) * UNITS_PER_STEP;
    }
    if (tpl.kind === 'random') return (amt / 100) * seeded(s, t) * HUMAN_PEAK;
    return 0;
  }

  // Offset (whole µT units) the track's current feel adds to step s.
  function currentOffset(t, s) {
    const st  = ensure(t);
    const tpl = TEMPLATES[st.tpl] || TEMPLATES.none;
    const active = st.tpl !== 'none' && tpl.kind && st.amt !== 0;
    return active ? Math.round(templateOffset(tpl, s, t, st.amt)) : 0;
  }

  // Recompute micro-timing bytes for track t from baseline + template.
  function apply(t) {
    const raw = S.pattern.raw;
    if (!raw) return;
    const st  = ensure(t);
    const base = 4 + t * AR_TRACK_V5_SZ;
    for (let s = 0; s < AR_NUM_STEPS; s++) {
      const byte   = raw[base + MICRO_TIMING_OFFSET + s];
      const upper  = byte & UTIME_UPPER_MASK;            // preserve trig-condition bits
      const bl     = st.base ? st.base[s] : low6ToSigned(byte & UTIME_VALUE_MASK);
      const v      = clampUnit(bl + currentOffset(t, s));
      raw[base + MICRO_TIMING_OFFSET + s] = upper | (v & UTIME_VALUE_MASK);
    }
  }

  // Default slider position when a template is selected.
  function defaultAmt(key) {
    const k = kindOf(key);
    if (k === 'shape')  return TEMPLATES[key].presets[0].amt;   // its first Stolperbeats setting
    if (k === 'random') return 50;
    return 0;  // pull starts centred (no effect); none → 0
  }

  // ─── Public API (called from the track-defaults panel) ───────────────────
  AR.groove = {
    groups, kindOf, ensure, presets,

    // The Stolperbeats shapes as plain data: key, name, factors per step of
    // the period, largest amount, and the settings that are this shape.
    shapes() {
      return SHAPES.map(sh => ({
        key: sh.key, name: sh.name, kind: TEMPLATES[sh.key].kind, factors: sh.f.slice(), max: TEMPLATES[sh.key].max,
        presets: TEMPLATES[sh.key].presets.map(p => Object.assign({}, p)),
      }));
    },

    // What the track panel shows for track t: the entry selected in the list
    // (a micro-timing template if one is engaged, else what the swing trigs
    // are), the amount slider in the units shown, and the shape's settings.
    view(t) {
      const st  = ensure(t);
      const key = st.tpl !== 'none' ? st.tpl : swingMaskOf(t);
      const tpl = TEMPLATES[key];
      const kind = (tpl && tpl.kind) || null;
      const v = { key, kind, min: 0, max: 100, step: 1, value: 0, disabled: true, text: '', title: '', presets: [] };
      if (kind === 'swing') {
        const swing = SWING_MIN + (S.pattern.raw ? S.pattern.raw[SWING_AMOUNT_OFFSET] : 0);
        Object.assign(v, { min: SWING_MIN, max: SWING_MAX, value: swing, disabled: false, text: swing + '%' });
        v.title = 'The pattern\'s swing (the Swing field above): every track with swing trigs follows it.\n' +
                  'Shuffle (the Stolperbeats\' Shake) has swing trigs on steps 2 and 4 of each beat, Push on 2, 3 and 4.';
        v.presets = tpl.presets.map((p) => {
          const exact = pct1(SWING_MIN + 50 * p.num / p.den), whole = swingOf(p);
          return { shuffle: p.shuffle, value: whole, on: whole === swing,
                   title: 'Stolperbeats Shuffle ' + p.shuffle + ': ' + exact + '% swing' +
                          (exact !== String(whole) ? ' — the Rytm\'s swing takes whole percents: ' + whole + '%' : '') };
        });
      } else if (kind === 'shape') {
        const shown = 50 + st.amt / 2;
        // Whole percents, as the swing has them and a sequencer's knob; the
        // settings in between (55.6 % …) are the preset buttons.
        Object.assign(v, { min: 50, max: Math.floor(50 + tpl.max / 2), step: 1, value: shown,
                           disabled: false, text: pct1(shown) + '%' });
        v.title = 'Amount, as a swing percentage: 50% is straight, and at N% a factor-1 step sits where N% swing would put it.\n' +
                  'The slider moves in whole percents and ends where micro-timing does; S2 … S7 set the exact Stolperbeats settings.\n' +
                  'This track\'s swing trigs are off.';
        v.presets = tpl.presets.map(p => ({
          shuffle: p.shuffle, value: 50 + p.amt / 2, on: Math.abs(p.amt - st.amt) < 1e-6,
          title: 'Stolperbeats Shuffle ' + p.shuffle + ': ' + pct1(50 + p.amt / 2) + '% (' + p.num + '/' + p.den + ' of a step)' +
                 (p.pat ? ' — the tuplet shuffle ' + p.pat.length + ' · ' + p.pat : ''),
        }));
      } else if (kind) {
        Object.assign(v, { min: amountRange(key).min, value: st.amt, disabled: false, text: st.amt + '%' });
      }
      return v;
    },

    // Set the amount from the slider, in the units view() shows.
    setShown(t, val) {
      const x = Number(val);
      const kind = AR.groove.view(t).kind;
      if (!isFinite(x) || !kind || !S.pattern.raw) return;
      if (kind === 'swing') {
        S.pattern.raw[SWING_AMOUNT_OFFSET] = Math.max(SWING_MIN, Math.min(SWING_MAX, Math.round(x))) - SWING_MIN;
      } else {
        AR.groove.setAmount(t, kind === 'shape' ? (Math.round(x) - 50) * 2 : x);
      }
    },

    // Set the amount to the shape's Stolperbeats Shuffle setting.
    usePreset(t, shuffle) {
      const v = AR.groove.view(t);
      const p = presets(v.key).find(q => q.shuffle === shuffle);
      if (!p) return;
      if (v.kind === 'swing') AR.groove.setShown(t, swingOf(p));
      else AR.groove.setAmount(t, p.amt);
    },

    // Choose a track's groove.  None, Shake and Push are swing trigs and no
    // micro-timing feel.  A Trip or Clave shape is micro-timing and takes the
    // swing trigs off, so that the pattern's swing is not added to it.  Pull
    // and Humanize are micro-timing on top of whatever swing trigs there are.
    setTemplate(t, key) {
      const st = ensure(t);
      if (!TEMPLATES[key]) return;
      const kind = kindOf(key);
      if (key === 'none' || kind === 'swing') {
        st.tpl = 'none';
        st.amt = 0;
        apply(t);                                   // the timing set by hand comes back
        writeSwingMask(t, kind === 'swing' ? TEMPLATES[key].f : null);
        return;
      }
      if (st.tpl === 'none' || !st.base) captureBaseline(t);
      st.tpl = key;
      st.amt = defaultAmt(key);
      if (kind === 'shape') writeSwingMask(t, null);
      apply(t);
    },

    setAmount(t, val) {
      const st = ensure(t);
      st.amt = clampAmount(st.tpl, val);
      if (st.tpl !== 'none' && !st.base) captureBaseline(t);
      apply(t);
    },

    // Set one step's micro-timing by hand (signed units, clamped to ±23),
    // preserving trig-condition bits.  With a feel engaged, the baseline is
    // updated to (value − current offset) so the step stays exactly where it
    // was put now and still follows later slider or template changes.
    setStepMicro(t, s, val) {
      const raw = S.pattern.raw;
      if (!raw) return;
      const v   = clampUnit(val | 0);
      const off = 4 + t * AR_TRACK_V5_SZ + MICRO_TIMING_OFFSET + s;
      raw[off] = (raw[off] & UTIME_UPPER_MASK) | (v & UTIME_VALUE_MASK);
      const st = S.ui.groove && S.ui.groove[t];
      if (st && st.base) st.base[s] = v - currentOffset(t, s);
    },

    // Fold a step's current µT byte into an engaged groove's baseline, after
    // something other than setStepMicro changed it (AR.applyOps: move, micro…).
    syncStep(t, s) {
      const st = S.ui.groove && S.ui.groove[t];
      if (!st || !st.base || !S.pattern.raw) return;
      const byte = S.pattern.raw[4 + t * AR_TRACK_V5_SZ + MICRO_TIMING_OFFSET + s];
      st.base[s] = low6ToSigned(byte & UTIME_VALUE_MASK) - currentOffset(t, s);
    },

    // Zero all micro-timing on the track (preserving trig-condition bits) and
    // clear the groove state — a clean slate.
    resetMicro(t) {
      const raw = S.pattern.raw;
      if (!raw) return;
      const base = 4 + t * AR_TRACK_V5_SZ;
      for (let s = 0; s < AR_NUM_STEPS; s++) {
        raw[base + MICRO_TIMING_OFFSET + s] &= UTIME_UPPER_MASK;
      }
      S.ui.groove[t] = { tpl: 'none', amt: 0, base: null };
    },

    // Forget all groove state (called when a new pattern is loaded).
    resetAll() { S.ui.groove = {}; },

    // The groove state belongs to its pattern: it is saved with the session
    // and kept per bank entry.  Otherwise the controls would read "None" over
    // timing that still has the feel in it, and choosing the feel again would
    // take that timing as the baseline and add the feel a second time.

    // Plain-data copy of a groove state, for saving.
    serialize(g) {
      const out = {};
      for (const k of Object.keys(g || {})) {
        const st = g[k];
        if (!st || st.tpl === 'none' || !TEMPLATES[st.tpl]) continue;
        out[k] = { tpl: st.tpl, amt: st.amt, base: st.base ? Array.from(st.base) : null };
      }
      return out;
    },

    // Take a saved groove state (see serialize) for the open pattern.
    restore(data) {
      const g = {};
      for (const k of Object.keys(data || {})) {
        const d = data[k], t = Number(k);
        if (!(t >= 0 && t < AR_NUM_TRACKS) || !d) continue;
        let tpl = d.tpl, amt = Number(d.amt) || 0;
        const old = LEGACY_SHAPES[tpl];
        if (old) { tpl = old[0]; amt = amt / old[1]; }       // 100 % of the old shuffle = 1/n of a step
        if (tpl === 'none' || !TEMPLATES[tpl]) continue;
        const hasBase = Array.isArray(d.base) && d.base.length === AR_NUM_STEPS;
        if (kindOf(tpl) === 'swing') {
          // Shake and Push were micro-timing for a short while.  They are
          // swing trigs now: take that micro-timing out again (the baseline
          // is the timing set by hand) and keep no state.
          if (hasBase && S.pattern.raw) {
            const o = 4 + t * AR_TRACK_V5_SZ + MICRO_TIMING_OFFSET;
            for (let i = 0; i < AR_NUM_STEPS; i++) {
              S.pattern.raw[o + i] = (S.pattern.raw[o + i] & UTIME_UPPER_MASK) | (clampUnit(d.base[i]) & UTIME_VALUE_MASK);
            }
          }
          continue;
        }
        g[t] = { tpl, amt: clampAmount(tpl, amt), base: hasBase ? Int8Array.from(d.base) : null };
      }
      S.ui.groove = g;
      AR.groove.reconcile();
    },

    // Bring the baselines in line with the open pattern's µT bytes.  A
    // baseline predicts its byte (baseline + offset, clamped).  Where the
    // byte says otherwise, the pattern was changed while this state was put
    // away — e.g. a linked edit on a slot that was not open — and the byte
    // wins, so the next groove change does not undo that edit.
    reconcile() {
      const raw = S.pattern.raw;
      if (!raw || !S.ui.groove) return;
      for (const k of Object.keys(S.ui.groove)) {
        const t = Number(k), st = S.ui.groove[k];
        if (!st || !st.base) continue;
        const o = 4 + t * AR_TRACK_V5_SZ + MICRO_TIMING_OFFSET;
        for (let s = 0; s < AR_NUM_STEPS; s++) {
          const cur = low6ToSigned(raw[o + s] & UTIME_VALUE_MASK);
          const off = currentOffset(t, s);
          if (clampUnit(st.base[s] + off) !== cur) st.base[s] = cur - off;
        }
      }
    },
  };
})();
