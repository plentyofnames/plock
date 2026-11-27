// ─── Plock self-tests ────────────────────────────────────────────────────────
// Open plock.html?test — this file is loaded after the app and checks the ops
// layer, undo history and bank logic on scratch copies of a blank pattern.
// Results: console table, the status bar, and window.__plockTests.
// (Leaves a blank "New" pattern open afterwards.)

(function () {
  'use strict';
  const results = [];
  const groups = [];
  function test(name, fn) {
    try { const r = fn(); if (r && r.then) { groups.push(r.then(() => results.push({ name, ok: true }), e => results.push({ name, ok: false, err: e.message }))); return; } results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, err: e.message }); }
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

  if (window.__plockExtraTests) window.__plockExtraTests({ test, eq, ok, fresh, O });

  Promise.all(groups).then(() => {
    AR.newPattern();
    const failed = results.filter(r => !r.ok);
    window.__plockTests = { passed: results.length - failed.length, failed: failed.length, results };
    console.table(results);
    AR.setStatus('Self-tests: ' + (results.length - failed.length) + '/' + results.length + ' passed' +
      (failed.length ? ' — FAILED: ' + failed.map(f => f.name + ' (' + f.err + ')').join('; ') : ''),
      failed.length ? 'err' : 'ok');
  });
})();
