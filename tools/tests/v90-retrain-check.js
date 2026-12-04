#!/usr/bin/env node
'use strict';
// tools/tests/v90-retrain-check.js — V.90's retrain (§9.5), whole modems, SynthLink
// against SynthLink, V.42 on, no Rust. bm-v90 [3] holds the same against BinModem.
//
//   node tools/tests/v90-retrain-check.js
//
// Two ModemDSPs in lockstep reach data mode with LAPM; one end asks for a retrain.
// Handshake answers a V.90 `retrain` with a fresh instance that enters Phase 2 at
// the retrain's step (resumeFrom), the far end hears its tone and does the same,
// and V.42, suspended meanwhile, carries the text written after over the same link.

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { wholeModem } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

for (const who of ['a', 'o']) {
  const name = who === 'a' ? 'the digital modem' : 'the analogue modem';
  console.log(`\n[${name} asks]`);
  const o = wholeModem('originate', 'V90'), a = wholeModem('answer', 'V90');
  const E = { o, a }, rx = { o: '', a: '' }, up = { o: [], a: [] };
  for (const k of ['o', 'a']) {
    E[k].on('ready', (i) => { up[k].push(i); E[k].write(Buffer.from(`${k.toUpperCase()} HELLO\r\n`)); });
    E[k].on('data', (d) => { rx[k] += d.toString('latin1'); });
  }
  const proto = (k) => E[k].dsp._handshake._protocol;
  let first = null, asked = null, wrote = false;
  for (let b = 0; b < 40 * 50; b++) {
    const t = b / 50;
    if (!first && up.o.length && up.a.length) first = { o: proto('o'), a: proto('a') };
    if (first && asked === null && t > 12) asked = proto(who).retrain();
    if (asked && !wrote && t > 30) { wrote = true; o.write(Buffer.from('O AFTER\r\n')); a.write(Buffer.from('A AFTER\r\n')); }
    const x = o.generateAudio(160), y = a.generateAudio(160);
    a.receiveAudio(x); o.receiveAudio(y);
  }
  ok(up.o[0] && up.o[0].errorControl === 'LAPM' && up.a[0] && up.a[0].errorControl === 'LAPM', 'both in data with LAPM first');
  ok(asked === true, 'the retrain was begun from data mode');
  ok(first && proto('o') !== first.o && proto('a') !== first.a, 'both ends retrained, each on a fresh instance (the far end on hearing the tone)');
  ok(proto('o').carrying && proto('a').carrying, 'both carrying again');
  ok(rx.o === 'A HELLO\r\nA AFTER\r\n' && rx.a === 'O HELLO\r\nO AFTER\r\n', `text exact both ways after, over the same V.42 link — ${JSON.stringify(rx)}`);
}

// INFO1a lost on the line (a packet, through SIP): the digital modem's wait for it
// runs out, and that is §9.5's retrain, not a wait for ever. The control takes
// the retrain away, and the analogue modem's Phase 4 deadline too (it would rescue
// the call 15 s later), and must not connect.
for (const control of [false, true]) {
  console.log(`\n[INFO1a lost${control ? ': negative control, no retrain on the timeout' : ''}]`);
  const o = wholeModem('originate', 'V90'), a = wholeModem('answer', 'V90');
  const up = { o: [], a: [] };
  o.on('ready', (i) => up.o.push(i)); a.on('ready', (i) => up.a.push(i));
  const proto = () => a.dsp._handshake._protocol;
  let firstA = null, blanked = 0;
  for (let b = 0; b < 40 * 50; b++) {
    const p = proto();
    if (!firstA && p && p.up) { firstA = p; if (control) p.up._onStartupTimeout = null; }
    const po = o.dsp._handshake._protocol;
    if (control && po && po.up && !po._held) { po._held = true; Object.defineProperty(po, '_p34At', { get: () => Infinity, set: () => {} }); }
    const x = o.generateAudio(160), y = a.generateAudio(160);
    const d = p && p === firstA && p.up.describe();
    const lose = d && d.signal === 'wait INFO1a';
    if (lose) blanked++;
    a.receiveAudio(lose ? new Float32Array(160) : x); o.receiveAudio(y);
    if (up.o.length && up.a.length) break;
  }
  ok(blanked > 0, `INFO1a blanked (${blanked * 20} ms)`);
  if (control) ok(!(up.o.length && up.a.length), 'without the retrain: no connection in 40 s');
  else {
    ok(proto() !== firstA && proto()._startupRetrains === 1, 'the digital modem retrained once, on a fresh instance');
    ok(up.o.length && up.a.length, `both connected after (${up.a[0] ? Math.round(up.a[0].bps) : '-'} bps)`);
  }
}

// Phase 4 stalled (a real call sent CPt for 29 s): the digital modem's first instance
// never reads CPt, so its Ri never ends. The analogue modem's deadline (15 s plus five
// round trips after INFO1a) is a start-up retrain; the control holds it off.
for (const control of [false, true]) {
  console.log(`\n[Phase 4 stalled${control ? ': negative control, no analogue deadline' : ''}]`);
  const o = wholeModem('originate', 'V90'), a = wholeModem('answer', 'V90');
  const up = { o: [], a: [] };
  o.on('ready', (i) => up.o.push(i)); a.on('ready', (i) => up.a.push(i));
  const proto = (m) => m.dsp._handshake._protocol;
  let firstO = null, firstA = null;
  for (let b = 0; b < 70 * 50; b++) {
    const po = proto(o), pa = proto(a);
    if (!firstA && pa && pa.up) { firstA = pa; Object.defineProperty(pa, '_cptSeen', { get: () => false, set: () => {} }); }
    if (!firstO && po && po.up) { firstO = po; if (control) Object.defineProperty(po, '_p34At', { get: () => Infinity, set: () => {} }); }
    const x = o.generateAudio(160), y = a.generateAudio(160);
    a.receiveAudio(x); o.receiveAudio(y);
    if (up.o.length && up.a.length) break;
  }
  if (control) ok(!(up.o.length && up.a.length), 'without the deadline: no connection in 70 s');
  else {
    ok(proto(o) !== firstO && proto(o)._startupRetrains === 1, 'the analogue modem retrained once, on a fresh instance');
    ok(up.o.length && up.a.length, `both connected after (${up.o[0] ? Math.round(up.o[0].bps) : '-'} bps)`);
  }
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
