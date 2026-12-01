'use strict';
// A web call with V.8 off (config.modem.native.enableV8 = false) and/or V.42 off
// (errorControl.enabled = false), as config/site.json's webSkipV8Protocols and
// webSkipV42Protocols ask for. Two whole ModemDSPs wired audio to audio with
// dsptest2's jitter, each call in its own cold child process.
//
// Asserted per protocol: both ends connect, banner and echo exact, the two ends
// up within a second of each other; with V.8 off no V.8 signal (CI, CM, JM, CJ,
// ANSam) is ever reported by either end, and the answer modem's first signal is
// V.25's plain ANS (V.32 and V.32bis send their own); V.42 runs or
// not exactly as configured. V.34 and V.90 with V.8 "off" still negotiate
// through it: their start-up begins with V.8, and the switch must not lose it.
// And V.8 left ON still runs V.8. The negative control for "up together" is
// V.23 without its caller's wait for mark: it calls the link up on the answer
// tone, about 4.5 s before the answerer.
//
//   node tools/tests/v8-skip-check.js            every case
//   ONLY=V23,V32 node tools/tests/v8-skip-check.js
//
// About two minutes for every case; the cases run four at a time.

const { fork } = require('child_process');

const V8_SIGNALS = ['CI', 'CM', 'JM', 'CJ', 'ANSam'];

if (process.env.V8SKIP_CHILD) {
  const config = require('../../vendor/synthlink-config');
  const { ModemDSP } = require('../../vendor/src/dsp/ModemDSP');
  const { proto, v8, v42, secs } = JSON.parse(process.env.V8SKIP_CHILD);
  const nat = config.modem.native;
  nat.protocolPreference = [proto];
  nat.v8ModulationModes  = [proto];
  nat.enableV8 = v8;
  nat.errorControl = { ...nat.errorControl, enabled: v42 };
  const A = new ModemDSP('originate'), B = new ModemDSP('answer');
  const jitter = (dst, f) => {
    let o = 0;
    while (o < f.length) { const n = 1 + Math.floor(Math.random() * 60); dst.receiveAudio(f.subarray(o, Math.min(f.length, o + n))); o += n; }
  };
  A.on('audioOut', (f) => jitter(B, f));
  B.on('audioOut', (f) => jitter(A, f));
  const sigs = { A: [], B: [] }, up = {};
  A.on('phase', (d) => sigs.A.push(d.signal));
  B.on('phase', (d) => sigs.B.push(d.signal));
  let rxA = '', rxB = '', typed = false;
  const typeWhenUp = () => {
    if (typed || !up.A || !up.B) return;
    typed = true;
    B.write(Buffer.from('BANNER from the board\r\n'));
    setTimeout(() => A.write(Buffer.from('hi there\r')), 800);
  };
  const t0 = Date.now();
  A.on('connected', (i) => { up.A = { ms: Date.now() - t0, protocol: i.protocol, ec: i.errorControl }; typeWhenUp(); });
  B.on('connected', (i) => { up.B = { ms: Date.now() - t0, protocol: i.protocol, ec: i.errorControl }; typeWhenUp(); });
  A.on('data', (d) => { rxA += d.toString('latin1'); });
  B.on('data', (d) => { rxB += d.toString('latin1'); });
  const done = () => {
    try { A.stop(); B.stop(); } catch (_) {}
    process.send({ sigs, up, rxA, rxB });
    process.exit(0);
  };
  const iv = setInterval(() => {
    if (rxA.includes('BANNER from the board\r\n') && rxB.includes('hi there\r')) { clearInterval(iv); done(); }
  }, 100);
  setTimeout(done, secs * 1000);
  A.start(); B.start();
  return;
}

let pass = 0, fail = 0;
function ok(cond, what, extra) {
  if (cond) { pass++; console.log(`  ok   ${what}`); }
  else { fail++; console.log(`  FAIL ${what}${extra ? `\n       ${extra}` : ''}`); }
}

function run(c) {
  return new Promise((resolve) => {
    const child = fork(__filename, [], { env: { ...process.env, V8SKIP_CHILD: JSON.stringify(c) }, silent: true });
    let res = null;
    child.on('message', (m) => { res = m; });
    child.on('exit', () => resolve(res));
  });
}

// [protocol, V.8, V.42, seconds]. V.42 off over pumps that would run it, on over
// those that would, and the first-signal expectation follows the protocol.
const CASES = [
  ['V21', false, false, 30], ['V22', false, false, 30], ['V22bis', false, false, 30],
  ['V23', false, false, 30], ['V32', false, false, 40], ['V32bis', false, false, 40],
  ['V22bis', false, true, 30], ['V32bis', true, false, 40],
  ['V34', false, true, 40], ['V90', false, true, 40],
  ['V22', true, true, 30], ['V23', true, false, 30],
];
const V42_PUMPS = ['V22', 'V22bis', 'V32', 'V32bis', 'V34', 'V90'];
const OWN_TONE = ['V32', 'V32bis'];
const V8_REQUIRED = ['V34', 'V90'];

(async () => {
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const cases = CASES.filter(([p]) => !only || only.includes(p));
  console.log('v8-skip-check — web calls with V.8 and V.42 per protocol\n');
  const results = [];
  for (let i = 0; i < cases.length; i += 4) {
    const batch = cases.slice(i, i + 4);
    results.push(...await Promise.all(batch.map(([proto, v8, v42, secs]) => run({ proto, v8, v42, secs }))));
  }
  cases.forEach(([proto, v8, v42], k) => {
    const r = results[k];
    const tag = `${proto} V.8 ${v8 ? 'on' : 'off'}, V.42 ${v42 ? 'on' : 'off'}:`;
    if (!r) { ok(false, `${tag} the call ran`); return; }
    ok(r.up.A && r.up.B && r.up.A.protocol === proto && r.up.B.protocol === proto,
       `${tag} both ends connect on ${proto}`, JSON.stringify(r.up));
    // A caller that took an answer tone for carrier calls the link up seconds
    // before the answerer (V.23's forward space IS 2100 Hz) and types into nothing.
    ok(r.up.A && r.up.B && Math.abs(r.up.A.ms - r.up.B.ms) < 1000,
       `${tag} both ends come up together`, r.up.A && r.up.B ? `caller ${r.up.A.ms} ms, answerer ${r.up.B.ms} ms` : '');
    ok(r.rxA.includes('BANNER from the board\r\n') && r.rxB.includes('hi there\r'),
       `${tag} banner and echo exact`, JSON.stringify([r.rxA, r.rxB]));
    const sawV8 = [...r.sigs.A, ...r.sigs.B].filter((s) => V8_SIGNALS.includes(s));
    const expectV8 = v8 || V8_REQUIRED.includes(proto);
    ok(expectV8 ? sawV8.length > 0 : sawV8.length === 0,
       `${tag} ${expectV8 ? 'V.8 runs' : 'no V.8 signal from either end'}`, `saw ${sawV8.join(',') || 'none'}`);
    if (!expectV8) {
      const first = r.sigs.B[0];
      ok(first === 'ANS',
         `${tag} the answerer opens with V.25's plain ANS${OWN_TONE.includes(proto) ? ", its own" : ''}`,
         `answer side's signals: ${r.sigs.B.slice(0, 4).join(',')}`);
    }
    const wantEc = v42 && V42_PUMPS.includes(proto) ? 'LAPM' : 'NONE';
    ok(r.up.A && r.up.B && r.up.A.ec === wantEc && r.up.B.ec === wantEc,
       `${tag} error control ${wantEc} at both ends`, JSON.stringify(r.up));
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
