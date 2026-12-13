#!/usr/bin/env node
'use strict';
// tools/tests/v22-level-check.js — V.22 and V.22bis whole modems, SynthLink
// against SynthLink, V.8 and V.42 on, no Rust: the edge of §4.4's receive range,
// and V.22bis's §6.4 retrain (libv90modem's, the far end that has one, is lv-v90's).
//
//   node tools/tests/v22-level-check.js
//
// Each end transmits at −10 dBm0 and the line takes 32 dB, so each receives −42:
// inside −43, where circuit 109 must come ON. Three things stopped that:
//   - V.22bis's S1 detector and V.22's scrambled-binary-1 detector had their level
//     floors AT −43, which a −42 signal's 20 ms reading fell under often enough to
//     miss S1 (the caller stayed at 1200 while the answerer went to 2400) or to
//     hold the caller in SB1 for ever. Both are at −46 now, as V.21's is.
//   - The demodulator dropped carrier on the first sample under −48, where §3.2/
//     V.22bis has circuit 109 turn OFF 40 to 65 ms after the level falls; at −42
//     the 4 ms meter's dips on scrambled data restarted it mid-frame.
// And at −50, under −48, where it must not respond, neither end connects.
// The V.42 case: a caller whose CM did not say LAPM, 250 ms away each way. Its ODP
// starts a round trip and 765 ms after our data mode (§6.3.1/V.22); one T400 ran
// out first and the call went without error control (a Conexant over 60 ms of
// jitter and a lost packet).
// (BinModem's V.8 signals are 9 dB under its data, so it is no reference here.)

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { wholeModem } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

function run(proto, lossDb, secs = 14) {
  const g = Math.pow(10, -lossDb / 20);
  const o = wholeModem('originate', proto), a = wholeModem('answer', proto);
  const up = {}, rx = { o: '', a: '' };
  o.on('ready', (i) => { up.o = i; o.write(Buffer.from('O SAYS HI\r\n')); });
  a.on('ready', (i) => { up.a = i; a.write(Buffer.from('A SAYS HI\r\n')); });
  o.on('data', (d) => { rx.o += d.toString('latin1'); });
  a.on('data', (d) => { rx.a += d.toString('latin1'); });
  for (let b = 0; b < secs * 50; b++) {
    const x = o.generateAudio(160), y = a.generateAudio(160);
    a.receiveAudio(x.map((v) => v * g)); o.receiveAudio(y.map((v) => v * g));
  }
  return { up, rx };
}

for (const [proto, bps] of [['V22bis', 2400], ['V22', 1200]]) {
  console.log(`\n[${proto} at −42 dBm0 each way]`);
  const { up, rx } = run(proto, 32);
  ok(up.o && up.a && up.o.bps === bps && up.a.bps === bps, `both at ${bps} — ${up.o && up.o.bps} / ${up.a && up.a.bps}`);
  ok(up.o && up.a && up.o.errorControl === 'LAPM' && up.a.errorControl === 'LAPM', 'both with LAPM');
  ok(rx.o === 'A SAYS HI\r\n' && rx.a === 'O SAYS HI\r\n', `text exact both ways — ${JSON.stringify(rx)}`);

  console.log(`\n[${proto} at −50 dBm0 each way]`);
  const q = run(proto, 40, 10);
  ok(!q.up.o && !q.up.a, 'neither end connects under −48');
}

// §6.4: a line that dies for 3 s and comes back, or a retrain asked for. `watch: false`
// holds the loss-of-equalisation watch off (NEGATIVE CONTROL); noise is seeded.
function line({ secs = 20, noise = 0, from = 8, until = 11, seed = 1, force = null, watch = true }) {
  const { V22bis } = require(path.join(ROOT, 'vendor', 'src', 'dsp', 'protocols', 'V22'));
  const keep = V22bis.prototype._watchLoss;
  if (!watch) V22bis.prototype._watchLoss = () => {};
  let x = seed >>> 0;
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return (x + 1) / 4294967297; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const m = { o: wholeModem('originate', 'V22bis'), a: wholeModem('answer', 'V22bis') };
  const rx = { o: '', a: '' }, rt = { o: [], a: [] }, msg = { o: 'AFTER FROM O\r\n', a: 'AFTER FROM A\r\n' };
  let t = 0;
  for (const k of ['o', 'a']) m[k].on('data', (d) => { rx[k] += d.toString('latin1'); });
  for (let b = 0; b < secs * 50; b++, t = b / 50) {
    const x1 = m.o.generateAudio(160), y1 = m.a.generateAudio(160), n = t >= from && t < until ? noise : 0;
    m.a.receiveAudio(n ? x1.map((v) => v + n * gauss()) : x1); m.o.receiveAudio(n ? y1.map((v) => v + n * gauss()) : y1);
    for (const k of ['o', 'a']) {
      const p = m[k].dsp._handshake._protocol;
      if (p && !p._seen) { p._seen = true; p.on('retrained', () => rt[k].push(t)); }
      if (force && force[1] === k && b === force[0] * 50) p.retrain();
    }
    if (b === (secs - 4) * 50) { m.o.write(Buffer.from(msg.o)); m.a.write(Buffer.from(msg.a)); }
  }
  V22bis.prototype._watchLoss = keep;
  return { rt, through: rx.o.includes(msg.a) && rx.a.includes(msg.o) };
}

console.log('\n[V22bis start-up: S1 is 100 ± 3 ms at both ends (§6.3.1.1.2 b, §6.3.1.1.1 d)]');
{
  const m = { o: wholeModem('originate', 'V22bis'), a: wholeModem('answer', 'V22bis') }, s1 = { o: 0, a: 0 };
  for (let b = 0; b < 300; b++) {
    const x1 = m.o.generateAudio(160), y1 = m.a.generateAudio(160);
    for (const k of ['o', 'a']) { const p = m[k].dsp._handshake._protocol; if (p && p.phase === 'u0011') s1[k] += 20; }
    m.a.receiveAudio(x1); m.o.receiveAudio(y1);
  }
  // Entered from the receive side, the answerer's lost its first block (80 ms).
  ok(s1.o === 100 && s1.a === 100, `S1 sent for ${s1.o} / ${s1.a} ms`);
}

console.log('\n[V22bis §6.4: 3 s of noise that drowns it, then a clean line]');
for (const seed of [1, 2, 3, 4]) {
  const r = line({ noise: 0.12, seed });
  ok(r.rt.o.length >= 1 && r.rt.a.length >= 1 && r.through,
     `seed ${seed}: both ends retrain and text crosses after — retrained o ${r.rt.o} / a ${r.rt.a}`);
}
const ctl = line({ noise: 0.12, watch: false });
ok(!ctl.through, 'NEGATIVE CONTROL: with the loss watch held off nothing crosses after the noise');

console.log('\n[V22bis §6.4: a retrain asked for at either end, on a clean line]');
for (const who of ['o', 'a']) {
  const r = line({ force: [8, who], secs: 14 });
  ok(r.rt.o.length === 1 && r.rt.a.length === 1 && r.through, `${who} asks: one retrain each end, text after — ${r.rt.o} / ${r.rt.a}`);
}

console.log('\n[V22bis: 30 s of noise it still decides through]');
const steady = line({ noise: 0.05, from: 6, until: 99, secs: 36 });
ok(steady.rt.o.length === 0 && steady.rt.a.length === 0, 'noise alone asks for no retrain');

// NEGATIVE CONTROL: with no allowance for the caller's later start, T400 is one.
function late(oneWayMs, allow = true) {
  const St = require(path.join(ROOT, 'vendor', 'src', 'ec', 'Stack')).Stack;
  const keep = St.prototype.farEndLater;
  if (!allow) St.prototype.farEndLater = function () { return this; };
  const o = wholeModem('originate', 'V22'), a = wholeModem('answer', 'V22');
  const h = a.dsp._handshake, up = h._dataUp;
  h._dataUp = function (i) { this._v8Lapm = false; return up.call(this, i); };
  const ec = {}, rx = { o: '', a: '' };
  o.on('ready', (i) => { ec.o = i.errorControl; o.write(Buffer.from('O SAYS HI\r\n')); });
  a.on('ready', (i) => { ec.a = i.errorControl; a.write(Buffer.from('A SAYS HI\r\n')); });
  o.on('data', (d) => { rx.o += d.toString('latin1'); });
  a.on('data', (d) => { rx.a += d.toString('latin1'); });
  const oa = new Array(oneWayMs * 8).fill(0), ao = new Array(oneWayMs * 8).fill(0);
  for (let b = 0; b < 16 * 50; b++) {
    const x = o.generateAudio(160), y = a.generateAudio(160), ra = new Float32Array(160), ro = new Float32Array(160);
    for (let i = 0; i < 160; i++) { oa.push(x[i]); ao.push(y[i]); ra[i] = oa.shift() * 0.5; ro[i] = ao.shift() * 0.5; }
    a.receiveAudio(ra); o.receiveAudio(ro);
  }
  St.prototype.farEndLater = keep;
  return { ec, rx };
}

console.log('\n[V22, V.42 detection 250 ms away, the caller\'s CM without LAPM]');
{
  const r = late(250);
  ok(r.ec.o === 'LAPM' && r.ec.a === 'LAPM' && r.rx.o === 'A SAYS HI\r\n' && r.rx.a === 'O SAYS HI\r\n',
     `both with LAPM, text exact both ways — ${JSON.stringify(r.ec)} ${JSON.stringify(r.rx)}`);
  const c = late(250, false);
  ok(c.ec.a === 'NONE', `NEGATIVE CONTROL: one T400, the answerer went without error control — ${JSON.stringify(c.ec)}`);
}

// Without V.8 the answerer tells a V.32 caller's AA (1800 Hz) from V.22 by the
// 1800 Hz bin, where a 2-wire line also returns its own guard tone: a CX93010
// behind an ATA, 15 dB down, and no V.22 call ever came up.
function echoed(proto, { echoDb = -15, delayMs = 40, tone = null, echoBlind = false, magOnly = false, secs = 16 }) {
  const P = require(path.join(ROOT, 'vendor', 'src', 'dsp', 'protocols', 'V22'))[proto];
  if (echoBlind) Object.defineProperty(P.prototype, '_echo', { get: () => ({ re: 0, im: 0 }), set() {}, configurable: true });
  const ncfg = require(path.join(ROOT, 'vendor', 'synthlink-config')).modem.native, keepMag = ncfg.v22MagOnlyDetect;
  ncfg.v22MagOnlyDetect = magOnly;
  const o = wholeModem('originate', proto, { v8: false }), a = wholeModem('answer', proto, { v8: false });
  const rx = { o: '', a: '' }, up = {};
  o.on('ready', (i) => { up.o = i.bps; o.write(Buffer.from('O SAYS HI\r\n')); });
  a.on('ready', (i) => { up.a = i.bps; a.write(Buffer.from('A SAYS HI\r\n')); });
  o.on('data', (d) => { rx.o += d.toString('latin1'); });
  a.on('data', (d) => { rx.a += d.toString('latin1'); });
  const g = Math.pow(10, echoDb / 20), back = new Array(delayMs * 8).fill(0);
  for (let b = 0, n = 0; b < secs * 50; b++) {
    const x = o.generateAudio(160), y = a.generateAudio(160), ra = new Float32Array(160);
    for (let i = 0; i < 160; i++, n++) {
      back.push(y[i]);
      ra[i] = x[i] * 0.5 + back.shift() * g + (tone && n >= tone * 8000 ? 0.03 * Math.cos(2 * Math.PI * 1800.3 * n / 8000) : 0);
    }
    a.receiveAudio(ra); o.receiveAudio(y.map((v) => v * 0.5));
  }
  if (echoBlind) delete P.prototype._echo;
  ncfg.v22MagOnlyDetect = keepMag;
  return up.o && up.a && rx.o === 'A SAYS HI\r\n' && rx.a === 'O SAYS HI\r\n';
}

for (const proto of ['V22', 'V22bis']) {
  console.log(`\n[${proto} answering without V.8, its own echo 15 dB down]`);
  ok([40, 200, 500].every((d) => echoed(proto, { delayMs: d })), 'up, text exact both ways, the echo 40, 200 and 500 ms back');
  ok(echoed(proto, { echoDb: -10 }), 'and 10 dB down');
}
// V22bis knows its caller by S1 and comes up through this tone, as it always has.
ok(!echoed('V22', { tone: 5.6 }), 'V22: a far 1800 Hz tone from before the caller starts still holds it off');
ok(echoed('V22', { tone: 5.6, magOnly: true }), 'NEGATIVE CONTROL: without the 1800 Hz test the same call comes up');
ok(!echoed('V22', { echoBlind: true }), 'NEGATIVE CONTROL: V22 taking its own guard tone for the far end\'s never comes up');

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
