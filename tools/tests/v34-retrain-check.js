#!/usr/bin/env node
'use strict';
// tools/tests/v34-retrain-check.js — V.34 §11.5 retrain and §11.6 renegotiation, SynthLink against
// SynthLink. Needs nothing built; bm-v34 [9] holds the same against BinModem.
//
//   node tools/tests/v34-retrain-check.js
//
// The cue first, on its own: each role's watch must fire on the far end's tone
// once it has stood more than 50 ms (§11.5.1.2, §11.5.2.2), and never on its own
// role's tone, on data, or on a tone that breaks off sooner. Then whole calls:
// either end asking, and a noise burst that leaves the receivers unable to hold
// the rate, after which both carry text again. A clean call never retrains. Last,
// §11.6's renegotiation begun by either end, whose S the other finds in data, and
// start-up bounds whose expiry is now a retrain; a lopsided call's retrain steps the
// symbol rate down. Then libv90modem's parity items: a
// lost S̄ answered all the same, a step down with 3 dB to spare, and a retrain at
// the ladder's lowest rung.

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const P = path.join(ROOT, 'vendor', 'src', 'dsp', 'protocols');
const { V34 } = require(path.join(P, 'V34'));
const { lineDirection } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

const SR = 8000;

// When `role`'s watch fires on `signal(n)`, in ms, or null within `secs`.
function firesAt(role, signal, secs = 1) {
  const m = new V34(role);
  for (let n = 0; n < secs * SR; n++) if (m._retrainWatch(signal(n))) return n * 1000 / SR;
  return null;
}
const tone = (f, a = 0.1) => (n) => a * Math.cos(2 * Math.PI * f * n / SR + 0.3);
// Tone A as §10.1.2.1 sends it: 1 dB under its 1800 Hz guard, which is at nominal.
const A = (n) => tone(2400, 0.1 * Math.pow(10, -1 / 20))(n) + tone(1800, 0.1)(n), B = tone(1200);

console.log('[the cue]');
{
  const t = firesAt('originate', A);
  ok(t !== null && t > 50 && t < 70, `call modem on tone A: after ${t && t.toFixed(1)} ms (more than 50)`);
  const u = firesAt('answer', B);
  ok(u !== null && u > 50 && u < 70, `answer modem on tone B: after ${u && u.toFixed(1)} ms`);
  ok(firesAt('originate', B) === null, 'call modem never on tone B, its own');
  ok(firesAt('answer', A) === null, 'answer modem never on tone A, its own');
  ok(firesAt('originate', tone(2400, 0.0005)) === null, 'a tone under −43 dBm0 is not a retrain');
  ok(firesAt('originate', tone(1800)) === null, 'the guard alone is not tone A');
  // 30 ms of tone, 20 ms off: never held for 50.
  const broken = (n) => ((n % 400) < 240 ? A(n) : 0);
  ok(firesAt('originate', broken, 2) === null, 'a tone that breaks before 50 ms does not fire');
}

/**
 * One SynthLink call in lockstep, each direction through `noisy(t)`'s noise.
 * Each end writes HELLO on ready and AFTER on retrained; `act(t, ends)` runs per block.
 */
function call(secs, noisy, act) {
  const o = new V34('originate'), a = new V34('answer');
  const ends = { o, a };
  const log = { o: [], a: [] }, rx = { o: '', a: '' }, afterAt = { o: null, a: null }, bps = { o: [], a: [] };
  for (const k of ['o', 'a']) {
    const m = ends[k];
    m.setV8Complete(true);
    m.on('ready', (e) => { bps[k].push(e.bps); m.write(Buffer.from(`${k.toUpperCase()} HELLO\r\n`)); });
    m.on('retrain', (e) => log[k].push(e.why));
    m.on('retrained', (e) => { bps[k].push(e.bps); afterAt[k] = rx[k].length; m.write(Buffer.from(`${k.toUpperCase()} AFTER\r\n`)); });
    m.on('data', (b) => { rx[k] += b.toString('latin1'); });
  }
  const clean = [lineDirection({ noiseDb: 60, seed: 1 }), lineDirection({ noiseDb: 60, seed: 2 })];
  const lines = {};
  for (let b = 0; b < secs * 50; b++) {
    const t = b / 50, db = noisy(t);
    const L = db == null ? clean : (lines[db] = lines[db] || [lineDirection({ noiseDb: db, seed: 3 }), lineDirection({ noiseDb: db, seed: 4 })]);
    if (act) act(t, ends);
    const x = o.generateAudio(160), y = a.generateAudio(160);
    a.receiveAudio(L[0](x)); o.receiveAudio(L[1](y));
  }
  return { log, rx, afterAt, bps, ends };
}
const quiet = () => null;
// Phase 3's TRN went from 512T to 2 s (V34.js, TRN_S), so both ends are ready at
// 6.2 s rather than 2.5, and everything after the answer modem's TRN — the
// call modem's Phase 3, the answer modem's Phase 4, data — is LATER on.
const LATER = 3.7;
const after = (r, k, text) => r.afterAt[k] !== null && r.rx[k].slice(r.afterAt[k]).includes(text);

console.log('\n[a clean call]');
{
  const r = call(10 + LATER, quiet);
  ok(r.log.o.length === 0 && r.log.a.length === 0, `no retrain on a clean line — ${JSON.stringify(r.log)}`);
  ok(r.rx.o === 'A HELLO\r\n' && r.rx.a === 'O HELLO\r\n', 'text exact both ways');
}

for (const who of ['o', 'a']) {
  const name = who === 'o' ? 'call' : 'answer';
  console.log(`\n[the ${name} modem asks]`);
  let asked = false;
  const r = call(18 + LATER, quiet, (t, ends) => { if (!asked && t >= 6 + LATER) { asked = true; ends[who].retrain(); } });
  const other = who === 'o' ? 'a' : 'o';
  ok(r.log[who][0] === 'asked' && r.log[other][0] === 'far end', `it began, the far end answered its tone — ${JSON.stringify(r.log)}`);
  // The far end begins its retrain inside a receive block, on the tone. The
  // canceller then trains afresh on the retrain's Phase 3. It did not: the
  // retrain's Phase 3 went untagged, and a span held over from the start-up began
  // and ended a training at once on no samples — so a retrain left no canceller
  // at all (a Conexant's retrain came back unreadable).
  const ec = r.ends[other]._ec;
  ok(r.ends[other]._ecState === 'held' && ec.trainedDb !== null && ec.postHeard > 0,
     `the far end's canceller trained again on the retrain's Phase 3 — ${ec.postHeard > 0 ? 'it heard' : 'NOTHING heard'} (${r.ends[other]._ecState})`);
  ok(after(r, 'o', 'A AFTER\r\n') && after(r, 'a', 'O AFTER\r\n'), `text exact both ways after — ${JSON.stringify(r.rx)}`);
  ok(r.rx.o.startsWith('A HELLO\r\n') && r.rx.a.startsWith('O HELLO\r\n') &&
     r.rx.o === 'A HELLO\r\nA AFTER\r\n' && r.rx.a === 'O HELLO\r\nO AFTER\r\n',
     'nothing else: the silence before the tone is clamped (circuit 104), not decoded');
}

console.log('\n[a noise burst]');
{
  // A second at 25 dB, a few seconds into data mode.
  const r = call(20 + LATER, (t) => (t >= 7 + LATER && t < 8 + LATER ? 25 : null));
  const all = [...r.log.o, ...r.log.a];
  ok(all.includes('unsatisfactory'), `a receiver found the rate unheld and asked — ${JSON.stringify(r.log)}`);
  ok(r.log.o.length >= 1 && r.log.a.length >= 1, 'both ends retrained');
  ok(after(r, 'o', 'A AFTER\r\n') && after(r, 'a', 'O AFTER\r\n'), `text exact both ways after — rates ${JSON.stringify(r.bps)}`);
}

console.log('\n[a start-up bound expires (§11.2.2, §11.3.2, §11.4.2)]');
for (const [from, to, what, swamp] of [[1.38, 1.6, 'no INFO1a (§11.2.2.1.6)', -20], [1.6, 3.0 + LATER, 'no J (§11.3.2.1.1)'], [2.1 + LATER, 3.5 + LATER, 'no Phase 4 S (§11.4.2.1.1)']]) {
  // The line swamped for over a second: a bound expires, and its action is now a
  // retrain, which the far end answers in start-up too. Both reach data and carry
  // text after. INFO1a's swamp is narrow and deep: the INFO receiver reads a 600
  // bit/s sequence through 5 dB, and even −5, so only INFO1a's own 100 ms (1.42 s on
  // this lockstep call) buried 20 dB under the noise loses it and nothing before.
  const r = call(25 + LATER, (t) => (t >= from && t < to ? (swamp ?? 5) : null));
  const all = [...r.log.o, ...r.log.a];
  ok(all.includes(what.replace(/ \(.*/, '')), `${what}: the bound expired and was answered with a retrain — ${JSON.stringify(r.log)}`);
  // A retrain in start-up comes back to the link's first `ready`, not a `retrained`.
  ok(r.rx.o === 'A HELLO\r\n' && r.rx.a === 'O HELLO\r\n' && r.bps.o.length === 1 && r.bps.a.length === 1,
     `${what}: both reach data once, text exact — rates ${JSON.stringify(r.bps)}, ${JSON.stringify(r.rx)}`);
}

{
  // §11.3.2.1.1: 2800 ms plus two round trips (a Conexant's J at 433 ms needed them).
  const m = new V34('answer');
  m.rtdSamples = Math.round(0.433 * SR);
  m._p2 = { peerInfo0: {} };
  m._connectQ = [{ gate: 'j', gap: 0, kind: 'p4' }];
  m._idleSamples = Math.round(2.9 * SR);
  m._maybeStartBurst();
  const early = m._pendingRetrain;
  m._idleSamples = Math.round((2.8 + 2 * 0.433) * SR) + 1;
  m._maybeStartBurst();
  ok(!early && m._pendingRetrain === 'no J' && m._connectQ.length === 1,
     `no J: at a 433 ms round trip the bound is 3666 ms, not 2800 — ${early || 'waiting'} at 2.9 s, then ${m._pendingRetrain}`);
}

for (const who of ['o', 'a']) {
  const name = who === 'o' ? 'call' : 'answer';
  console.log(`\n[the ${name} modem renegotiates (§11.6)]`);
  let asked = false;
  const r = call(12 + LATER, quiet, (t, ends) => { if (!asked && t >= 6 + LATER) { asked = true; ends[who].renegotiate(24000); } });
  const other = who === 'o' ? 'a' : 'o';
  ok(r.log[who][0] === 'renegotiate' && r.log[other][0] === 'far end renegotiates', `it began, the far end found its S inside data and followed — ${JSON.stringify(r.log)}`);
  ok(r.bps.o.slice(-1)[0] === 24000 && r.bps.a.slice(-1)[0] === 24000, `both at 24 000 — ${JSON.stringify(r.bps)}`);
  ok(r.rx.o === 'A HELLO\r\nA AFTER\r\n' && r.rx.a === 'O HELLO\r\nO AFTER\r\n',
     `text exact both ways after, nothing else — ${JSON.stringify(r.rx)}`);
}

// A start-up that trains to Phase 4 at a symbol rate and fails there steps down a
// symbol rate on its retrain (§11.5, as a modem does). The far end here cannot hear
// this end's Phase 4 at 3429 only, as a real Conexant read us there: the call
// modem's TRN, MP and E at 3429 never reach the answer modem, which retrains on its
// MP bound, and both come up at 3200 with text exact both ways. Either end may be
// the one whose signal is lost; each case blanks one direction.
// So does one whose Phase 3 at 3429 drew no J (a CX93010 twice, then a stall at
// 3429), whichever end's Phase 3 is lost. The answer modem's own Phase 3 bound sends
// INFOMARKSa (§11.3.2.2.1); our call modem's own bound retrains, answered from there. CONTROL: with
// that failure not counted either way, the call never comes up at 3200.
console.log('\n[a failed start-up steps down a symbol rate]');
for (const [deaf, phase, control] of [['answer', 4], ['originate', 4], ['answer', 3], ['originate', 3], ['answer', 3, true]]) {
  const o = new V34('originate'), a = new V34('answer');
  if (control) for (const m of [o, a]) { Object.defineProperty(m, '_p3Failed', { get: () => false, set: () => {} }); m._p3Recover = () => false; }
  const ends = { o, a }, rx = { o: '', a: '' }, ready = { o: null, a: null };
  for (const k of ['o', 'a']) {
    ends[k].setV8Complete(true);
    ends[k].on('ready', (e) => { ready[k] = e.bps; ends[k].write(Buffer.from(`${k.toUpperCase()} HELLO\r\n`)); });
    ends[k].on('data', (b) => { rx[k] += b.toString('latin1'); });
  }
  const L = [lineDirection({ noiseDb: 60, seed: 1 }), lineDirection({ noiseDb: 60, seed: 2 })];
  // Which end's Phase 4 is lost: the one the deaf end listens to.
  const talker = deaf === 'answer' ? o : a;
  // What the talker is sending now, as its status line reads it: Phase 4.
  const lost = () => { const d = talker.describe(); return talker.negotiatedSymbolRate === 3429 && !!d && d.phase === phase; };
  for (let b = 0; b < 40 * 50; b++) {
    const x = o.generateAudio(160), y = a.generateAudio(160);
    const silent = lost();
    a.receiveAudio(deaf === 'answer' && silent ? new Float32Array(160) : L[0](x));
    o.receiveAudio(deaf === 'originate' && silent ? new Float32Array(160) : L[1](y));
    if (ready.o && ready.a && rx.o && rx.a) break;
  }
  const fell = (m) => (m.symbolRateFallbacks || []).join(',');
  const up3200 = ready.o && ready.a && o.negotiatedSymbolRate === 3200 && a.negotiatedSymbolRate === 3200;
  if (control) { ok(!up3200, `CONTROL: a Phase 3 failure not counted never reaches 3200 — ${o.negotiatedSymbolRate}/${a.negotiatedSymbolRate}, ${ready.o}/${ready.a}`); continue; }
  ok(up3200 && rx.o === 'A HELLO\r\n' && rx.a === 'O HELLO\r\n',
     `the ${deaf === 'answer' ? 'answer' : 'call'} modem cannot hear Phase ${phase} at 3429: both came up at 3200 ` +
     `(${o.negotiatedSymbolRate}/${a.negotiatedSymbolRate} baud, ${ready.o}/${ready.a} bps; stepped down from ${fell(o) || '-'} / ${fell(a) || '-'}), text exact — ${JSON.stringify(rx)}`);
  if (phase === 3) {
    ok(String(a.p3Recoveries) === 'S-to-S̄' && o.retrains === 1 && a.retrains === 1,
       `the answer modem sent INFOMARKSa and answered the call modem's tone B from it — recoveries ${a.p3Recoveries}, retrains ${o.retrains || 0}/${a.retrains || 0}`);
  }
}

// A call modem that missed our Phase 3 and then sends nothing, neither INFO1c nor tone B
// (a CX93010, 85 s): INFOMARKSa ends in our retrain within 2.8 s + 2 RTD. CONTROL: unbounded.
// §11.2.1.1.4 / §11.2.1.2.4: each end's round trip is the line's, whatever the block
// size or which end hears first; reversals once read a block late against transmit.
console.log('\n[the round trip Phase 2 measures]');
// `prime`: the answer modem's receive starts that late, as behind a jitter buffer, so
// its receive count trails its transmit count for the whole call.
for (const [blk, rxFirst, prime] of [[160, false, 0], [160, true, 0], [37, false, 0], [37, true, 0], [160, false, 480]]) {
  const o = new V34('originate'), a = new V34('answer');
  for (const m of [o, a]) m.setV8Complete(true);
  const D = 480, q = [new Float32Array(D), new Float32Array(D)];
  const delay = (k, x) => { const all = Float32Array.from([...q[k], ...x]); q[k] = all.subarray(x.length); return all.subarray(0, x.length); };
  let held = [];
  const toA = (x) => { held.push(...x); if (held.length >= prime + x.length) { a.receiveAudio(Float32Array.from(held.slice(0, x.length))); held = held.slice(x.length); } };
  for (let n = 0; n < 6 * SR && !(a._p2.rtd && o._p2.rtd); n += blk) {
    if (rxFirst) { toA(delay(0, o.generateAudio(blk))); o.receiveAudio(delay(1, a.generateAudio(blk))); }
    else { const x = o.generateAudio(blk), y = a.generateAudio(blk); toA(delay(0, x)); o.receiveAudio(delay(1, y)); }
  }
  const ms = (v) => (v / 8).toFixed(1), line = 2 * D + prime;
  ok(Math.abs(a._p2.rtd - line) <= 32 && Math.abs(o._p2.rtd - line) <= 32,
     `${blk}-sample blocks${rxFirst ? ', receive first' : ''}${prime ? `, receive ${prime / 8} ms behind` : ''}: answer ${ms(a._p2.rtd)} ms, call ${ms(o._p2.rtd)} ms, round trip ${ms(line)} ms`);
}

for (const unbounded of [false, true]) {
  console.log(`\n[INFOMARKSa to a silent call modem${unbounded ? ': negative control, no bound' : ''}]`);
  const o = new V34('originate'), a = new V34('answer');
  for (const m of [o, a]) m.setV8Complete(true);
  if (unbounded) { const st = a._startupTimeout.bind(a); a._startupTimeout = (w) => (w === 'INFO1c' ? false : st(w)); }
  let marksAt = null, retrainAt = null, why = null;
  a.on('retrain', (e) => { if (retrainAt === null) { retrainAt = b; why = e.why; } });
  const L = [lineDirection({ noiseDb: 60, seed: 1 }), lineDirection({ noiseDb: 60, seed: 2 })];
  let b = 0;
  for (; b < 30 * 50; b++) {
    const x = o.generateAudio(160), y = a.generateAudio(160);
    const d = a.describe();
    if (marksAt === null && d && d.signal === 'INFOMARKSa') marksAt = b;
    a.receiveAudio(marksAt !== null ? new Float32Array(160) : L[0](x));
    o.receiveAudio(d && d.phase === 3 ? new Float32Array(160) : L[1](y));
    if (retrainAt !== null || (marksAt !== null && b - marksAt > 10 * 50)) break;
  }
  const rtd = a.rtdSamples / SR, after = retrainAt === null ? null : (retrainAt - marksAt) / 50;
  if (unbounded) ok(marksAt !== null && retrainAt === null, `CONTROL: still sending INFOMARKSa 10 s on — ${a.describe() && a.describe().signal}`);
  else ok(marksAt !== null && why === 'no INFO1c' && after >= 2.8 && after <= 2.8 + 2 * rtd + 0.1,
          `retrained (${why}) ${after} s into INFOMARKSa, within 2.8 s + 2 × ${rtd.toFixed(3)} s`);
}

// A retrain from data at 3429 whose transmit ran under 3/4 of its receive steps down
// too (a Conexant read us there at 16 800, then 4800, and hung up). CONTROL: the same
// retrain on a line as bad both ways keeps 3429.
for (const [label, dbOA, dbAO] of [['noise toward the answer modem only', 37, 60], ['CONTROL: as noisy both ways', 40, 40]]) {
  console.log(`\n[a retrain from lopsided data: ${label}]`);
  const o = new V34('originate'), a = new V34('answer'), ends = { o, a }, rx = { o: '', a: '' }, sym = {};
  for (const k of ['o', 'a']) {
    ends[k].setV8Complete(true);
    ends[k].on('ready', () => { sym[k] = [ends[k].negotiatedSymbolRate, ends[k].txBps]; });
    ends[k].on('retrained', () => { sym[k].push(ends[k].negotiatedSymbolRate); ends[k].write(Buffer.from(`${k.toUpperCase()} AFTER\r\n`)); });
    ends[k].on('data', (b) => { rx[k] += b.toString('latin1'); });
  }
  const L = [lineDirection({ noiseDb: dbOA, seed: 1 }), lineDirection({ noiseDb: dbAO, seed: 2 })];
  for (let b = 0; b < 24 * 50; b++) {
    if (b === 10 * 50) o.retrain();
    const x = o.generateAudio(160), y = a.generateAudio(160);
    a.receiveAudio(L[0](x)); o.receiveAudio(L[1](y));
  }
  const want = dbOA === dbAO ? 3429 : 3200;
  ok(sym.o && sym.o[0] === 3429 && sym.o[2] === want && sym.a && sym.a[2] === want && rx.o.includes('A AFTER') && rx.a.includes('O AFTER'),
     `up at 3429 (call modem sending ${sym.o && sym.o[1]}), retrained at ${want} both ends, text after — ${JSON.stringify(sym)}`);
}

// §11.6 with the initiator's S̄ lost: the responder answers 300 ms after S all the same.
const P3 = require(path.join(P, 'V34Phase3'));
for (const [who, hold] of [['o', false], ['a', false], ['o', true]]) {
  const other = who === 'o' ? 'a' : 'o';
  console.log(`\n[the ${who === 'o' ? 'call' : 'answer'} modem renegotiates, its S̄ lost${hold ? ': negative control, the responder waits for S̄' : ''}]`);
  let asked = false;
  const r = call(22 + LATER, quiet, (t, ends) => {
    if (!asked && t >= 6 + LATER) {
      asked = true; ends[who].renegotiate(24000);
      const sig = P3.buildS(); ends[who]._p3.run = [...sig, ...sig.slice(0, 16)];
    }
    const rn = ends[other]._reneg;
    if (hold && rn && rn.at !== Infinity) rn.at = Infinity;
  });
  const inPlace = r.log[who].length === 1 && r.log[other].length === 1 && r.bps.o.slice(-1)[0] === 24000 && r.bps.a.slice(-1)[0] === 24000;
  if (!hold) {
    ok(inPlace, `completed in place at 24 000, no retrain — ${JSON.stringify(r.log)} ${JSON.stringify(r.bps)}`);
    ok(r.rx.o === 'A HELLO\r\nA AFTER\r\n' && r.rx.a === 'O HELLO\r\nO AFTER\r\n', `text exact both ways after — ${JSON.stringify(r.rx)}`);
  } else ok(!inPlace && r.log[who].length > 1, `waiting for S̄: the initiator timed out into a retrain — ${JSON.stringify(r.log)}`);
}

// A step down leaves 3 dB under the new rate's bound: a line 3 dB worse later is one step.
function oldStep() {
  const to = this._dataCap();
  if (to < this._rxD.bitRate) { this._ownStepDown = true; this._beginReneg(true, to); this._renegTx(); }
  return false;
}
for (const old of [false, true, 'responder']) {
  console.log(`\n[the line worsens in two steps${old === true ? ': negative control, no margin' : old ? ': the call modem only responds' : ''}]`);
  const starts = [];
  let hooked = false, now = 0;
  const r = call(45, (t) => (t < 12 ? null : t < 25 ? 46 : 43), (t, ends) => {
    now = t;
    if (hooked) return;
    hooked = true;
    for (const k of ['o', 'a']) {
      if (old === true) ends[k]._stepDown = oldStep;
      // Its receiver steps down in the answer modem's renegotiation, with the same margin.
      if (old === 'responder' && k === 'o') ends[k]._stepDown = () => false;
      ends[k].on('retrain', (e) => { if (/renegotiate/.test(e.why) && !starts.some((s) => Math.abs(s - now) < 1)) starts.push(now); });
    }
  });
  const err = Math.max(r.ends.o._rxErrSlow, r.ends.a._rxErrSlow);
  console.log(`  renegotiations at ${starts.join(', ')} s; rates ${JSON.stringify(r.bps)}; error at the end ${err.toFixed(3)}`);
  if (old !== true) {
    ok(starts.length === 1 && starts[0] < 25, 'one step down, none when the line worsened 3 dB more');
    ok(err <= 0.125, `still under the rate's bound at the end (${err.toFixed(3)} ≤ 0.125)`);
  } else ok(starts.length >= 2 && starts[1] >= 25, 'no margin: stepped down again when the line worsened');
}

{
  // At the lowest rung a receiver that cannot hold it retrains.
  for (const old of [false, true]) {
    const m = new V34('answer');
    m._rxErrSlow = 10; m._rxD = { meanE: 1 }; m._configuredRate = 33600;
    m._rxD.bitRate = m._dataCap();
    let why = null, reneg = false;
    m._beginRetrain = (w) => { why = w; }; m._beginReneg = () => { reneg = true; }; m._renegTx = () => {};
    (old ? oldStep : m._stepDown).call(m);
    if (!old) ok(why === 'unsatisfactory' && !reneg, `at the lowest rung (${m._rxD.bitRate}): a retrain, not a renegotiation`);
    else ok(why === null && !reneg, 'negative control, the old rule: nothing at the lowest rung');
  }
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
