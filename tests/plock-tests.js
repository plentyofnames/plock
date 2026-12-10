// ─── Plock self-tests ────────────────────────────────────────────────────────
// Open plock.html?test — this file is loaded after the app and checks the ops
// layer, undo history and bank logic on scratch copies of a blank pattern.
// Results: console table, the status bar, and window.__plockTests.
// (Leaves a blank "New" pattern open afterwards.  With ?test the app keeps its
// session under its own storage key — AR.sessionKey — so the session saved in
// this browser is neither loaded nor overwritten.)

(function () {
  'use strict';
  const results = [];
  const groups = [];
  function test(name, fn) {
    try { const r = fn(); if (r && r.then) { groups.push(r.then(() => results.push({ name, ok: true }), e => results.push({ name, ok: false, err: e.message }))); return; } results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, err: e.message }); }
  }
  // Async tests share the bank and the fake Rytm, so they run one after
  // another, after every synchronous test.
  let chain = Promise.resolve();
  function testAsync(name, fn) {
    chain = chain.then(fn).then(() => results.push({ name, ok: true }), e => results.push({ name, ok: false, err: e.message }));
    groups.push(chain);
  }
  function eq(a, b, msg) {
    const A = JSON.stringify(a), B = JSON.stringify(b);
    if (A !== B) throw new Error((msg ? msg + ': ' : '') + 'expected ' + B + ', got ' + A);
  }
  function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }

  AR.newPattern();
  const blank = AR.state.pattern.raw.slice();
  const fresh = () => blank.slice();
  const O = AR.ops;
  const BD = 0, CH = 8, FX = 12;
  const FRQ = O.resolveParam(CH, 'FLTR.FRQ');

  // ── names ──
  test('resolve names', () => {
    eq(O.resolveTrack('ch'), 8); eq(O.resolveTrack(13), 12); eq(O.resolveStep(1), 0);
    eq(O.resolveParam(CH, 'FLT.FRQ'), 0x14); eq(O.resolveParam(CH, 'SRC.P3'), 2); eq(O.resolveParam(CH, 'AMP.VOL'), 0x1F);
    eq(O.resolveParam(FX, 'DELAY.TIM'), 0); eq(O.resolveParam(FX, 'COMP.THR'), 21);
    eq(O.resolveCondition('1:2'), 30); eq(O.resolveCondition(null), 127); eq(O.resolveCondition('8:8'), 64);
    let threw = false; try { O.resolveParam(CH, 'FLTR.XYZ'); } catch (e) { threw = true; } ok(threw, 'bad param rejected');
  });

  // ── locks ──
  test('lock set / get / clear frees its slot', () => {
    const r = fresh();
    eq(O.setLock(r, CH, 4, FRQ, 80), null);
    eq(O.getLock(r, CH, 4, FRQ), { value: 80, fine: null });
    eq(O.usedSlots(r), 1);
    O.clearLock(r, CH, 4, FRQ);
    eq(O.getLock(r, CH, 4, FRQ), null); eq(O.usedSlots(r), 0);
  });
  test('fine companion sits next to its coarse slot; lock moves when that slot is taken', () => {
    const r = fresh();
    O.setLock(r, CH, 0, FRQ, 10);                 // slot 0
    O.setLock(r, BD, 0, 0x1F, 100);               // slot 1 → blocks FRQ's companion
    eq(O.setLock(r, CH, 3, FRQ, 64, 33), null);   // needs fine → relocate
    eq(O.getLock(r, CH, 3, FRQ), { value: 64, fine: 33 });
    eq(O.getLock(r, CH, 0, FRQ), { value: 10, fine: null }, 'other step kept');
    eq(O.getLock(r, BD, 0, 0x1F), { value: 100, fine: null }, 'neighbour kept');
    O.setFine(r, CH, 3, FRQ, null);
    eq(O.getLock(r, CH, 3, FRQ), { value: 64, fine: null });
    eq(O.usedSlots(r), 2, 'empty fine slot freed');
  });
  test('full lock table: error, nothing written (atomic apply)', () => {
    const r = fresh();
    for (let t = 0; t < 12; t++) for (let k = 0; k < 6; k++) O.setLock(r, t, 0, 0x10 + k, 1);  // 72 slots
    eq(O.usedSlots(r), 72);
    const before = r.slice();
    const res = O.apply(r, [{ op: 'trig', track: 'CH', step: 2, on: true }, { op: 'lock', track: 'CH', step: 2, param: 'AMP.PAN', value: 10 }]);
    eq(res.ok, false); eq(res.results[1].status, 'error');
    ok(AR.history.sameBytes(r, before), 'buffer untouched');
    const res2 = O.apply(r, [{ op: 'trig', track: 'CH', step: 2, on: true }, { op: 'lock', track: 'CH', step: 2, param: 'AMP.PAN', value: 10 }], { atomic: false });
    eq(res2.changed, true); ok(O.isOn(r, CH, 1), 'non-atomic keeps the trig');
  });

  // ── steps ──
  test('move carries every per-step value and lock; swing mask stays per step', () => {
    const r = fresh();
    O.apply(r, [
      { op: 'trig', track: 'CH', step: 5, on: true, accent: true, retrig: true },
      { op: 'cond', track: 'CH', step: 5, value: '1:2' },
      { op: 'micro', track: 'CH', step: 5, value: -7 },
      { op: 'note', track: 'CH', step: 5, value: 62 },
      { op: 'velocity', track: 'CH', step: 5, value: 90 },
      { op: 'retrig', track: 'CH', step: 5, rate: '1/32', length: 30, velocity: -20 },
      { op: 'soundLock', track: 'CH', step: 5, value: 3 },
      { op: 'lock', track: 'CH', step: 5, param: 'FLTR.FRQ', value: 70, fine: 12 },
    ]);
    const swing5 = O.getFlags(r, CH, 4) & AR_TRIG_SWING, swing6 = O.getFlags(r, CH, 5) & AR_TRIG_SWING;
    const res = O.apply(r, [{ op: 'move', track: 'CH', from: 5, by: 1 }]);
    eq(res.ok, true);
    const d = O.describe(r).tracks[CH].trigs;
    eq(d.length, 1); const st = d[0];
    eq(st.step, 6); eq(st.accent, true); eq(st.cond, '1:2'); eq(st.micro, -7); eq(st.note, 62); eq(st.velocity, 90);
    eq(st.retrigSettings, { rate: '1/32', length: 30, velocity: -20 }); eq(st.soundLock, 3);
    eq(st.locks, { 'FLTR.FRQ': { value: 70, fine: 12 } });
    eq(O.getFlags(r, CH, 5) & AR_TRIG_SWING, swing6, 'destination keeps its swing bit');
    eq(O.getFlags(r, CH, 4) & AR_TRIG_SWING, swing5, 'source keeps its swing bit');
    eq(O.getCondition(r, CH, 4), 127, 'source condition cleared');
  });
  test('move skips an empty source and an occupied destination', () => {
    const r = fresh();
    O.apply(r, [{ op: 'trig', track: 'CH', step: 1, on: true }, { op: 'trig', track: 'CH', step: 2, on: true }]);
    eq(O.apply(r, [{ op: 'move', track: 'CH', from: 9, to: 10 }]).results[0].status, 'skipped');
    eq(O.apply(r, [{ op: 'move', track: 'CH', from: 1, to: 2 }]).results[0].status, 'skipped');
    eq(O.apply(r, [{ op: 'move', track: 'CH', from: 1, to: 2, overwrite: true }]).results[0].status, 'ok');
  });
  test('bad input is an error with a message', () => {
    const r = fresh();
    const res = O.apply(r, [{ op: 'micro', track: 'CH', step: 1, value: 40 }, { op: 'nope' }, { op: 'trig', track: 'ZZ', step: 1 }]);
    eq(res.results.map(x => x.status), ['error', 'error', 'error']);
    ok(/23/.test(res.results[0].message) && /unknown op/.test(res.results[1].message) && /unknown track/.test(res.results[2].message));
  });

  // ── diff / replay ──
  test('replay moves a lock edit to a pattern with a different slot layout', () => {
    const a = fresh(), b = fresh();
    O.setLock(b, BD, 0, 0x1F, 1); O.setLock(b, 1, 0, 0x1F, 1);   // b has a different slot table
    O.apply(a, [{ op: 'trig', track: 'CH', step: 9, on: true }]);
    O.apply(b, [{ op: 'trig', track: 'CH', step: 9, on: true, accent: true }]);
    const before = a.slice();
    O.apply(a, [{ op: 'lock', track: 'CH', step: 9, param: 'FLTR.FRQ', value: 99 }, { op: 'cond', track: 'CH', step: 9, value: 'FILL' }]);
    const edits = O.diff(before, a);
    const rep = O.replay(b, edits);
    eq(rep.errors, []); eq(O.getLock(b, CH, 8, FRQ), { value: 99, fine: null }); eq(O.getCondition(b, CH, 8), 22);
    ok(O.getFlags(b, CH, 8) & AR_TRIG_ACCENT, 'b keeps its own accent');
  });
  test('replay applies flag changes as bit changes and leaves the kit number alone', () => {
    const a = fresh(), b = fresh();
    b[KIT_NUMBER_OFFSET] = 9;
    O.apply(b, [{ op: 'trig', track: 'SD', step: 3, on: true, slide: true }]);
    const before = a.slice();
    O.apply(a, [{ op: 'trig', track: 'SD', step: 3, on: true, accent: true }, { op: 'track', track: 'SD', steps: 32 }, { op: 'pattern', bpm: 98 }]);
    a[KIT_NUMBER_OFFSET] = 3;
    O.replay(b, O.diff(before, a));
    const f = O.getFlags(b, 1, 2);
    ok(f & AR_TRIG_ACCENT, 'accent added'); ok(f & AR_TRIG_SLIDE, 'slide kept');
    eq(b[4 + 1 * AR_TRACK_V5_SZ + NUM_STEPS_OFFSET], 32); eq(readU16BE(b, BPM_MSB_OFFSET), 98 * 120);
    eq(b[KIT_NUMBER_OFFSET], 9, 'kit number untouched');
  });

  // ── history ──
  test('history: commit, undo, redo, link ids', () => {
    const r = fresh();
    const h = AR.history.create(r, {});
    r[100] = 1; AR.history.commitDoc(h, r, {}, 'L1');
    r[101] = 2; AR.history.commitDoc(h, r, {}, null);
    eq(AR.history.peekLink(h, 'undo'), null);
    AR.history.stepDoc(h, r, 'undo'); eq([r[100], r[101]], [1, blank[101]]);
    eq(AR.history.peekLink(h, 'undo'), 'L1');
    const res = AR.history.stepDoc(h, r, 'undo'); eq(res.link, 'L1'); eq(r[100], blank[100]);
    eq(AR.history.peekLink(h, 'redo'), 'L1');
    AR.history.stepDoc(h, r, 'redo'); eq(r[100], 1);
  });

  // ── open pattern: applyOps + undo ──
  test('applyOps on the open pattern is one undo step', () => {
    AR.newPattern();
    const res = AR.applyOps([{ op: 'trig', track: 'BD', step: 1, on: true }, { op: 'lock', track: 'BD', step: 1, param: 'AMP.VOL', value: 50 }]);
    eq(res.ok, true);
    eq(O.getLock(AR.state.pattern.raw, BD, 0, 0x1F), { value: 50, fine: null });
    ok(AR.history.undo(), 'undo ran');
    eq(O.getLock(AR.state.pattern.raw, BD, 0, 0x1F), null); ok(!O.isOn(AR.state.pattern.raw, BD, 0));
  });

  // ── session ──
  test('session: the self-tests use their own storage key', () => {
    ok(/[?&]test\b/.test(location.search), 'tests run on plock.html?test');
    eq(AR.sessionKey, 'plock_session_test');
    const user = localStorage.getItem('plock_session');
    AR.newPattern();
    AR.applyOps([{ op: 'trig', track: 'BD', step: 1, on: true }]);
    AR.saveSession();
    ok(localStorage.getItem(AR.sessionKey), 'saved under the test key');
    eq(localStorage.getItem('plock_session'), user, 'the browser\'s own session is untouched');
  });
  test('session: with a bank slot open, the saved session is still the workbuffer pattern', () => {
    const B = AR.state.bank;
    const saved = localStorage.getItem(AR.sessionKey);
    try {
      AR.newPattern();
      AR.applyOps([{ op: 'trig', track: 'BD', step: 1, on: true }]);    // workbuffer edit
      AR.bank.addFromFile(4, fresh(), { devId: 0, verHi: 1, verLo: 1 });
      AR.bank.afterFileLoad(true);                                      // A05 open
      eq(AR.state.pattern.name, 'A05');
      AR.applyOps([{ op: 'trig', track: 'SD', step: 2, on: true }]);
      AR.saveSession();
      const data = JSON.parse(localStorage.getItem(AR.sessionKey));
      const raw = Uint8Array.from(atob(data.raw), c => c.charCodeAt(0));
      ok(O.isOn(raw, BD, 0) && !O.isOn(raw, 1, 1), 'the workbuffer pattern was saved, not A05');
      ok(data.name !== 'A05', 'saved under the workbuffer name');
    } finally {
      B.entries.clear(); B.active = 'wb'; B.selected.clear();
      if (saved === null) localStorage.removeItem(AR.sessionKey); else localStorage.setItem(AR.sessionKey, saved);
    }
  });

  testAsync('session: New right after an edit keeps the edited pattern as the Restore copy', async () => {
    AR.newPattern();
    AR.saveSession();                                                  // the session before the edit
    AR.applyOps([{ op: 'trig', track: 'BD', step: 1, on: true }]);     // edit → save pending for 500 ms
    AR.newPattern();                                                   // New, before that save ran
    await new Promise(r => setTimeout(r, 650));
    const data = JSON.parse(localStorage.getItem(AR.sessionKey));
    const raw = Uint8Array.from(atob(data.raw), c => c.charCodeAt(0));
    ok(O.isOn(raw, BD, 0), 'the saved session has the edit, not the blank pattern');
    ok(AR.loadSession() && O.isOn(AR.state.pattern.raw, BD, 0), 'Restore brings the edited pattern back');
    AR.newPattern();
  });

  test('groove: the feel is kept with its pattern across a reload and a slot switch, and is not added twice', () => {
    const S = AR.state, B = S.bank;
    const micro = () => Array.from({ length: 16 }, (_, s) => O.getField(S.pattern.raw, CH, s, 'micro'));
    try {
      AR.newPattern();
      AR.applyOps([{ op: 'trig', track: 'CH', step: 2, on: true }, { op: 'micro', track: 'CH', step: 2, value: 3 }]);
      const S2 = 100 / 7;                           // Trip C's Stolperbeats setting, its default amount
      AR.groove.setTemplate(CH, 'tripC');
      AR.refreshAfterEdit();
      const grooved = micro();
      ok(grooved[1] > 3 && grooved[2] > 0, 'the shuffle moved the off-beats: ' + grooved.join(','));

      // reload: session saved, page starts again, session restored
      AR.saveSession();
      AR.newPattern();
      ok(AR.loadSession(), 'session restored');
      eq([S.ui.groove[CH].tpl, S.ui.groove[CH].amt], ['tripC', S2], 'template and amount are back');
      eq(micro(), grooved);
      AR.groove.setTemplate(CH, 'tripC');
      eq(micro(), grooved, 'choosing the feel again adds nothing');
      AR.groove.setAmount(CH, 0);
      eq(micro().slice(0, 4), [0, 3, 0, 0], 'amount 0 gives the manual timing back');
      AR.groove.setAmount(CH, S2);
      eq(micro(), grooved);
      AR.refreshAfterEdit();

      // another pattern has its own (no) groove; coming back restores this one's
      AR.bank.addFromFile(4, fresh(), { devId: 0, verHi: 1, verLo: 1 });
      AR.bank.afterFileLoad(true);
      eq(Object.keys(S.ui.groove).length, 0, 'the other slot starts without a groove');
      // meanwhile the workbuffer pattern's timing is changed behind the groove's back
      const wb = B.entries.get('wb').raw;
      O.setField(wb, CH, 5, 'micro', 9);
      AR.bank.activate('wb');
      eq([S.ui.groove[CH].tpl, S.ui.groove[CH].amt], ['tripC', S2], 'the groove came back with its pattern');
      AR.groove.setAmount(CH, S2);
      eq(O.getField(S.pattern.raw, CH, 5, 'micro'), 9, 'and a change made meanwhile is not overwritten');
    } finally {
      B.entries.clear(); B.active = 'wb'; B.selected.clear();
      AR.newPattern();
    }
  });

  test('groove: the Stolperbeats shapes — every setting, the old tuplet shuffles, the largest amount', () => {
    const S = AR.state, G = AR.groove;
    // micro-timing of the first n steps, signed (the field is 6-bit two's complement)
    const micro = (n) => Array.from({ length: n }, (_, s) => {
      const v = O.getField(S.pattern.raw, CH, s, 'micro');
      return v > 31 ? v - 64 : v;
    });
    const set = (key, shuffle) => { G.setTemplate(CH, key); G.usePreset(CH, shuffle); };
    const pct = (v) => Math.round(v * 10) / 10;
    try {
      AR.newPattern();
      // Shake and Push are swing trigs, and their amount is the pattern's swing.
      const swingTrigs = (n) => Array.from({ length: n }, (_, s) => (O.getFlags(S.pattern.raw, CH, s) & AR_TRIG_SWING) ? 1 : 0);
      const swing = () => 50 + S.pattern.raw[SWING_AMOUNT_OFFSET];
      eq(G.view(CH).key, 'shake', 'a new pattern has the Rytm\'s default swing trigs: Shake');
      eq(swing(), 50);
      G.setTemplate(CH, 'push');
      eq(swingTrigs(8), [0, 1, 1, 1, 0, 1, 1, 1], 'Push: swing trigs on steps 2, 3 and 4 of each beat');
      eq(swingTrigs(64).reduce((a, b) => a + b), 48, 'on all 64 steps');
      eq(micro(8), [0, 0, 0, 0, 0, 0, 0, 0], 'and no micro-timing');
      eq(G.view(CH).key, 'push');
      G.usePreset(CH, 6);
      eq(swing(), 63, 'Push S6 is 62.5 % swing: the nearest whole percent');
      eq(patternSwingDelay(O.getFlags(S.pattern.raw, CH, 2), S.pattern.raw[SWING_AMOUNT_OFFSET], 100), 26, 'which delays step 3 too');
      G.setTemplate(CH, 'shake');
      eq(swingTrigs(8), [0, 1, 0, 1, 0, 1, 0, 1], 'Shake: steps 2 and 4');
      eq(G.view(CH).presets.map(p => p.value), [57, 61, 60, 58, 63, 67], 'Shake S2–S7 as swing');
      G.usePreset(CH, 7);
      eq(swing(), 67, 'Shake S7 is triplet swing');
      eq(G.view(CH).presets.map(p => p.on), [false, false, false, false, false, true]);
      eq(G.view(BD).value, 67, 'the swing belongs to the pattern: every track shows it');
      G.setShown(CH, 200);  eq(swing(), 80, 'the swing ends at 80 %');
      G.setShown(CH, 50);   eq(swing(), 50);
      G.setTemplate(CH, 'push');
      eq(G.view(CH).presets.map(p => p.value), [57, 56, 60, 58, 63, 61], 'Push S2–S7 as swing');
      O.setFlags(S.pattern.raw, CH, 0, O.getFlags(S.pattern.raw, CH, 0) | AR_TRIG_SWING);
      eq(G.view(CH).key, 'customSwing', 'swing trigs changed by hand are neither');
      ok(G.groups(CH)[0].items.some(i => i.key === 'customSwing') && !G.groups(BD)[0].items.some(i => i.key === 'customSwing'));
      G.setTemplate(CH, 'none');
      eq(swingTrigs(64).reduce((a, b) => a + b), 0, 'None: no swing trigs');
      eq(G.view(CH).key, 'none');

      // Trip and Clave are micro-timing — worked out by hand: factor × p × 24 units, rounded.
      // They take the swing trigs off, so the pattern's swing is not added on top.
      G.setTemplate(CH, 'shake');
      set('tripB', 6);  eq(micro(4), [0, -12, 12, 12], 'Trip B S6');
      eq(swingTrigs(64).reduce((a, b) => a + b), 0, 'a micro-timing shape has no swing trigs');
      eq(G.view(CH).key, 'tripB');
      eq(pct(G.view(CH).value), 75, 'shown on the swing scale: 1/2 of a step is 75 %');
      set('claveA', 4); eq(micro(8), [0, 5, 10, 0, 5, 10, 0, 5], 'Clave A S4');
      set('claveC', 5); eq(micro(16), [0, 8, 12, 0, 8, 12, 0, 8, 0, 8, 12, 0, 8, 12, 0, 8], 'Clave C S5 repeats every half bar');
      set('claveD', 6); eq(micro(8), [0, 3, 12, 0, 3, 12, 0, 0], 'Clave D S6');
      set('claveE', 7); eq(micro(8), [0, 5, 13, 0, 3, 13, 0, 3], 'Clave E S7');

      // Every Timing of the module has its Shuffles 2–7 exactly once (1 is straight).
      const shapes = G.shapes();
      eq(shapes.map(sh => sh.name).join(', '),
         'Shuffle (Shake), Push, Trip A, Trip B, Trip C, Trip D, Clave A, Clave B, Clave C, Clave D, Clave E');
      for (const timing of ['shake', 'push', 'trip', 'clave']) {
        const shuffles = shapes.filter(sh => sh.key.startsWith(timing)).flatMap(sh => sh.presets.map(p => p.shuffle));
        eq(shuffles.sort(), [2, 3, 4, 5, 6, 7], timing + ': one shape and amount per Shuffle');
      }

      // The Trip settings are the tuplet shuffles of earlier versions: the four
      // sixteenths of a beat on slots of an n-tuplet, offset = 96·slot/n − 24·j.
      let tuplets = 0;
      for (const sh of shapes) for (const p of sh.presets) {
        if (!p.pat) continue;
        const slots = [...p.pat].map((c, i) => (c === 'x' ? i : -1)).filter(i => i >= 0);
        set(sh.key, p.shuffle);
        eq(micro(4), slots.map((sl, j) => Math.round(96 * sl / p.pat.length - 24 * j)), sh.name + ' S' + p.shuffle + ' = ' + p.pat);
        tuplets++;
      }
      eq(tuplets, 6, 'all six tuplet shuffles are Trip settings');

      // The amount ends where the step that moves most reaches the µT range:
      // the shape keeps its proportions, no single step is clamped.
      eq(shapes.filter(sh => sh.kind === 'swing').map(sh => sh.key), ['shake', 'push'], 'the two with factors 0 and 1 only');
      const ends = [];
      for (const sh of shapes.filter(sh => sh.kind === 'shape')) {
        G.setTemplate(CH, sh.key);
        G.setAmount(CH, 1000);
        eq(S.ui.groove[CH].amt, sh.max, sh.name + ': amount stops at its maximum');
        const got = micro(sh.factors.length);
        eq(got, sh.factors.map(f => Math.round(f * sh.max / 100 * 24)), sh.name + ' at its maximum is still the shape');
        const peak = Math.max(...got.map(Math.abs));
        ok(peak <= 23 && peak >= 22, sh.name + ': the largest move is at the µT limit (' + peak + ')');
        ok(sh.presets.every(p => p.amt < sh.max), sh.name + ': its settings are inside the range');
        const v = G.view(CH);
        eq([v.min, v.max, v.step], [50, Math.floor(50 + sh.max / 2), 1], sh.name + ': the slider moves in whole percents');
        G.setShown(CH, v.max);
        eq(S.ui.groove[CH].amt, (v.max - 50) * 2, sh.name + ': its end is the last whole percent in range');
        G.setShown(CH, 55.4);
        eq(S.ui.groove[CH].amt, 10, sh.name + ': anything from the slider is a whole percent');
        ends.push(v.max);
      }
      eq(ends, [73, 97, 65, 57, 73, 61, 65, 61, 59], 'Trip A–D and Clave A–E end at these percentages');

      // A session saved before the shapes: 'shape3' (xx--xx) at 60 % is Trip A at 60 % of 1/3.
      G.setTemplate(CH, 'tripA');
      G.setAmount(CH, 20);
      const bytes = micro(16);
      const saved = G.serialize(S.ui.groove);
      saved[CH].tpl = 'shape3'; saved[CH].amt = 60;
      G.restore(JSON.parse(JSON.stringify(saved)));
      eq(S.ui.groove[CH].tpl, 'tripA', 'the old shuffle is read as its Trip shape');
      ok(Math.abs(S.ui.groove[CH].amt - 20) < 1e-9, 'at the same strength: ' + S.ui.groove[CH].amt);
      G.setAmount(CH, S.ui.groove[CH].amt);
      eq(micro(16), bytes, 'and the timing is unchanged');
      G.setShown(CH, 50);
      eq(micro(4), [0, 0, 0, 0], '50 % is straight');

      // Shake and Push were micro-timing for a day: such a session loses that
      // micro-timing again (they are swing trigs now) and keeps no state.
      G.setTemplate(CH, 'none');
      O.setField(S.pattern.raw, CH, 1, 'micro', 8 + 2);            // step 2: 2 by hand + 8 from the old Shake
      const baseline = new Array(64).fill(0); baseline[1] = 2;
      G.restore({ [CH]: { tpl: 'shake', amt: 100 / 3, base: baseline } });
      eq(micro(4), [0, 2, 0, 0], 'the timing set by hand is left');
      ok(!S.ui.groove[CH] || S.ui.groove[CH].tpl === 'none', 'no micro-timing feel is engaged');

      // The other templates keep whole-number amounts in their own ranges.
      G.setTemplate(CH, 'pullQ'); G.setAmount(CH, -33.7); eq(S.ui.groove[CH].amt, -33);
      G.setAmount(CH, -500);                              eq(S.ui.groove[CH].amt, -100);
      G.setTemplate(CH, 'human'); G.setAmount(CH, -5);    eq(S.ui.groove[CH].amt, 0);
    } finally {
      AR.newPattern();
    }
  });

  test('groove controls: Shake and Push set the pattern\'s swing, a micro-timing shape has its own amount', () => {
    const S = AR.state;
    const panel = () => S.ui.openTrackPanel.el;
    const micro = () => [0, 1, 2, 3].map(s => { const v = O.getField(S.pattern.raw, CH, s, 'micro'); return v > 31 ? v - 64 : v; });
    const pick = (key) => {
      const sel = panel().querySelector('.ts-select');
      sel.value = key;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const presets = () => [...panel().querySelectorAll('.ts-preset')];
    const slider = () => panel().querySelector('.ts-range');
    const readout = () => panel().querySelector('.ts-groove-val').textContent;
    try {
      AR.newPattern();
      openTrackSettingsPanel(CH);
      const names = [...panel().querySelectorAll('.ts-select optgroup')].map(g => g.label + ': ' + g.children.length);
      eq(names, ['Stolperbeats timings (swing trigs): 2', 'Stolperbeats timings (micro-timing): 9',
                 'Pull to anchors (±): 2', 'Random (0–100%): 1']);

      // a new track has the Rytm's default swing trigs: Shake, at the pattern's swing
      eq(panel().querySelector('.ts-select').value, 'shake');
      eq([slider().min, slider().max, slider().step, slider().value], ['50', '80', '1', '50']);
      eq(presets().map(b => b.textContent), ['S2', 'S3', 'S4', 'S5', 'S6', 'S7']);
      presets()[5].click();                              // S7: triplet swing
      eq(S.pattern.raw[SWING_AMOUNT_OFFSET], 17, 'S7 sets the pattern\'s swing to 67 %');
      eq(readout(), '67%');
      eq(presets().map(b => b.classList.contains('on')), [false, false, false, false, false, true]);
      eq(micro(), [0, 0, 0, 0], 'no micro-timing is written');
      ok(AR.ui.metaEl.textContent.includes('67%'), 'the pattern\'s Swing field shows it');
      slider().value = '60';
      slider().dispatchEvent(new Event('input', { bubbles: true }));
      eq(S.pattern.raw[SWING_AMOUNT_OFFSET], 10, 'the slider is the pattern\'s swing');
      eq(presets().map(b => b.classList.contains('on')), [false, false, true, false, false, false], '60 % is S4');

      pick('tripA');                                     // micro-timing: its own amount, swing trigs off
      eq(presets().map(b => b.textContent), ['S3', 'S4', 'S5'], 'Trip A is three of the module\'s Shuffles');
      eq(presets().map(b => b.classList.contains('on')), [true, false, false], 'it starts at the first of them');
      eq([slider().min, slider().max, slider().step], ['50', '73', '1'], 'the slider covers the shape\'s range in whole percents');
      eq(readout(), '55.6%');
      eq(S.pattern.raw[SWING_AMOUNT_OFFSET], 10, 'the pattern\'s swing is left alone');
      presets()[2].click();                              // S5 = 1/3 of a step
      eq(micro(), [0, -8, 16, 8], 'S5 sets the exact amount');
      eq(presets().map(b => b.classList.contains('on')), [false, false, true]);
      eq(readout(), '66.7%');
      ok(AR.history.canUndo(), 'and is an undo step');
      slider().value = '55';                             // dragging: any amount in between
      slider().dispatchEvent(new Event('input', { bubbles: true }));
      eq(S.ui.groove[CH].amt, 10);
      eq(micro(), [0, -2, 5, 2]);
      eq(presets().filter(b => b.classList.contains('on')).length, 0, 'no setting is marked between two of them');
      eq(readout(), '55%');

      pick('pullQ');                                     // the other templates keep their ±100 % slider
      eq([slider().min, slider().max, slider().step], ['-100', '100', '1']);
      eq(presets().length, 0);

      pick('none');
      ok(slider().disabled && presets().length === 0, 'None: nothing to set');
      eq(micro(), [0, 0, 0, 0]);
    } finally {
      closeTrackPanel();
      AR.newPattern();
    }
  });

  // ── .syx files ──
  test('file: a kit saved next to a stored pattern goes to that slot, not to the workbuffer', () => {
    const S = AR.state, B = S.bank;
    const saved = localStorage.getItem(AR.sessionKey);
    try {
      AR.newPattern();
      const wbKit = S.pattern.kit;
      const fileKit = wbKit.slice(); fileKit[KIT_TRACKS_BASE + 5] ^= 0x01;       // any difference will do
      const pat = buildSysexMessage(fresh(), { devId: 0, dumpId: AR_SYSEX_DUMP_ID_PATTERN, verHi: 1, verLo: 1, objNr: 2 });
      const kit = buildSysexMessage(fileKit, { devId: 0, dumpId: AR_SYSEX_DUMPX_ID_KIT, verHi: 1, verLo: 1, objNr: 0 });
      const bytes = new Uint8Array(pat.length + kit.length);
      bytes.set(pat); bytes.set(kit, pat.length);
      AR.loadSyxBytes(bytes);
      eq(S.pattern.name, 'A03');
      ok(AR.history.sameBytes(S.pattern.kit, fileKit), 'the open slot shows the file\'s kit');
      AR.bank.activate('wb');
      ok(AR.history.sameBytes(S.pattern.kit, wbKit), 'the workbuffer kept its own kit');
      AR.bank.activate(2);
      ok(AR.history.sameBytes(S.pattern.kit, fileKit), 'and the slot gets its kit back');
    } finally {
      B.entries.clear(); B.active = 'wb'; B.selected.clear();
      if (saved === null) localStorage.removeItem(AR.sessionKey); else localStorage.setItem(AR.sessionKey, saved);
    }
  });

  test('file: a file without usable Rytm data says so and leaves the sound pool alone', () => {
    const S = AR.state;
    AR.newPattern();
    const sound = new Uint8Array(AR_SOUND_V5_SZ);
    S.pattern.soundPool.set(3, sound);
    // SysEx from another device
    AR.loadSyxBytes(Uint8Array.from([0xF0, 0x7E, 0x00, 0x06, 0x01, 0xF7]));
    ok(/No Analog Rytm data/.test(AR.log[AR.log.length - 1].msg), 'reported: ' + AR.log[AR.log.length - 1].msg);
    ok(S.pattern.soundPool.get(3) === sound, 'pool kept');
    // A Rytm pattern dump that fails its checks (cut short)
    const pat = buildSysexMessage(fresh(), { devId: 0, dumpId: AR_SYSEX_DUMPX_ID_PATTERN, verHi: 1, verLo: 1, objNr: 0 });
    const cut = new Uint8Array(200);
    cut.set(pat.subarray(0, 199)); cut[199] = 0xF7;
    const name = S.pattern.name, raw = S.pattern.raw;
    AR.loadSyxBytes(cut);
    ok(/Nothing was loaded/.test(AR.log[AR.log.length - 1].msg), 'reported: ' + AR.log[AR.log.length - 1].msg);
    ok(S.pattern.soundPool.get(3) === sound, 'pool put back after a rejected pattern');
    ok(S.pattern.raw === raw && S.pattern.name === name, 'open pattern untouched');
    // A good pattern file does replace the pool
    AR.loadSyxBytes(pat);
    eq(S.pattern.name, 'Workbuffer');
    eq(S.pattern.soundPool.size, 0, 'pool emptied for the file\'s pattern');
    AR.newPattern();
  });

  test('midi: realtime bytes inside a SysEx dump are skipped, another status byte drops it', () => {
    const S = AR.state;
    AR.newPattern();
    const r = fresh(); O.setTrigOn(r, BD, 0, true);
    const pat = buildSysexMessage(r, { devId: 0, dumpId: AR_SYSEX_DUMPX_ID_PATTERN, verHi: 1, verLo: 1, objNr: 0 });
    // the dump in two chunks, with MIDI clock (F8) and active sensing (FE) in between its bytes
    const noisy = [];
    pat.forEach((b, i) => { noisy.push(b); if (i % 500 === 250) noisy.push(0xF8); if (i === 1000) noisy.push(0xFE); });
    const bytes = Uint8Array.from(noisy);
    onMidiMessage({ data: bytes.subarray(0, 4000) });
    onMidiMessage({ data: bytes.subarray(4000) });
    eq(S.pattern.name, 'Workbuffer', 'the dump was accepted');
    ok(O.isOn(S.pattern.raw, BD, 0), 'with its content intact');
    // a SysEx cut off by a note-on is dropped, and the next complete one is still read
    AR.newPattern();
    onMidiMessage({ data: Uint8Array.from([...pat.subarray(0, 300), 0x90, 60, 100]) });
    ok(!S.midi.inSysex && S.pattern.name === 'New', 'cut-off dump dropped');
    onMidiMessage({ data: pat });
    eq(S.pattern.name, 'Workbuffer');
    AR.newPattern();
  });

  test('grid: a trig clicked onto a swing-marked step gets the same flags as one set through ops', () => {
    AR.newPattern();
    const cell = (s, t) => document.querySelector('#grid .track-row[data-track="' + t + '"] .step[data-step="' + s + '"]');
    const viaOps = fresh();
    O.setTrigOn(viaOps, BD, 1, true);
    cell(1, BD).click();                                    // step 2: swing-marked on a new pattern
    const got = O.getFlags(AR.state.pattern.raw, BD, 1);
    eq(got, O.getFlags(viaOps, BD, 1));
    ok(got & AR_TRIG_ENV_PL_SW, 'the ENV switch of the track default is there');
    ok(got & AR_TRIG_SWING, 'and the swing mark is kept');
    cell(1, BD).click();
    eq(O.getFlags(AR.state.pattern.raw, BD, 1) & AR_TRIG_ENABLE, 0, 'second click turns it off');
    // a lock trig (alt-click) on a swing-marked step also starts from the track default
    cell(3, BD).dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true, cancelable: true }));
    const lf = O.getFlags(AR.state.pattern.raw, BD, 3);
    ok((lf & AR_TRIG_ENABLE) && (lf & AR_TRIG_ENV_PL_SW) && !(lf & (AR_TRIG_SYN_PL_SW | AR_TRIG_SMP_PL_SW)), 'lock trig keeps ENV, drops SYN/SMP');
    AR.newPattern();
  });

  test('step panel: the top of a ± range or a frequency is a value; TRK is the position after it', () => {
    AR.newPattern();
    const raw = () => AR.state.pattern.raw;
    const TUN = 1;                                          // BD HARD TUN: ±32 in half steps
    const cfg = buildParamDisplayConfig(PLOCK_INFO[TUN], 'SRC', TUN, 0, 'TUN');
    eq([cfg.displayFn(cfg.pMax - 1), cfg.displayFn(cfg.pMax)], ['+32.00', 'TRK']);
    const set = buildParamOnChange(cfg, PLOCK_INFO[TUN], BD, 0, TUN);
    set(cfg.pMax - 1);
    eq(O.getLock(raw(), BD, 0, TUN), { value: 96, fine: null }, 'the maximum is stored as a lock');
    set(cfg.pMax);
    eq(O.getLock(raw(), BD, 0, TUN), null, 'TRK removes the lock');
    const f = buildParamDisplayConfig(PLOCK_INFO[1], 'SRC', 1, 33, 'OSC1');      // HH LAB oscillator frequency
    eq([f.displayFn(f.pMax - 1), f.displayFn(f.pMax)], ['16256Hz', 'TRK']);
    const setF = buildParamOnChange(f, PLOCK_INFO[1], CH, 0, 1);
    setF(f.pMax - 1);
    eq(O.getLock(raw(), CH, 0, 1), { value: 127, fine: null });
    setF(f.pMax);
    eq(O.getLock(raw(), CH, 0, 1), null);
    AR.newPattern();
  });

  test('length: drawing a pattern never writes to it; normal mode with master length INF plays the tracks\' own length', () => {
    AR.newPattern();
    const raw = AR.state.pattern.raw;
    const cell = (s, t) => document.querySelector('#grid .track-row[data-track="' + t + '"] .step[data-step="' + s + '"]');
    writeU16BE(raw, MASTER_LENGTH_OFFSET, 1);                // INF: no normal-mode length
    const before = raw.slice();
    AR.rerender();
    ok(AR.history.sameBytes(raw, before), 'rendering left the bytes alone');
    eq(patternTrackSteps(raw, BD), 16, 'the tracks\' own 16 steps');
    ok(/Len: 16\/16/.test(document.getElementById('pattern-meta').textContent), 'meta bar shows 16: ' + document.getElementById('pattern-meta').textContent);
    ok(!cell(15, BD).classList.contains('inactive') && cell(16, BD).classList.contains('inactive'), 'grid ends after step 16');
    writeU16BE(raw, MASTER_LENGTH_OFFSET, 32);               // a real normal-mode length wins
    eq(patternTrackSteps(raw, 3), 32);
    raw[SCALE_MODE_OFFSET] = 1;                              // advanced: each track its own
    raw[4 + 3 * AR_TRACK_V5_SZ + NUM_STEPS_OFFSET] = 12;
    eq([patternTrackSteps(raw, 3), patternTrackSteps(raw, 4)], [12, 16]);
    eq(O.describe(raw).tracks[3].steps, 12);
    AR.newPattern();
  });

  test('scale: ADV → NRM says that it overwrites the track lengths, and undo brings them back', () => {
    AR.newPattern();
    const raw = AR.state.pattern.raw;
    const len = (t) => raw[4 + t * AR_TRACK_V5_SZ + NUM_STEPS_OFFSET];
    raw[SCALE_MODE_OFFSET] = 1; raw[4 + 2 * AR_TRACK_V5_SZ + NUM_STEPS_OFFSET] = 12;
    AR.refreshAfterEdit();
    const field = [...document.querySelectorAll('#pattern-meta .meta-line > span')].find(n => /^Scale:/.test(n.textContent));
    ok(/overwritten/.test(field.title), 'the tooltip warns: ' + field.title);
    field.querySelector('.meta-arrow').click();
    eq([raw[SCALE_MODE_OFFSET], len(2)], [0, 16], 'normal mode, track 3 now 16 steps');
    ok(/1 track length set to 16 steps/.test(AR.log[AR.log.length - 1].msg), 'status: ' + AR.log[AR.log.length - 1].msg);
    AR.history.undo();
    eq([raw[SCALE_MODE_OFFSET], len(2)], [1, 12], 'undo restores mode and length');
    AR.newPattern();
  });

  test('preview: a master-length restart is scheduled on time for a slow track, and starts a new cycle', () => {
    const E = AR.audio._state;
    E.cycleCount = new Int32Array(12); E.firstPlayCycle = new Int8Array(12).fill(1);
    const M = 6 * 720;                                        // master length: 6 steps
    const ts = { stepDur: 2880, nSteps: 16, stepIdx: 0, nextTick: 0, lastTick: -1 };   // a track at 1/4×
    const played = [];
    const play = (ts, t, tick) => played.push([tick, ts.stepIdx]);
    // The look-ahead reaches just past the first master boundary; the track's
    // own next step (tick 5760) is still far outside it.
    AR.audio._advanceTrack(ts, 0, M, M + 100, play);
    eq(played, [[0, 0], [2880, 1], [M, 0]], 'restart from step 1 at the boundary, inside the look-ahead');
    eq([E.cycleCount[0], E.firstPlayCycle[0]], [1, 0], 'the restart counts as a new cycle');
    // a 6-step track at 1× under the same master length: its own loop end and
    // the boundary fall together and are counted once
    const fit = { stepDur: 720, nSteps: 6, stepIdx: 0, nextTick: 0, lastTick: -1 };
    AR.audio._advanceTrack(fit, 1, M, 2 * M + 1, play);
    eq(E.cycleCount[1], 2, 'two loops played, two cycles counted');
    // no master length: the track simply runs on
    const free = { stepDur: 2880, nSteps: 16, stepIdx: 0, nextTick: 0, lastTick: -1 };
    played.length = 0;
    AR.audio._advanceTrack(free, 2, 0, M + 100, play);
    eq(played, [[0, 0], [2880, 1]]);
  });

  test('swing: any step that carries the swing flag is delayed, in the preview rule and in the MIDI export', () => {
    AR.newPattern();
    const raw = AR.state.pattern.raw;
    raw[SWING_AMOUNT_OFFSET] = 16;                            // 66 %
    eq(Math.round(patternSwingDelay(AR_TRIG_SWING, 16, 720)), 230);
    eq(patternSwingDelay(0, 16, 720), 0, 'no flag, no delay');
    eq(patternSwingDelay(AR_TRIG_SWING, 0, 720), 0, 'swing 50 %, no delay');
    // step 2 carries the flag on a new pattern; step 3 gets it here
    AR.applyOps([{ op: 'trig', track: 'BD', step: 2, on: true }, { op: 'trig', track: 'BD', step: 3, on: true, swing: true },
                 { op: 'trig', track: 'BD', step: 5, on: true }]);
    eq(AR.midiExport._trackNotes(BD).events.map(e => e.tick), [720 + 230, 1440 + 230, 2880],
       'steps 2 and 3 swing, step 5 (no flag) does not');
    AR.newPattern();
  });

  test('preview: choke groups are the track pairs that share a voice', () => {
    const g = AR.audio._chokeGroup;
    const [RS, CP, BT, LT, MT, HT, OH, CY, CB] = [2, 3, 4, 5, 6, 7, 9, 10, 11];
    ok(g(RS) && g(RS) === g(CP), 'RS / CP');
    ok(g(MT) && g(MT) === g(HT), 'MT / HT');
    ok(g(CH) && g(CH) === g(OH), 'CH / OH');
    ok(g(CY) && g(CY) === g(CB), 'CY / CB');
    eq([g(BD), g(1), g(BT), g(LT)], [0, 0, 0, 0], 'BD, SD, BT and LT have a voice each');
    eq(new Set([g(RS), g(MT), g(CH), g(CY)]).size, 4, 'four separate groups');
  });

  test('preview: a tempo change keeps the position; the playhead shows the step the scheduler started', () => {
    const E = AR.audio._state;
    E.bpm = 120; E.tickDur = 60 / (120 * 2880); E.startTime = 10;
    const posBefore = (12 - E.startTime) / E.tickDur;                  // 2 s in at 120 BPM
    AR.audio._retime(60, 12);
    eq(E.bpm, 60);
    ok(Math.abs((12 - E.startTime) / E.tickDur - posBefore) < 1e-6, 'same tick position right after the change');
    ok(Math.abs((13 - E.startTime) / E.tickDur - (posBefore + 2880)) < 1e-6, 'and half the pace from there');
    // a 16-step loop that was shortened to 3 steps while playing: 0 1 2 0 …
    const sched = [{ tick: 0, step: 0 }, { tick: 720, step: 1 }, { tick: 1440, step: 2 }, { tick: 2160, step: 0 }];
    eq(AR.audio._stepShowing(sched.slice(), -5), -1, 'nothing before the first step');
    eq([800, 1500, 2200].map(tick => AR.audio._stepShowing(sched.slice(), tick)), [1, 2, 0]);
  });

  test('export: master restart cuts a track that does not fit; conditional trigs can be left out', () => {
    AR.newPattern();
    const raw = AR.state.pattern.raw, X = AR.midiExport;
    const SD = 1, RS = 2, CP = 3;
    const steps = (t, n) => { raw[4 + t * AR_TRACK_V5_SZ + NUM_STEPS_OFFSET] = n; };
    raw[SCALE_MODE_OFFSET] = 1; writeU16BE(raw, MASTER_LENGTH_OFFSET, 16);
    steps(SD, 12); steps(RS, 8);
    AR.applyOps([{ op: 'trig', track: 'SD', step: 1, on: true }, { op: 'trig', track: 'RS', step: 1, on: true },
                 { op: 'trig', track: 'CP', step: 1, on: true }, { op: 'trig', track: 'CP', step: 5, on: true },
                 { op: 'cond', track: 'CP', step: 5, value: '1:2' }]);
    const sd = X._trackNotes(SD);
    eq([sd.loopTicks, sd.events.map(e => e.tick)], [16 * 720, [0, 12 * 720]], '12 steps under a 16-step master: one master cycle');
    eq(X._trackNotes(RS).loopTicks, 8 * 720, '8 steps fit twice: its own loop');
    writeU16BE(raw, MASTER_LENGTH_OFFSET, 1);                          // INF: no restart
    eq(X._trackNotes(SD).loopTicks, 12 * 720);
    const was = X._cfg.conditional;
    try {
      X._cfg.conditional = true;
      eq(X._trackNotes(CP).events.length, 2, 'all trigs by default');
      X._cfg.conditional = false;
      eq(X._trackNotes(CP).events.map(e => e.tick), [0], 'the 1:2 trig is left out');
      raw[4 + CP * AR_TRACK_V5_SZ + TRIG_PROBABILITY_OFFSET] = 50;
      eq(X._trackNotes(CP), null, 'and so is every trig of a track with 50 % probability');
    } finally { X._cfg.conditional = was; }
    AR.newPattern();
  });

  test('grid: a step that keeps locks after its trig was turned off is marked; Clear empties it', () => {
    AR.newPattern();
    const raw = AR.state.pattern.raw;
    const cell = (s, t) => document.querySelector('#grid .track-row[data-track="' + t + '"] .step[data-step="' + s + '"]');
    AR.applyOps([{ op: 'trig', track: 'BD', step: 3, on: true }, { op: 'lock', track: 'BD', step: 3, param: 'AMP.VOL', value: 50 },
                 { op: 'velocity', track: 'BD', step: 3, value: 90 }]);
    ok(!cell(2, BD).classList.contains('kept-data'), 'a step with a trig is not marked');
    cell(2, BD).click();                                      // trig off: the lock and the velocity stay
    eq(O.getLock(raw, BD, 2, 0x1F), { value: 50, fine: null });
    ok(cell(2, BD).classList.contains('kept-data'), 'now it is');
    ok(/locks kept/.test(cell(2, BD).title), 'and the tooltip says why');
    ok(!cell(4, BD).classList.contains('kept-data'), 'an empty step is not marked');
    openStepPanel(BD, 2);
    const btn = document.querySelector('.step-panel .sp-clear-btn');
    ok(btn, 'the step panel offers Clear');
    btn.click();
    eq([O.getLock(raw, BD, 2, 0x1F), O.getField(raw, BD, 2, 'velocity'), O.holdsData(raw, BD, 2)], [null, 0xFF, false]);
    ok(!cell(2, BD).classList.contains('kept-data'), 'mark gone');
    ok(O.getFlags(raw, BD, 3) & AR_TRIG_SWING, 'a swing mark alone is not data');
    ok(!O.holdsData(raw, BD, 3));
    AR.history.undo();
    eq(O.getLock(raw, BD, 2, 0x1F), { value: 50, fine: null }, 'undo brings the step back');
    AR.newPattern();
  });

  if (window.__plockExtraTests) window.__plockExtraTests({ test, eq, ok, fresh, O });

  // ── Bank editing against a fake Rytm ──
  // The fake answers stored pattern (0x64) and kit (0x62) requests and stores
  // pattern dumps (0x54) sent to slots — through handleSysex, the same path
  // real replies take.  confirm() and file downloads are stubbed for the run.
  function FakeRytm(blank, kit) {
    const patterns = new Map(), sent = [];
    for (let i = 0; i < 128; i++) patterns.set(i, blank.slice());
    const reply = (syx) => setTimeout(() => handleSysex(syx, false), fake.replyDelay);
    const fake = {
      patterns, sent,
      replyDelay: 2,         // ms until a request is answered
      dropWrites: false,     // true: pattern dumps are ignored, so the read-back differs
      output: {
        send(msg) {
          msg = Uint8Array.from(msg); sent.push(msg);
          const id = msg[6], nr = msg[9];
          if (id === 0x64) reply(buildSysexMessage(patterns.get(nr), { devId: 0, dumpId: 0x54, verHi: 1, verLo: 1, objNr: nr }));
          else if (id === 0x62) reply(buildSysexMessage(kit, { devId: 0, dumpId: 0x52, verHi: 1, verLo: 1, objNr: nr }));
          else if (id === 0x54 && !fake.dropWrites) patterns.set(nr, decodeSysex7to8(msg));
        },
      },
    };
    return fake;
  }

  // Run fn(fake) with the fake Rytm connected and confirm() / downloads
  // stubbed; the bank working set is emptied again afterwards.
  async function withFakeRytm(fn) {
    const S = AR.state, B = S.bank;
    AR.newPattern();
    const fake = FakeRytm(blank, S.pattern.kit.slice());
    const realOut = S.midi.output, realConfirm = window.confirm, realURL = URL.createObjectURL;
    const realClick = HTMLAnchorElement.prototype.click;
    fake.downloads = [];
    S.midi.output = fake.output;
    window.confirm = () => true;
    URL.createObjectURL = (b) => { fake.downloads.push(b); return 'blob:test'; };
    HTMLAnchorElement.prototype.click = function () {};
    try { await fn(fake); }
    finally {
      S.midi.output = realOut; window.confirm = realConfirm; URL.createObjectURL = realURL;
      HTMLAnchorElement.prototype.click = realClick;
      B.selected.clear(); B.linked = false; B.staged.clear(); B.entries.clear(); B.active = 'wb';
      AR.newPattern();
    }
  }

  testAsync('bank: fetch, linked move + lock, undo together, write to test bank, copy back, write in place', () => withFakeRytm(async (fake) => {
    const S = AR.state, B = S.bank;
    const downloads = fake.downloads;
    // A01–A03 on the "Rytm": CH trig on step 5 with different velocities; A02
    // and A03 get extra locks first so their slot tables differ from A01's.
    for (let i = 0; i < 3; i++) {
      const r = fake.patterns.get(i);
      O.apply(r, [{ op: 'trig', track: 'CH', step: 5, on: true }, { op: 'velocity', track: 'CH', step: 5, value: 60 + i * 10 }]);
      for (let k = 0; k < i * 2; k++) O.setLock(r, 1, 0, 0x10 + k, 5);
    }
    {
      B.bank = 0;
      ok(await AR.bank.fetchSlots([0, 1, 2]), 'fetch ok');
      ok(AR.bank.has(0) && AR.bank.has(2) && !AR.bank.edited(1), 'fetched and clean');
      AR.bank.activate(0);
      eq(S.pattern.name, 'A01');
      B.selected = new Set([0, 1, 2]); B.linked = true;

      // linked move (ops path) and linked lock (diff path)
      AR.applyOps([{ op: 'move', track: 'CH', from: 5, to: 6 }]);
      writePlock(8, 0x14, 5, 90); AR.refreshAfterEdit();
      for (const k of [1, 2]) {
        const raw = AR.bank.view(k).raw;
        ok(O.isOn(raw, 8, 5) && !O.isOn(raw, 8, 4), slotName(k) + ' trig moved');
        eq(O.getField(raw, 8, 5, 'velocity'), 60 + k * 10, slotName(k) + ' kept its own velocity');
        eq(O.getLock(raw, 8, 5, 0x14), { value: 90, fine: null }, slotName(k) + ' got the lock');
        ok(AR.bank.edited(k), slotName(k) + ' marked edited');
      }
      // undo twice: lock, then move — on all three
      AR.history.undo(); AR.history.undo();
      for (const k of [0, 1, 2]) {
        const raw = AR.bank.view(k).raw;
        ok(O.isOn(raw, 8, 4) && !O.isOn(raw, 8, 5) && !O.getLock(raw, 8, 5, 0x14), slotName(k) + ' back to original');
        ok(!AR.bank.edited(k), slotName(k) + ' clean again');
      }
      AR.history.redo(); AR.history.redo();
      ok(O.getLock(AR.bank.view(2).raw, 8, 5, 0x14), 'redo reaches followers');

      // write A01–A03 → H01–H03
      B.linked = false;
      await AR.bank.writeToTestBank();
      eq(downloads.length, 1, 'backup downloaded before writing');
      for (const k of [0, 1, 2]) {
        ok(AR.history.sameBytes(fake.patterns.get(112 + k), AR.bank.view(k).raw), 'H0' + (k + 1) + ' holds A0' + (k + 1));
        ok(O.isOn(fake.patterns.get(k), 8, 4), 'original A0' + (k + 1) + ' untouched');
      }
      eq([...B.staged.keys()], [112, 113, 114]);
      eq(AR.bank.view(112).writeState, 'written');

      // tweak H02 "on the hardware", then copy back
      O.apply(fake.patterns.get(113), [{ op: 'trig', track: 'BD', step: 1, on: true }]);
      B.selected.clear();
      await AR.bank.copyTestBack();
      eq(downloads.length, 2, 'second backup');
      ok(O.isOn(fake.patterns.get(1), 0, 0), 'A02 got the hardware tweak');
      ok(O.getLock(fake.patterns.get(2), 8, 5, 0x14), 'A03 got the edit');
      eq(B.staged.size, 0);
      ok(!AR.bank.edited(1) && O.isOn(AR.bank.view(1).raw, 0, 0), 'local A02 updated and clean');

      // write in place: open slot only
      AR.bank.activate(2);
      AR.applyOps([{ op: 'trig', track: 'SD', step: 9, on: true }]);
      ok(AR.bank.edited(2));
      await AR.bank.writeInPlace();
      ok(O.isOn(fake.patterns.get(2), 1, 8), 'A03 written in place');
      ok(!AR.bank.edited(2), 'A03 clean after write');
      // a pattern with a different kit number than the edit source keeps its own
      eq(fake.patterns.get(2)[KIT_NUMBER_OFFSET], blank[KIT_NUMBER_OFFSET]);
    }
  }));
  function slotName(k) { return patternSlotName(k); }

  testAsync('bank: a hardware tweak copied back is not replayed on linked slots', () => withFakeRytm(async (fake) => {
    const S = AR.state, B = S.bank;
    ok(await AR.bank.fetchSlots([0, 1]), 'fetch ok');
    AR.bank.activate(1);                                     // A02 open, A01 follows
    B.selected = new Set([0, 1]); B.linked = true;
    AR.applyOps([{ op: 'trig', track: 'CH', step: 5, on: true }]);
    ok(O.isOn(AR.bank.view(0).raw, 8, 4), 'the linked edit reached A01');
    await AR.bank.writeToTestBank();                         // → H01, H02
    O.apply(fake.patterns.get(113), [{ op: 'trig', track: 'BD', step: 1, on: true }]);   // tweak H02 only
    await AR.bank.copyTestBack();
    ok(O.isOn(S.pattern.raw, 0, 0), 'open A02 took its tweak');
    ok(!O.isOn(AR.bank.view(0).raw, 0, 0), 'A01 did not get A02\'s tweak');
    ok(!AR.bank.edited(0) && !AR.bank.edited(1), 'both clean');
  }));

  testAsync('bank: a write the Rytm did not take keeps the local edit and can be repeated', () => withFakeRytm(async (fake) => {
    const S = AR.state, B = S.bank;
    ok(await AR.bank.fetchSlots([0]), 'fetch ok');
    AR.bank.activate(0);
    AR.applyOps([{ op: 'trig', track: 'SD', step: 9, on: true }]);
    fake.dropWrites = true;                                  // the read-back returns the old slot
    await AR.bank.writeInPlace();
    ok(O.isOn(S.pattern.raw, 1, 8), 'local edit kept after a mismatch');
    ok(AR.bank.edited(0), 'A01 still differs from the Rytm');
    eq(AR.bank.view(0).writeState, 'mismatch');
    fake.dropWrites = false;
    await AR.bank.writeInPlace();                            // the retry sends the edit, not the read-back
    ok(O.isOn(fake.patterns.get(0), 1, 8), 'retry wrote the edit');
    ok(!AR.bank.edited(0), 'clean after the retry');
    eq(AR.bank.view(0).writeState, 'written');
    // test bank: only a verified write is staged for copying back
    fake.dropWrites = true;
    await AR.bank.writeToTestBank();
    eq(B.staged.size, 0, 'an unverified test write is not staged');
  }));

  testAsync('midi: the second reply to a re-sent request is dropped, not loaded over the open pattern', () => withFakeRytm(async (fake) => {
    const S = AR.state;
    const openRaw = S.pattern.raw, openName = S.pattern.name;
    O.apply(fake.patterns.get(5), [{ op: 'trig', track: 'BD', step: 1, on: true }]);
    fake.replyDelay = 150;                                   // slower than the timeout below → re-sent once at 100 ms
    const got = await AR.midiRequest('pattern', 5, { timeout: 100 });
    ok(O.isOn(got.raw, 0, 0), 'the first reply answered the request');
    // the second reply is still on its way: the next request for A06 must not take it for its answer
    fake.replyDelay = 2;
    O.apply(fake.patterns.get(5), [{ op: 'trig', track: 'SD', step: 1, on: true }]);
    const again = await AR.midiRequest('pattern', 5);
    ok(O.isOn(again.raw, 1, 0), 'the next request got a fresh answer, not the stray');
    ok(S.pattern.raw === openRaw && S.pattern.name === openName, 'open pattern untouched');
    eq(S.bank.active, 'wb');
  }));

  testAsync('midi: Get from AR and Load .syx ask before replacing a pattern whose edits exist only here', () => withFakeRytm(async (fake) => {
    const S = AR.state;
    let asked = 0, answer = false;
    window.confirm = () => { asked++; return answer; };        // withFakeRytm puts the real one back
    const pat = buildSysexMessage(fresh(), { devId: 0, dumpId: AR_SYSEX_DUMPX_ID_PATTERN, verHi: 1, verLo: 1, objNr: 0 });
    const sent = () => fake.sent.length;

    // an unedited pattern is replaced without a question
    let n = sent();
    requestPattern();
    eq([asked, sent() - n], [0, 4], 'no question for an unedited pattern');

    AR.applyOps([{ op: 'trig', track: 'BD', step: 1, on: true }]);
    const raw = S.pattern.raw;
    n = sent();
    requestPattern();
    eq([asked, sent() - n], [1, 0], 'asked, and nothing requested after Cancel');
    AR.loadSyxBytes(pat);
    eq(asked, 2, 'the file load asked too');
    ok(S.pattern.raw === raw && O.isOn(raw, BD, 0), 'file not loaded after Cancel');

    // the edit survives a reload of the page as an unsaved edit
    AR.saveSession();
    AR.newPattern();
    ok(AR.loadSession() && S.pattern.dirty, 'restored session is still marked edited');
    requestPattern();
    eq(asked, 3, 'asked for the restored pattern');

    // once the Rytm has the edit there is nothing to lose
    sendPatternToAR();
    n = sent();
    requestPattern();
    eq([asked, sent() - n], [3, 4], 'no question after Send to AR');

    // a further edit, and OK this time
    AR.applyOps([{ op: 'trig', track: 'SD', step: 5, on: true }]);
    answer = true;
    AR.loadSyxBytes(pat);
    eq(asked, 4);
    eq(S.pattern.name, 'Workbuffer', 'loaded after OK');

    // an edited bank slot that the file would replace
    AR.bank.addFromFile(2, fresh(), { devId: 0, verHi: 1, verLo: 1 });
    AR.bank.afterFileLoad(true);
    AR.applyOps([{ op: 'trig', track: 'CH', step: 3, on: true }]);
    answer = false;
    const slotPat = buildSysexMessage(fresh(), { devId: 0, dumpId: AR_SYSEX_DUMP_ID_PATTERN, verHi: 1, verLo: 1, objNr: 2 });
    AR.loadSyxBytes(slotPat);
    eq(asked, 5, 'asked for the edited slot');
    ok(O.isOn(S.pattern.raw, CH, 2), 'slot kept its edit after Cancel');
  }));

  if (window.Plock) test('adapter: Plock.apply on several slots is one joint undo step; unloaded slots are reported', () => {
    const B = AR.state.bank;
    try {
      AR.bank.addFromFile(0, fresh(), { devId: 0, verHi: 1, verLo: 1 });
      AR.bank.addFromFile(1, fresh(), { devId: 0, verHi: 1, verLo: 1 });
      AR.bank.afterFileLoad(true);
      eq(AR.state.pattern.name, 'A01');
      const out = Plock.apply({ slots: ['A01', 'A02', 'A09'], ops: [{ op: 'trig', track: 'OH', step: 3, on: true }] });
      eq(out.map(o => [o.slot, o.changed]), [['A01', true], ['A02', true], ['A09', false]]);
      ok(/not loaded/.test(out[2].error));
      ok(O.isOn(AR.bank.view(1).raw, 9, 2), 'A02 edited');
      eq(Plock.describe({ slot: 'A02' }).tracks[9].trigs, [{ step: 3 }]);
      Plock.undo();
      ok(!O.isOn(AR.bank.view(0).raw, 9, 2) && !O.isOn(AR.bank.view(1).raw, 9, 2), 'both undone');
      const dry = Plock.apply({ slots: ['A02'], dryRun: true, ops: [{ op: 'clear', track: 'OH', step: 3 }] });
      eq(dry[0].results[0].status, 'skipped');
      eq(Plock.status().open, 'A01');
    } finally {
      B.entries.clear(); B.active = 'wb'; B.selected.clear();
    }
  });

  if (window.Plock) test('adapter: an open slot whose kit is not known does not borrow the workbuffer\'s kit', () => {
    const B = AR.state.bank;
    try {
      AR.newPattern();                                               // workbuffer with the default kit
      const wb = Plock.describe({ slot: 'WB' }).tracks[0];
      ok(wb.machine, 'workbuffer machine names come from its kit');
      const named = wb.srcParams.map(p => p.split('=')[1]).find(n => n && n !== '-');
      eq(Plock.apply({ dryRun: true, ops: [{ op: 'lock', track: 'BD', step: 1, param: 'SRC.' + named, value: 10 }] })[0].ok, true);
      AR.bank.addFromFile(0, fresh(), { devId: 0, verHi: 1, verLo: 1 });
      AR.bank.afterFileLoad(true);                                   // A01 open; nothing known about its kit
      eq(Plock.describe({}).tracks[0].machine, null, 'no machine name from another pattern\'s kit');
      const res = Plock.apply({ ops: [{ op: 'lock', track: 'BD', step: 1, param: 'SRC.' + named, value: 10 }] });
      eq(res[0].ok, false, 'a machine parameter name is refused when the machine is unknown');
      eq(Plock.apply({ ops: [{ op: 'lock', track: 'BD', step: 1, param: 'SRC.P2', value: 10 }] })[0].ok, true);
    } finally {
      B.entries.clear(); B.active = 'wb'; B.selected.clear();
    }
  });

  if (window.Plock) test('adapter: undo reverts an apply that did not touch the open slot', () => {
    const B = AR.state.bank;
    try {
      for (const k of [0, 1, 2]) AR.bank.addFromFile(k, fresh(), { devId: 0, verHi: 1, verLo: 1 });
      AR.bank.afterFileLoad(true);                                     // A01 open
      AR.applyOps([{ op: 'trig', track: 'BD', step: 1, on: true }]);   // the user's own edit on A01
      Plock.apply({ slots: ['A02', 'A03'], ops: [{ op: 'trig', track: 'OH', step: 3, on: true }] });
      const u = Plock.undo();
      eq([u.undone, u.slots], [true, ['A02', 'A03']]);
      ok(!O.isOn(AR.bank.view(1).raw, 9, 2) && !O.isOn(AR.bank.view(2).raw, 9, 2), 'A02 and A03 reverted');
      ok(O.isOn(AR.state.pattern.raw, BD, 0), 'the edit on the open A01 is untouched');
      const r = Plock.redo();
      eq([r.redone, r.slots], [true, ['A02', 'A03']]);
      ok(O.isOn(AR.bank.view(1).raw, 9, 2) && O.isOn(AR.bank.view(2).raw, 9, 2), 'redo brings it back');
      // nothing of ours left to undo after this: it falls back to the open pattern
      Plock.undo();
      const f = Plock.undo();
      eq([f.undone, f.slots], [true, ['A01']]);
      ok(!O.isOn(AR.state.pattern.raw, BD, 0), 'then the open pattern\'s own edit');
    } finally {
      B.entries.clear(); B.active = 'wb'; B.selected.clear();
    }
  });

  Promise.all(groups).then(() => {
    AR.newPattern();
    try { localStorage.removeItem(AR.sessionKey); } catch (e) {}
    const failed = results.filter(r => !r.ok);
    window.__plockTests = { passed: results.length - failed.length, failed: failed.length, results };
    console.table(results);
    AR.setStatus('Self-tests: ' + (results.length - failed.length) + '/' + results.length + ' passed' +
      (failed.length ? ' — FAILED: ' + failed.map(f => f.name + ' (' + f.err + ')').join('; ') : ''),
      failed.length ? 'err' : 'ok');
  });
})();
