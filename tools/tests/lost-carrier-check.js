#!/usr/bin/env node
'use strict';
// tools/tests/lost-carrier-check.js — a modem's S10: in data mode, the far end's
// carrier gone for carrierLossMs (1.4 s) ends the call with ModemDSP 'carrierLost',
// for every protocol that exposes carrierOn (V.21, Bell 103, V.22, V.22bis, V.23,
// V.32, V.32bis). Whole modems, SynthLink against SynthLink, at −42 dBm0 each way.
//
//   node tools/tests/lost-carrier-check.js
//
// One direction is cut: the deaf end hangs up 1.4 s on, the other does not.
// NEGATIVE CONTROL: a 1.2 s dropout ends nothing and text still crosses. V.22bis
// gives up after ten unanswered retrains; V.32/V.32bis hold 109 through a retrain
// (control: rxOn alone hangs up) and give a dead one up at 15 s. FSK runs in real time (Handshake's timer).

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { wholeModem } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }


// The line from the answerer to the originator is silent for [cut, cut + gap) s after
// both are up. Real time when `live`.
async function call(proto, { gap = Infinity, live = false, secs = 9, before = null, lossDb = 32 } = {}) {
  const G = Math.pow(10, -lossDb / 20);
  const m = { o: wholeModem('originate', proto), a: wholeModem('answer', proto) };
  const up = {}, lost = {}, rx = { o: '', a: '' };
  let t = 0, cutAt = null;
  for (const k of ['o', 'a']) {
    m[k].on('ready', () => { up[k] = t; });
    m[k].on('data', (d) => { rx[k] += d.toString('latin1'); });
    m[k].dsp.on('carrierLost', (e) => { lost[k] = { t, why: e.why }; });
  }
  const t0 = Date.now();
  for (let b = 0; ; b++) {
    t = b / 50;
    if (cutAt === null && up.o != null && up.a != null) cutAt = t + 3;
    if (before && cutAt !== null && Math.abs(t - cutAt + 1) < 0.01) before(m);
    if ((cutAt !== null && t > cutAt + secs) || t > 90) break;
    const x = m.o.generateAudio(160), y = m.a.generateAudio(160);
    const silent = cutAt !== null && t >= cutAt && t < cutAt + gap;
    m.a.receiveAudio(x.map((v) => v * G));
    m.o.receiveAudio(silent ? new Float32Array(160) : y.map((v) => v * G));
    if (cutAt !== null && Math.abs(t - cutAt - gap - 1) < 0.01) { m.o.write(Buffer.from('O AFTER\r\n')); m.a.write(Buffer.from('A AFTER\r\n')); }
    if (live) await new Promise((r) => setTimeout(r, Math.max(0, t0 + (b + 1) * 20 - Date.now())));
  }
  return { up, lost, rx, cutAt };
}

function inChild(proto, o) {
  return new Promise((resolve) => {
    const child = require('child_process').fork(__filename, [], { env: { ...process.env, LC_CHILD: JSON.stringify([proto, o]) }, silent: true });
    let r = { up: {}, lost: {}, rx: { o: '', a: '' }, cutAt: null };
    child.on('message', (m) => { r = m; });
    child.on('exit', () => resolve(r));
  });
}

if (process.env.LC_CHILD) {
  const [proto, o] = JSON.parse(process.env.LC_CHILD);
  call(proto, o).then((r) => process.send(r, () => process.exit(0)));
} else (async () => {
  // The real-time FSK calls mostly wait on their timers: all at once, a process each.
  const PROTOS = [['V22', false], ['V22bis', false], ['V32', false], ['V32bis', false], ['V21', true], ['Bell103', true], ['V23', true]];
  const liveRuns = new Map(PROTOS.filter(([, live]) => live).map(([proto, live, lossDb]) =>
    [proto, [inChild(proto, { live, lossDb }), inChild(proto, { live, lossDb, gap: 1.2, secs: 10 })]]));
  for (const [proto, live, lossDb] of PROTOS) {
    console.log(`\n[${proto}]`);
    const [rP, cP] = liveRuns.get(proto) || [];
    const r = await (rP || call(proto, { live, lossDb }));
    const after = r.lost.o && r.lost.o.t - r.cutAt;
    ok(r.up.o != null && r.up.a != null, `connected — ${r.up.o} / ${r.up.a}`);
    ok(after >= 1.38 && after <= 1.6, `the deaf end hung up 1.4 s after the cut — ${after != null ? after.toFixed(2) + ' s' : 'never'}`);
    ok(!r.lost.a, 'the end still hearing a carrier did not');
    const c = await (cP || call(proto, { live, lossDb, gap: 1.2, secs: 10 }));
    ok(!c.lost.o && !c.lost.a && c.rx.o.includes('A AFTER') && c.rx.a.includes('O AFTER'),
       `NEGATIVE CONTROL: a 1.2 s dropout ends nothing, text after — ${JSON.stringify(c.lost)}`);
  }

  console.log('\n[V22bis: ten retrains the far end never answers]');
  const r = await call('V22bis', {
    gap: 0, secs: 20,
    before: (m) => {
      const far = m.a.dsp._handshake._protocol;
      far.demodulator._s1Retrain = () => false;
      far._watchLoss = () => {};
      m.o.dsp._handshake._protocol.retrain();
    },
  });
  ok(r.lost.o && r.lost.o.why === 'retrain failed', `the asking end gave the call up — ${JSON.stringify(r.lost.o)}`);
  ok(!r.lost.a, 'the far end, still hearing a carrier, did not');

  // V.32 §5.5.2's note: 109 stays ON through a retrain; a real modem's silences in one ran 2.5 s.
  for (const proto of ['V32', 'V32bis']) {
    for (const [label, gap, stale] of [['retrain with a 1.6 s silence', 1.6, false], ['NEGATIVE CONTROL: 109 = rxOn', 1.6, true], ['retrain into a dead line', Infinity, false]]) {
      console.log(`\n[${proto}: ${label}]`);
      const seen = [];
      const r = await call(proto, {
        gap, secs: 20,
        before: (m) => {
          for (const k of ['o', 'a']) m[k].dsp._handshake._protocol.on('retrained', () => seen.push(k));
          if (stale) Object.defineProperty(m.o.dsp._handshake._protocol, 'carrierOn', { get() { return this.rxOn; } });
          m.o.dsp._handshake._protocol._beginRetrain('asked');
        },
      });
      const started = r.cutAt - 1, after = r.lost.o && r.lost.o.t - started;
      if (gap === Infinity) ok(after >= 14.9 && after <= 16.5, `the deaf end hung up 15 s into the retrain — ${after != null ? after.toFixed(2) + ' s' : 'never'}`);
      else if (stale) ok(!!r.lost.o, `the old 109 hangs up mid-retrain — ${JSON.stringify(r.lost)}`);
      else ok(!r.lost.o && !r.lost.a && seen.includes('o') && seen.includes('a') && r.rx.o.includes('A AFTER') && r.rx.a.includes('O AFTER'),
              `retrained both ends, nobody hung up, text after — ${JSON.stringify({ lost: r.lost, seen })}`);
    }
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
