#!/usr/bin/env node
'use strict';
// tools/tests/fsk-timing-check.js — the FSK receivers' bit timing, with nothing
// else running: characters sent back to back after a long mark idle, at every
// phase of the transmitter's bit grid against the receiver's samples.
//
//   node tools/tests/fsk-timing-check.js        FSK_DIR=<dir> to test another tree
//
// Back to back is the hard case: one stop bit, then the next start bit, so a stop
// vote that runs late lands in it and the frame is dropped. The first character
// after an idle is the late one, its start edge detected against filters charged
// by the mark. A synthetic signal does not reproduce it (a written byte starts on
// the modulator's own grid, so only three phases exist), so the second half is
// the real thing: what our V.21 answerer heard in a dsptest2 call that lost the
// caller's first character, one second of mark and then "hi\r" back to back
// (tools/tests/vectors/v21-first-char.s16, 16-bit at 8 kHz). Timed from the
// start edge alone, the old receiver read it as "i\r", one call in four.
//
// V.23 the same, both channels, and then a real Conexant's 1200 bps forward
// channel through an ATA (vectors/v23-conexant-forward.ulaw, G.711 µ-law as it
// arrived): its 0-to-1 edges reach us later than its 1-to-0 edges, and spandsp's
// framer (each bit read at 70% and held from 30%, tones compared raw), the
// negative control, loses characters in it. Last, V.23 §8.4's detector levels.

const path = require('path');
const DIR = process.env.FSK_DIR || path.join(__dirname, '..', '..');
const P = (f) => path.join(DIR, 'vendor', 'src', 'dsp', 'protocols', f);
const { V21Modulator, V21Demodulator } = require(P('V21'));
const B103 = require(P('Bell103'));
const { V23 } = require(P('V23'));
const { codec } = require(path.join(DIR, 'tools', 'sip', 'lib', 'G711'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

const TEXT = Buffer.from('hi\r\nyou said: hi\r\n');

/** One run: `lead` samples of mark, the text back to back, mark after; what decodes. */
function run(Mod, Dem, txCh, rxCh, lead) {
  const mod = new Mod(txCh), dem = new Dem(rxCh);
  const got = [];
  dem.on('data', (d) => got.push(...d));
  dem.process(mod.generate(16000 + lead));          // two seconds of idle, and the phase
  mod.write(TEXT);
  for (let k = 0; k < 40; k++) dem.process(mod.generate(160));
  return Buffer.from(got);
}

for (const [name, Mod, Dem, txCh, rxCh] of [
  ['V.21 channel 1 (caller)', V21Modulator, V21Demodulator, 1, 2],
  ['V.21 channel 2 (answerer)', V21Modulator, V21Demodulator, 2, 1],
  ['Bell 103 originate', B103.Bell103Modulator, B103.Bell103Demodulator, 1, 2],
  ['Bell 103 answer', B103.Bell103Modulator, B103.Bell103Demodulator, 2, 1],
]) {
  if (!Mod || !Dem) { ok(false, `${name}: classes not found`); continue; }
  const bad = [];
  for (let lead = 0; lead < 27; lead++) {
    const got = run(Mod, Dem, txCh, rxCh, lead);
    if (!got.equals(TEXT)) bad.push(`${lead}:${JSON.stringify(got.toString('latin1').slice(0, 8))}`);
  }
  ok(bad.length === 0, `${name}: every phase of the bit grid decodes exactly${bad.length ? ` — failed at ${bad.slice(0, 6).join(' ')}` : ''}`);
}

{
  const fs = require('fs');
  const b = fs.readFileSync(path.join(__dirname, 'vectors', 'v21-first-char.s16'));
  const pcm = new Int16Array(b.buffer, b.byteOffset, b.length / 2);
  const x = Float32Array.from(pcm, (v) => v / 32768);
  const dem = new V21Demodulator(2); const got = [];
  dem.on('data', (d) => got.push(...d));
  for (let i = 0; i < x.length; i += 160) dem.process(x.subarray(i, i + 160));
  const text = Buffer.from(got).toString('latin1');
  ok(text === 'hi\r', `a real call's first character after an idle is not lost — ${JSON.stringify(text)}`);
}

for (const [name, tx, rx, step] of [['V.23 forward (1200)', 'answer', 'originate', 1], ['V.23 backward (75)', 'originate', 'answer', 9]]) {
  const bad = [];
  for (let lead = 0; lead < 8000 / (rx === 'originate' ? 1200 : 75); lead += step) {
    const mod = new V23(tx), dem = new V23(rx), got = [];
    dem.on('data', (d) => got.push(...d));
    dem.receiveAudio(mod.generateAudio(16000 + lead));
    mod.write(TEXT);
    const n = rx === 'originate' ? 40 : 400;
    for (let k = 0; k < n; k++) dem.receiveAudio(mod.generateAudio(160));
    const g = Buffer.from(got);
    if (!g.equals(TEXT)) bad.push(`${lead}:${JSON.stringify(g.toString('latin1').slice(0, 8))}`);
  }
  ok(bad.length === 0, `${name}: every phase of the bit grid decodes exactly${bad.length ? ` — failed at ${bad.slice(0, 6).join(' ')}` : ''}`);
}

{
  const fs = require('fs');
  const x = codec('PCMU').decode(fs.readFileSync(path.join(__dirname, 'vectors', 'v23-conexant-forward.ulaw')));
  const WANT = 'HELLO-FROM-CONEXANT-10\r?HELLO-FROM-SYNTHLINK-10\r';
  const read = (old) => {
    const m = new V23('originate'), d = m.demodulator, got = [];
    m.on('data', (b) => got.push(...b));
    if (old) oldFramer(d);
    for (let i = 0; i < x.length; i += 160) m.receiveAudio(x.subarray(i, i + 160));
    return Buffer.from(got).toString('latin1');
  };
  const text = read(false), ctl = read(true);
  ok(text === WANT, `a real Conexant's V.23 forward channel decodes exactly — ${JSON.stringify(text)}`);
  ok(ctl !== WANT, `control, spandsp's framer: it does not — ${JSON.stringify(ctl)}`);
}

/** spandsp's FSK_FRAME_MODE_FRAMED: read at 70% of the bit, held from 30%; raw tones. */
function oldFramer(d) {
  const SR = 8000;
  const lvl = {}; for (const k of [0, 1]) Object.defineProperty(lvl, k, { get: () => 1, set: () => {} });
  d._lvl = lvl;
  let last = -1;
  d._processFrameBit = function (b) {
    if (this._framePos === -2) { if (b === 0) { this._baudPhase = 0.3 * SR; this._framePos = -1; this._frameInProg = 0; } return; }
    if (this._framePos === -1) {
      if (b !== 0) { this._framePos = -2; return; }
      this._baudPhase += this._baudInc;
      if (this._baudPhase >= SR) { this._framePos = 0; last = -1; this._baudPhase -= SR; }
      return;
    }
    this._baudPhase += this._baudInc;
    if (this._baudPhase < 0.6 * SR) return;
    if (last < 0) last = b;
    if (last !== b) { this._framePos = -2; return; }
    if (this._baudPhase < SR) return;
    if (this._framePos > 7) { if (b === 1) this.emit('data', Buffer.from([this._frameInProg & 0xff])); this._framePos = -2; }
    else this._frameInProg |= b << this._framePos++;
    this._baudPhase -= SR; last = -1;
  };
}

// V.23 §8.4: each channel's detector ON above −43 dBm0, OFF below −48; this end's
// own transmit (the other channel) as a 25 dB echo does not turn it on.
{
  const dbm = (f) => 3.17 + 20 * Math.log10(Math.sqrt(f.reduce((a, v) => a + v * v, 0) / f.length) / Math.SQRT1_2);
  const tx = (role) => { const m = new V23(role); m.write(Buffer.from('U'.repeat(200))); const o = new Float32Array(16000); for (let k = 0; k < o.length; k += 160) o.set(m.generateAudio(160), k); return o; };
  const heard = (role, sig, at) => {
    const m = new V23(role), g = Math.pow(10, (at - dbm(sig.subarray(4000))) / 20);
    let on = 0;
    for (let k = 0; k < sig.length; k += 160) { m.receiveAudio(sig.subarray(k, k + 160).map((v) => v * g)); if (k >= 8000 && m.carrierDetected) on++; }
    return on / 50;
  };
  for (const [rx, far] of [['answer', 'originate'], ['originate', 'answer']]) {
    const f = tx(far), own = tx(rx);
    const r = [heard(rx, f, -43), heard(rx, f, -48), heard(rx, own, -35)];
    ok(r[0] === 1 && r[1] === 0 && r[2] === 0, `V.23 ${rx}: ON at −43, OFF at −48, its own echo at −35 off — ${r.join(' / ')}`);
  }
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
