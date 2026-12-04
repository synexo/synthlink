#!/usr/bin/env node
'use strict';
// tools/tests/v90-reneg-check.js — V.90's rate renegotiation (§9.6), whole modems,
// SynthLink against SynthLink, V.42 on, no Rust. bm-v90 [4] holds the digital
// modem's half against BinModem's analogue modem.
//
//   node tools/tests/v90-reneg-check.js
//
// Two ModemDSPs in lockstep reach data mode with LAPM, then one end renegotiates
// in place, the data frames kept in step (§9.6): the analogue modem with S, S̄ and
// CP on the upstream, the digital modem with Rd and R̄d on the downstream, and
// Phase 4's tail from there. The text written after crosses the same V.42 link,
// and no retrain is taken. Then §9.6.1's timeout: a digital modem whose Rd is
// not answered retrains (§9.5.1.1), and the call comes back. Last, the analogue
// modem's line watch: noise takes the rate down and back up, a level that drops
// 3 dB retrains, and a retrain that stalls in noise retrains again.

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { wholeModem } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

function run(who, max, { deafAnalogue = false, blind = true, secs = 30 } = {}) {
  const o = wholeModem('originate', 'V90'), a = wholeModem('answer', 'V90');
  const E = { o, a }, rx = { o: '', a: '' }, ev = [];
  for (const k of ['o', 'a']) {
    E[k].on('ready', (i) => { ev.push(`${k} ready ${i.errorControl}`); E[k].write(Buffer.from(`${k.toUpperCase()} HELLO\r\n`)); });
    E[k].on('data', (d) => { rx[k] += d.toString('latin1'); });
  }
  const proto = (k) => E[k].dsp._handshake._protocol;
  const hooked = new Set();
  let asked = null, wrote = false, first = null;
  for (let b = 0; b < secs * 50; b++) {
    const t = b / 50;
    for (const k of ['o', 'a']) {
      const p = proto(k);
      if (p && !hooked.has(p)) {
        hooked.add(p);
        p.on('renegotiate', (e) => ev.push(`${k} renegotiate ${e.why}`));
        p.on('renegotiated', (e) => ev.push(`${k} renegotiated ${Math.round(e.bps)}/${e.bpsUpstream}`));
        p.on('retrain', (e) => ev.push(`${k} retrain ${e.why}`));
      }
    }
    if (!first && proto('o') && proto('a') && proto('o').carrying && proto('a').carrying) first = { o: proto('o'), a: proto('a') };
    if (first && asked === null && t > 12) {
      if (deafAnalogue) proto('o')._rdMagsNow = null;      // hears no Rd, so never answers
      if (deafAnalogue && blind) proto('o').lineWatch = false;  // nor sees its data spoiled
      asked = proto(who).renegotiate(max);
    }
    if (asked && !wrote && t > secs - 8) { wrote = true; o.write(Buffer.from('O AFTER\r\n')); a.write(Buffer.from('A AFTER\r\n')); }
    const x = o.generateAudio(160), y = a.generateAudio(160);
    a.receiveAudio(x); o.receiveAudio(y);
  }
  return { ev, rx, asked, first, now: { o: proto('o'), a: proto('a') } };
}

const exact = (rx) => rx.o === 'A HELLO\r\nA AFTER\r\n' && rx.a === 'O HELLO\r\nO AFTER\r\n';

{
  console.log('\n[the analogue modem asks for 40 000 down (§9.6.2.1)]');
  const r = run('o', 40000);
  ok(r.asked === true, 'begun from data mode with LAPM up');
  ok(r.ev.includes('o renegotiate asked') && r.ev.includes('a renegotiate far end'), 'the digital modem answered its S (§9.6.1.2)');
  ok(Math.round(r.now.o.bps) === 40000 && Math.round(r.now.a.bps) === 40000, `both at 40 000 down — ${Math.round(r.now.o.bps)} / ${Math.round(r.now.a.bps)}`);
  ok(r.now.o === r.first.o && r.now.a === r.first.a && !r.ev.some((e) => / retrain /.test(e)), 'in place: no retrain, the same instances');
  ok(exact(r.rx), `text exact both ways after, over the same V.42 link — ${JSON.stringify(r.rx)}`);
}
{
  console.log('\n[the digital modem asks, upstream at most 24 000 (§9.6.1.1)]');
  const r = run('a', 24000);
  ok(r.ev.includes('a renegotiate asked') && r.ev.includes('o renegotiate far end'), 'the analogue modem answered its Rd (§9.6.2.2)');
  ok(r.now.o.bpsUpstream === 24000 && r.now.a.bpsUpstream === 24000, `both at 24 000 up — ${r.now.o.bpsUpstream} / ${r.now.a.bpsUpstream}`);
  ok(Math.round(r.now.o.bps) === 56000, 'the downstream is the analogue modem\'s choice, and stays');
  ok(r.now.o === r.first.o && !r.ev.some((e) => / retrain /.test(e)), 'in place: no retrain');
  ok(exact(r.rx), `text exact both ways after — ${JSON.stringify(r.rx)}`);
}
{
  console.log('\n[the digital modem asks, and the analogue modem never hears Rd (§9.6.1)]');
  const r = run('a', 24000, { deafAnalogue: true, secs: 40 });
  ok(r.ev.includes('a retrain asked'), `no E within 5 s and two round trips: a retrain (§9.5.1.1) — ${r.ev.join(', ')}`);
  ok(r.now.a !== r.first.a && r.now.o !== r.first.o && r.now.o.carrying && r.now.a.carrying, 'both retrained onto fresh instances and carry again');
  ok(exact(r.rx), `text exact both ways after — ${JSON.stringify(r.rx)}`);
}
{
  console.log('\n[the same, the analogue modem\'s line watch on: Rd read as data is a collapse]');
  const r = run('a', 24000, { deafAnalogue: true, blind: false, secs: 40 });
  ok(r.ev.includes('o retrain line collapsed') && !r.ev.includes('a retrain asked'), `the analogue modem retrained first — ${r.ev.join(', ')}`);
  ok(r.now.o.carrying && r.now.a.carrying && exact(r.rx), 'both carry again, text exact');
}

// The analogue modem's line watch in data mode (libv90modem's line_watch), V.42 off so
// every corrupted character shows: the digital modem sends numbered lines while the
// line toward the analogue modem worsens. Each negative control turns off what is
// under test and must show the damage it prevents.
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const lineOf = (n) => `L${String(n).padStart(6, '0')} ${ALPHA}\r\n`;

/** One call; `line(t, y)` worsens the analogue modem's input in place. */
function watchRun({ secs, line, watch, hold }) {
  const o = wholeModem('originate', 'V90', { v42: false }), a = wholeModem('answer', 'V90', { v42: false });
  let rx = '', up = 0, sent = 0, t = 0;
  const ev = [], lines = [];
  o.on('ready', () => { up++; });
  o.on('data', (d) => {
    rx += d.toString('latin1');
    let k;
    while ((k = rx.indexOf('\n')) >= 0) { lines.push({ t, s: rx.slice(0, k + 1) }); rx = rx.slice(k + 1); }
  });
  const seen = new Set();
  const proto = () => o.dsp._handshake._protocol;
  for (let b = 0; b < secs * 50; b++) {
    t = b / 50;
    const p = proto();
    if (p && !seen.has(p)) {
      seen.add(p);
      if (hold && seen.size > 1) Object.defineProperty(p, '_p34At', { get: () => Infinity, set: () => {} });
      for (const e of ['retrain', 'renegotiated']) p.on(e, (i) => ev.push({ t, e, why: i && i.why, bps: i && i.bps }));
    }
    if (p && !watch) p.lineWatch = false;
    if (up && b % 2 === 0) a.write(Buffer.from(lineOf(sent++)));       // 37 bytes every 40 ms
    const x = o.generateAudio(160), y = a.generateAudio(160);
    line(t, y);
    a.receiveAudio(x); o.receiveAudio(y);
  }
  const bad = (t0, t1) => lines.filter((l) => l.t >= t0 && l.t < t1 && !/^L\d{6} [A-Z]{26}\r\n$/.test(l.s)).length;
  const good = (t0, t1) => lines.filter((l) => l.t >= t0 && l.t < t1 && /^L\d{6} [A-Z]{26}\r\n$/.test(l.s)).length;
  return { ev, bad, good, up, rate: proto()._rate, instances: seen.size, carrying: proto().carrying };
}

let seed = 1;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// Noise from 12 s to 30 s: enough to spoil 56 000's decisions, not a retrain's worth.
const N0 = 12, N1 = 30;
const noisy = (t, y) => { if (t >= N0 && t < N1) for (let i = 0; i < y.length; i++) y[i] += 0.0005 * gauss(); };
for (const watch of [true, false]) {
  console.log(`\n[noise rises and falls${watch ? '' : ': negative control, no watch'}]`);
  seed = 1;
  const r = watchRun({ secs: 50, line: noisy, watch });
  const down = r.ev.find((e) => e.e === 'renegotiated' && e.t >= N0 && e.t < N1);
  const back = r.ev.find((e) => e.e === 'renegotiated' && e.t >= N1);
  console.log(`  ${JSON.stringify(r.ev)}; bad lines in the noise ${r.bad(N0 + 3, N1)}, after ${r.bad(N1 + 1, 50)}`);
  if (watch) {
    ok(down && down.t < N0 + 2 && down.bps < 56000, `down within 2 s of the noise (${down ? `${down.t} s, ${Math.round(down.bps)} bps` : '-'})`);
    ok(!r.ev.some((e) => e.e === 'retrain'), 'no retrain for noise the rate can carry');
    ok(r.bad(N0 + 3, N1) === 0 && r.good(N0 + 3, N1) > 300, `lines whole at the lower rate (${r.good(N0 + 3, N1)})`);
    ok(back && back.t < N1 + 7 && back.bps === 56000, `back up to 56000 within 7 s of the noise ending (${back ? back.t : '-'} s)`);
    ok(r.bad(N1 + 1, 50) === 0, 'lines whole after');
  } else {
    ok(r.ev.length === 0 && r.rate === 56000, 'no watch: the rate held at 56000');
    ok(r.bad(N0 + 3, N1) >= 20, `no watch: lines spoiled through the noise (${r.bad(N0 + 3, N1)})`);
  }
}

// The level 3 dB down from 12 s for good (a pad switched in): the DIL's levels no
// longer hold, and only a retrain measures them again.
const padded = (t, y) => { if (t >= N0) for (let i = 0; i < y.length; i++) y[i] *= 0.708; };
for (const watch of [true, false]) {
  console.log(`\n[level 3 dB down for good${watch ? '' : ': negative control, no watch'}]`);
  const r = watchRun({ secs: 45, line: padded, watch });
  r.rate = Math.round(r.rate);
  const rt = r.ev.find((e) => e.e === 'retrain');
  console.log(`  ${JSON.stringify(r.ev)}; ${r.rate} bps; bad lines at the end ${r.bad(35, 45)}, whole ${r.good(35, 45)}`);
  if (watch) {
    ok(rt && rt.t < N0 + 2 && /^line /.test(rt.why), `retrained within 2 s (${rt ? `${rt.t} s, ${rt.why}` : '-'})`);
    ok(r.instances >= 2 && r.carrying && r.bad(35, 45) === 0 && r.good(35, 45) > 200, `in data again with lines whole (${r.good(35, 45)})`);
  } else {
    ok(!rt, 'no watch: no retrain');
    ok(r.bad(35, 45) >= 20 || r.good(35, 45) < 20, `no watch: still spoiled at the end (${r.bad(35, 45)} bad, ${r.good(35, 45)} whole)`);
  }
}

// Noise far past any rate from 12 s to 30 s: the receiver collapses and retrains, and
// that retrain's own start-up stalls in the noise. Its deadline retrains it again, and
// once the noise has gone the call is back at 56 000. The control holds that deadline
// off on every retrain's instance, and the call stays stalled.
const swamped = (t, y) => { if (t >= N0 && t < N1) for (let i = 0; i < y.length; i++) y[i] += 0.003 * gauss(); };
for (const hold of [false, true]) {
  console.log(`\n[swamped, then clean${hold ? ': negative control, no deadline on a retrain' : ''}]`);
  seed = 1;
  const r = watchRun({ secs: 60, line: swamped, watch: true, hold });
  console.log(`  ${JSON.stringify(r.ev)}; ${Math.round(r.rate)} bps, whole lines at the end ${r.good(50, 60)}`);
  ok(r.ev.length && r.ev[0].e === 'retrain' && /^line /.test(r.ev[0].why), 'the watch retrained');
  if (!hold) {
    ok(r.ev.some((e) => e.e === 'retrain' && /no /.test(e.why)), 'the stalled retrain retrained again');
    ok(r.carrying && Math.round(r.rate) === 56000 && r.bad(50, 60) === 0 && r.good(50, 60) > 200, `back at 56000, lines whole (${r.good(50, 60)})`);
  } else ok(!r.carrying && r.good(50, 60) === 0, 'no deadline: still not carrying at the end');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
