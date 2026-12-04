#!/usr/bin/env node
'use strict';
// tools/tests/v32-echo-check.js — V.32 and V.32bis echo cancelling with the echo an
// ATA returns: a round trip away, not at the hybrid. Whole modems, each hearing its
// own transmit `echoMs` later, 14 dB under the far end.
//
//   node tools/tests/v32-echo-check.js
//
// Both ends' cancellers keep their training, and text crosses both ways; so again
// after a retrain, and with an echo past the canceller's default 256 ms reach.
// NEGATIVE CONTROL: the search started at the first TRN sample sent hears the echo
// of the call modem's NT of S, and its canceller keeps nothing; at 14 400 it reads
// nothing. (The answer modem's S is shorter than the echo's delay, so it escaped.)

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { wholeModem } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

function call(proto, { echoMs, oneWay, secs = 25, retrainAt = null, oldSearch = false }) {
  const o = wholeModem('originate', proto), a = wholeModem('answer', proto);
  const G = Math.pow(10, -6 / 20), E = Math.pow(10, -20 / 20);
  const delay = (ms) => new Array(Math.round(ms * 8)).fill(0);
  const oa = delay(oneWay), ao = delay(oneWay), eo = delay(echoMs), ea = delay(echoMs);
  const rx = { o: '', a: '' }, retrained = [];
  o.on('data', (d) => { rx.o += d.toString('latin1'); });
  a.on('data', (d) => { rx.a += d.toString('latin1'); });
  const p = (m) => m.dsp._handshake._protocol;
  for (let b = 0; b < 50 * secs; b++) {
    const t = b / 50;
    if (oldSearch) for (const m of [o, a]) {
      const k = p(m);
      if (!k || k.__old) continue;
      k.__old = true; const tag = k._ecTag;
      k._ecTag = function (n, st) { const had = this._ecSpan.searchFrom; tag.call(this, n, st); if (had == null && this._ecSpan.searchFrom != null) this._ecSpan.searchFrom = n; };
      k._ec.setReach = () => {};
    }
    if (retrainAt !== null && t === retrainAt) { for (const m of [o, a]) p(m).on('retrained', () => retrained.push(m === o ? 'o' : 'a')); p(o)._beginRetrain('asked'); }
    if (b === 50 * (secs - 4)) { o.write(Buffer.from('FROM-O\r\n')); a.write(Buffer.from('FROM-A\r\n')); }
    const x = o.generateAudio(160), y = a.generateAudio(160);
    const ro = new Float32Array(160), ra = new Float32Array(160);
    for (let i = 0; i < 160; i++) {
      oa.push(x[i]); ao.push(y[i]); eo.push(x[i]); ea.push(y[i]);
      ra[i] = oa.shift() * G + ea.shift() * E; ro[i] = ao.shift() * G + eo.shift() * E;
    }
    a.receiveAudio(ra); o.receiveAudio(ro);
  }
  const ec = (m) => { const c = p(m)._ec; return { kept: c.kept, db: c.trainedDb, far: c.farLag }; };
  return { ec: { o: ec(o), a: ec(a) }, rx, retrained };
}

const fmt = (e) => `${e.kept ? 'kept' : 'dropped'} ${e.db == null ? '-' : e.db.toFixed(1)} dB, far run ${e.far}`;
for (const proto of ['V32', 'V32bis']) {
  for (const [label, opts] of [
    ['ATA echo at 185 ms', { echoMs: 185, oneWay: 90 }],
    ['the same, after a retrain', { echoMs: 185, oneWay: 90, secs: 35, retrainAt: 16 }],
    ['ATA echo at 300 ms, past the default reach', { echoMs: 300, oneWay: 150 }],
  ]) {
    console.log(`\n[${proto}: ${label}]`);
    const r = call(proto, opts);
    for (const k of ['o', 'a']) ok(r.ec[k].kept && r.ec[k].db > 25, `${k === 'o' ? 'originate' : 'answer'} canceller — ${fmt(r.ec[k])}`);
    if (opts.retrainAt) ok(r.retrained.includes('o') && r.retrained.includes('a'), `both ends retrained — ${r.retrained}`);
    ok(r.rx.o.includes('FROM-A') && r.rx.a.includes('FROM-O'), `text both ways — ${JSON.stringify(r.rx.o.slice(-8))} / ${JSON.stringify(r.rx.a.slice(-8))}`);
  }
  console.log(`\n[${proto}: NEGATIVE CONTROL: search from the first TRN sample sent]`);
  const c = call(proto, { echoMs: 185, oneWay: 90, oldSearch: true });
  ok(!c.ec.o.kept, `the call modem's canceller kept nothing — ${fmt(c.ec.o)}`);
  if (proto === 'V32bis') ok(!c.rx.o.includes('FROM-A'), `and at 14 400 the call modem read nothing — ${JSON.stringify(c.rx.o.slice(-8))}`);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
