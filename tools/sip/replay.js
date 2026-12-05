#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip/replay.js — DEVELOPMENT ONLY: one real-modem call, again, offline.
//
//   node tools/sip/replay.js <capture dir> [--proto P] [--dsp-log debug] [--ptime 30]
//        [--until secs] [--v34-rate R] [--v90-rate R] [--gain dB] [--tx-gain dB]
//        [--v32-trellis] [--watch f,..] [--trace m,..] [--role answer|originate] [--v8 off]
//
// answer.js runs the modem on the gateway's clock: each RTP packet received is
// that many samples of line time, and the modem transmits exactly that much in
// reply. So what it sent is a function of what it heard and of nothing else, bar
// Handshake's few wall-clock timers. Feeding a capture's rx.wav back through a
// fresh answering ModemDSP, a packet at a time and paced in real time for those
// timers, puts the modem back through the same call, with whatever logging is
// wanted this time; and its transmit is held against tx.wav to show the replay
// is faithful: identical up to the first sample where a timer landed elsewhere,
// or the code under test now behaves differently.
//
// --ptime is the gateway's packet size, ms (the SPA2102 sends 30). --proto
// defaults to the capture directory's suffix. --watch a,b,c prints those fields of
// the running protocol instance whenever one changes (read-only instrumentation:
// nothing in the modem is touched).

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def; };
const dir = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
if (!dir) { console.error('usage: replay.js <capture dir> [--proto P] [--dsp-log L] [--ptime ms] [--until s]'); process.exit(2); }

const AUTO = ['V90', 'V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21'];
const callLog = (() => { try { return fs.readFileSync(path.join(dir, 'call.log'), 'utf8'); } catch (_) { return ''; } })();
// --role originate: a dial.js capture (its call.log says "role originate"), our modem calling.
const role = opt('--role', /^role originate/m.test(callLog) ? 'originate' : 'answer');
const proto = opt('--proto', path.basename(path.resolve(dir)).split('_').pop());
// dial.js's call.log names what it offered ("offered V34/V32bis/..."): its --menu.
const offered = (/^role originate; offered ([\w/]+)/m.exec(callLog) || [])[1];
const menu = role === 'originate' && proto === 'auto' ? (offered ? offered.split('/') : require('../../lib/sip/ModemLeg').CALL)
           : proto === 'auto' ? AUTO : [proto];

const config = require('../../vendor/synthlink-config');
const nat = config.modem.native;
nat.protocolPreference = menu.slice();
nat.v8ModulationModes = menu.slice();
// answer.js's --v34-rate, read back from its call.log ("V.34 rate ceiling N"), or given.
{
  let fromLog = null;
  try { const m = /V\.34 rate ceiling (\d+)/.exec(fs.readFileSync(path.join(dir, 'call.log'), 'utf8')); if (m) fromLog = +m[1]; } catch (_) {}
  nat.v34Rate = +opt('--v34-rate', fromLog || 33600);
}
// answer.js's --v34-p4-trn, read back from its call.log ("V.34 Phase 4 TRN N s"), or given.
{
  let fromLog = null;
  try { const m = /V\.34 Phase 4 TRN ([\d.]+) s/.exec(fs.readFileSync(path.join(dir, 'call.log'), 'utf8')); if (m) fromLog = +m[1]; } catch (_) {}
  const v = opt('--v34-p4-trn', null);
  if (v !== null) nat.v34Phase4TrnS = +v; else if (fromLog !== null) nat.v34Phase4TrnS = fromLog;
}
// answer.js's --v34-hc3429 and --v34-emph, read back from its call.log.
{
  const logTxt = (() => { try { return fs.readFileSync(path.join(dir, 'call.log'), 'utf8'); } catch (_) { return ''; } })();
  nat.v34HighCarrier3429 = /V\.34 high carrier at 3429/.test(logTxt) || opt('--v34-hc3429', '0') === '1';
  nat.v34PreEmphasis = !/V\.34 pre-emphasis off/.test(logTxt) && opt('--v34-emph', 'on') !== 'off';
}
// answer.js's --v8 off and --ec off, read back from its call.log ("V.8 off", "V.42 off").
{
  const logTxt = (() => { try { return fs.readFileSync(path.join(dir, 'call.log'), 'utf8'); } catch (_) { return ''; } })();
  nat.enableV8 = !/\bV\.8 off\b/.test(logTxt) && opt('--v8', 'on') !== 'off';
  nat.errorControl = { ...nat.errorControl, enabled: !/\bV\.42 off\b/.test(logTxt) };
  // dial.js's --v32-trn ("V.32 TRN N"), or --v32-trn here
  const trn = +((logTxt.match(/\bV\.32 TRN (\d+)/) || [])[1] || opt('--v32-trn', 0));
  if (trn) require('../../vendor/src/dsp/protocols/V32bis').V32bis.trnSymbols = trn;
  const mirror = +((logTxt.match(/\bV\.32 mirror (-?1)\b/) || [])[1] || opt('--v32-mirror', 0));
  if (mirror) require('./slipmirror').install(Math.sign(mirror));
}
nat.v90Rate = +opt('--v90-rate', 56000);
config.logging.level = opt('--dsp-log', 'debug');

const { ModemDSP } = require('../../vendor/src/dsp/ModemDSP');
const { codec } = require('./lib/G711');

function wav(file) {
  const b = fs.readFileSync(file);
  const i = b.indexOf('data');
  const fmt = b.readUInt16LE(20);
  // A capture whose answer.js was stopped mid-call never had its size written: take the rest.
  const n = b.readUInt32LE(i + 4) || b.length - i - 8;
  return { octets: b.subarray(i + 8, i + 8 + n), law: fmt === 6 ? 'PCMA' : 'PCMU' };
}
const rx = wav(path.join(dir, 'rx.wav')), tx = wav(path.join(dir, 'tx.wav'));
const c = codec(rx.law);
nat.v90Law = c.law;
const pktFromLog = /rx packets of (\d+) samples/.exec(callLog);
const spp = opt('--ptime', null) !== null ? +opt('--ptime', 30) * 8 : pktFromLog ? +pktFromLog[1] : 240;
const preTx = +((/first rx after (\d+) tx samples/.exec(callLog) || [])[1] || 0);
// --gain dB scales what was received, for a diagnosis that asks "is it the level?".
// The transmit then parts from tx.wav where the modem decides differently.
const gain = Math.pow(10, +opt('--gain', 0) / 20);
const until = +opt('--until', Infinity) * 8000;
// --tx-gain: the call's answer.js --tx-gain, which call.log records; the transmit
// is scaled by it before the comparison with tx.wav, as answer.js scaled it.
let txGainDb = opt('--tx-gain', null);
if (txGainDb === null) {
  try { const m = /tx gain (-?[\d.]+) dB/.exec(fs.readFileSync(path.join(dir, 'call.log'), 'utf8')); txGainDb = m ? m[1] : 0; } catch (_) { txGainDb = 0; }
}
const txGain = Math.pow(10, +txGainDb / 20);
// answer.js's --rx-gain and --noise, from call.log, with its seeds: the same line again.
const { impairment } = require('./impair');
const rxGainLog = +((/rx gain (-?[\d.]+) dB/.exec(callLog) || [])[1] || 0), noiseLog = (/noise (-?[\d.]+) dBm0/.exec(callLog) || [])[1];
const rxImpair = impairment(rxGainLog, noiseLog, 1);
const txNoise = /_(V90|auto)$/.test(path.basename(path.resolve(dir))) ? null : impairment(0, noiseLog, 2);

const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(2)}s`;
const dsp = new ModemDSP(role);
let sent = 0, diverged = null;
dsp.on('audioOut', (f32) => {
  if (txGain !== 1) f32 = f32.map((v) => v * txGain);
  if (txNoise) f32 = txNoise(Float32Array.from(f32));
  const o = c.encode(f32);
  for (let i = 0; i < o.length && diverged === null; i++) {
    if (sent + i >= tx.octets.length) break;
    if (o[i] !== tx.octets[sent + i]) diverged = sent + i;
  }
  sent += o.length;
  line.pump();
});
// answer.js's line: its banner, its echo, its commands (/retrain, /reneg, /flood,
// /stats) answered as the call answered them, so data mode replays as well. A
// dial.js capture (originate) types on a wall-clock timer and gets none of it.
const { EchoLine } = require('./lib/EchoLine');
// Each /stats reply the call sent: from call.log, or for a capture older than that
// note, from the run's modem.txt (the calling modem's screen, one level up).
const statsReplies = (() => {
  const logged = [...callLog.matchAll(/\/stats reply (\[.*\])\s*$/gm)].map((m) => JSON.parse(m[1]));
  if (logged.length) return logged;
  let screen = '';
  try { screen = fs.readFileSync(path.join(dir, '..', 'modem.txt'), 'latin1'); } catch (_) { return []; }
  const lines = screen.split('\n').map((l) => l.replace(/\r$/, '')), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '>> /stats' || lines[i + 1] !== '/stats') continue;
    const reply = [];
    for (let j = i + 2; j < lines.length && lines[j] !== ''; j++) reply.push(lines[j]);
    out.push(reply);
  }
  return out;
})();
class ReplayLine extends EchoLine {
  note(s) { console.log(`[replay line ${(sent / 8000).toFixed(3)}s] ${s}`); }
  stats() {
    const r = statsReplies.shift();
    if (!r) this.note('/stats: no record of its reply; the transmit parts from tx.wav here');
    return r || ['(replay)'];
  }
  hangup(why) { this.note(`hang up (${why})`); }
}
const line = new ReplayLine();
line.dsp = dsp;
dsp.on('phase', (d) => console.log(`[replay ${stamp()} line ${(sent / 8000).toFixed(3)}s] phase ${d.protocol || ''} ${d.phase} ${d.signal}`));
dsp.on('connected', (i) => {
  console.log(`[replay ${stamp()}] CONNECT ${i.protocol} ${i.bps} ${i.errorControl || ''} ${i.compression || ''}`);
  line.info = i;
  const p = i.instance;
  if (p && typeof p.on === 'function') {
    p.on('retrain', (e) => line.note(`retrain (${e && e.why || ''})`));
    p.on('retrained', (e) => line.note(`${e && e.renegotiated ? 'renegotiated' : 'retrained'} at ${e && e.bps} bps`));
  }
  if (role === 'answer') line.greet(i);
});
dsp.on('data', (b) => { console.log(`[replay ${stamp()}] data ${JSON.stringify(b.toString('latin1'))}`); if (role === 'answer') line.echo(b); });
// --v32-trellis, as answer.js's; read from call.log when that call used it.
let trellis = argv.includes('--v32-trellis');
try { trellis = trellis || /V\.32 trellis offered/.test(fs.readFileSync(path.join(dir, 'call.log'), 'utf8')); } catch (_) {}
// answer.js since m55 replies to each packet before taking it in ("tx first" in its
// start line); before, it took the packet in first. The replay follows the call's.
let txFirst = false;
try { txFirst = /network clock, tx first/.test(fs.readFileSync(path.join(dir, 'call.log'), 'utf8')); } catch (_) {}
if (trellis) {
  const hs = dsp._handshake, sel = hs._selectProtocol.bind(hs);
  hs._selectProtocol = (...a) => { const r = sel(...a); const p = hs._protocol; if (p && p.setTrellis) p.setTrellis(true); return r; };
}
dsp.start({ txClock: 'external' });
if (preTx) dsp.clockTx(preTx);     // what the calling modem sent on its own clock first

const watch = (opt('--watch', '') || '').split(',').filter(Boolean);
let lastWatch = '';
function inspect() {
  const p = dsp._handshake && dsp._handshake._protocol;
  if (!p || !watch.length) return;
  const v = watch.map((k) => {
    let x; try {
      if (k.endsWith('()')) x = p[k.slice(0, -2)]();
      else x = k.split('.').reduce((o, f) => (o == null ? o : o[f]), p);
    } catch (e) { x = `!${e.message}`; }
    if (typeof x === 'number') x = Math.round(x * 1e4) / 1e4;
    return `${k}=${JSON.stringify(x)}`;
  }).join(' ');
  if (v !== lastWatch) { lastWatch = v; console.log(`[replay line ${(at / 8000).toFixed(3)}s] ${v}`); }
}

// --trace m1,m2 logs each call of those protocol-instance methods (args summarised).
const traced = new Set();
const traceList = (opt('--trace', '') || '').split(',').filter(Boolean);
function hook() {
  const p = dsp._handshake && dsp._handshake._protocol;
  if (!p) return;
  for (const m of traceList) {
    if (traced.has(p.constructor.name + m) || typeof p[m] !== 'function') continue;
    traced.add(p.constructor.name + m);
    const orig = p[m];
    p[m] = function (...args) {
      const sum = args.map((a) => { try { const j = JSON.stringify(a, (k, v) => (Array.isArray(v) && v.length > 24 ? `[${v.length}]` : v)); return j && j.length > 300 ? j.slice(0, 300) + '…' : j; } catch (_) { return String(a); } });
      console.log(`[replay line ${(at / 8000).toFixed(3)}s] ${m}(${sum.join(', ')})`);
      return orig.apply(this, args);
    };
  }
}

let at = 0;
const timer = setInterval(() => {
  // Real time: one packet per ptime, as the gateway sent them.
  const due = Math.floor((Date.now() - t0) / (spp / 8));
  while (at < Math.min(rx.octets.length, until) && at / spp < due) {
    const f = c.decode(rx.octets.subarray(at, at + spp));
    if (gain !== 1) for (let i = 0; i < f.length; i++) f[i] *= gain;
    if (rxImpair) rxImpair(f);
    if (txFirst) { dsp.clockTx(f.length); dsp.receiveAudio(f); } else { dsp.receiveAudio(f); dsp.clockTx(f.length); }
    at += spp;
    hook(); inspect();
  }
  if (at >= Math.min(rx.octets.length, until)) {
    clearInterval(timer); dsp.stop();
    console.log(`[replay] done: ${(at / 8000).toFixed(2)}s fed; transmit ` +
      (diverged === null ? `identical to tx.wav over ${(Math.min(sent, tx.octets.length) / 8000).toFixed(2)}s`
                         : `first differs from tx.wav at ${(diverged / 8000).toFixed(4)}s`));
    process.exit(0);
  }
}, 5);
