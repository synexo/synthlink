'use strict';
// Protocol-unit loopback: two V32bis instances wired generateAudio<->receiveAudio
// with Int16 quantization + RX jitter, no ModemDSP/Handshake. Verifies the pure
// DSP: 128-point trellis-coded 16-QAM, Table 1 differential, convolutional Y0,
// role-asymmetric scrambler, UART framing, acquisition, continuous decode at
// 14400, and the Table 5 rate exchange. Then against V.32 (§1 e), Table 5's Note 1):
// 9600 both ways, non-redundant unless the V.32 end offers trellis; its control,
// V.32bis deaf to B4 and B8, passes no text. And an answerer that goes from AC
// straight into TRN (a real Conexant after V.8): the caller must train on TRN alone;
// its control, unable to, must not connect. Then §8's rate renegotiation from data
// mode, either end asking, down and back up; its control's responder is deaf to it.
const { V32bis } = require('../../vendor/src/dsp/protocols/V32bis');
const { V32 } = require('../../vendor/src/dsp/protocols/V32');
const V32S = require('../../vendor/src/dsp/protocols/V32Startup');

function wire(f) { const o = new Float32Array(f.length); for (let n = 0; n < f.length; n++) { let s = Math.max(-1, Math.min(1, f[n])); o[n] = ((s * 32767) | 0) / 32768; } return o; }
function jitter(dst, f32) { let o = 0; while (o < f32.length) { const n = 1 + Math.floor(Math.random() * 50); dst.receiveAudio(f32.subarray(o, Math.min(f32.length, o + n))); o += n; } }

function run(label, payloadAB, payloadBA, { A = new V32bis('originate'), B = new V32bis('answer'), rate = 14400, coding = null } = {}) {
  let rA = [], rB = [], readyA = false, readyB = false;
  A.on('ready', () => { readyA = true; });
  B.on('ready', () => { readyB = true; });
  A.on('data', d => { for (const x of d) rA.push(x); });
  B.on('data', d => { for (const x of d) rB.push(x); });

  const BLOCK = 160; let wroteAB = false, wroteBA = false;
  // A call is up and through by ~810 blocks; a control that never connects stops at 2000.
  for (let iter = 0; iter < 2000; iter++) {
    const a = wire(A.generateAudio(BLOCK));
    const b = wire(B.generateAudio(BLOCK));
    jitter(B, a); jitter(A, b);
    if (readyA && readyB && !wroteAB) { A.write(Buffer.from(payloadAB, 'latin1')); wroteAB = true; }
    if (readyA && readyB && !wroteBA) { B.write(Buffer.from(payloadBA, 'latin1')); wroteBA = true; }
    if (wroteAB && wroteBA && rB.length >= payloadAB.length && rA.length >= payloadBA.length) break;
  }
  const gotAB = Buffer.from(rB).toString('latin1');
  const gotBA = Buffer.from(rA).toString('latin1');
  const okAB = gotAB.startsWith(payloadAB), okBA = gotBA.startsWith(payloadBA);
  console.log(`\n[${label}]`);
  console.log(`  ready A=${readyA} B=${readyB}   peerRate A=${A.peerRate} B=${B.peerRate}   bps A=${A.bps} B=${B.bps}`);
  console.log(`  A->B ${okAB ? 'OK ✅' : 'FAIL ❌'} (${rB.length}B)  got=${JSON.stringify(gotAB.slice(0, 48))}`);
  console.log(`  B->A ${okBA ? 'OK ✅' : 'FAIL ❌'} (${rA.length}B)  got=${JSON.stringify(gotBA.slice(0, 48))}`);
  const codes = [A, B].map(codeOf).join(' '), want = `${coding}/${coding} ${coding}/${coding}`;
  if (coding) console.log(`  9600 coded (tx/rx) ${codes}, want ${want} ${codes === want ? '✅' : '❌'}`);
  return okAB && okBA && readyA && readyB && A.bps === rate && B.bps === rate && (!coding || codes === want);
}

function codeOf(m) {
  if (m instanceof V32bis) return `${m._txNR ? 'nr' : 'tcm'}/${m._rxNR ? 'nr' : 'tcm'}`;
  return `${m._txMode === 'tcm' ? 'tcm' : 'nr'}/${m._dataTcm ? 'tcm' : 'nr'}`;
}
const v32 = (role, trellis) => { const m = new V32(role); m.setTrellis(trellis); return m; };

// measure TX RMS of a data block (sanity for squelch tuning)
(() => {
  const M = new V32bis('originate');
  for (let i = 0; i < 400; i++) M.generateAudio(160);          // run past handshake into data
  M.write(Buffer.from('x'.repeat(4000)));
  let sum = 0, cnt = 0;
  for (let i = 0; i < 200; i++) { const a = M.generateAudio(160); for (const v of a) { sum += v * v; cnt++; } }
  console.log(`TX data RMS ≈ ${Math.sqrt(sum / cnt).toFixed(4)} (target ~0.1)`);
})();

let all = true;
all &= run('short', 'Hello, V.32bis @ 14400!\r\n', 'BBS banner ready>\r\n');
all &= run('longer', 'The quick brown fox jumps over the lazy dog 0123456789 '.repeat(8),
                     'ANSI \x1b[2J\x1b[H terminal stream at fourteen-four '.repeat(8));
for (const trellis of [false, true]) {
  const coding = trellis ? 'tcm' : 'nr', t = `trellis ${trellis ? 'on' : 'off'}`;
  all &= run(`V.32bis calls V.32, ${t}`, 'to the V.32 answerer\r\n', 'from it\r\n', { B: v32('answer', trellis), rate: 9600, coding });
  all &= run(`V.32 calls V.32bis, ${t}`, 'to the V.32bis answerer\r\n', 'from it\r\n', { A: v32('originate', trellis), rate: 9600, coding });
}
function noS(m) {
  const build = m._buildConditioning;
  m._buildConditioning = function (...a) {
    if (this._condTagged) return build.apply(this, a);
    const { buildS, buildSbar } = V32S;
    V32S.buildS = () => []; V32S.buildSbar = () => [];
    try { return build.apply(this, a); } finally { V32S.buildS = buildS; V32S.buildSbar = buildSbar; }
  };
  return m;
}
for (const [name, mk] of [['V.32bis', (r) => new V32bis(r)], ['V.32', (r) => v32(r, true)]]) {
  const rate = name === 'V.32' ? 9600 : 14400;
  all &= run(`${name} answerer without S`, 'to it\r\n', 'from it\r\n', { A: mk('originate'), B: noS(mk('answer')), rate });
  const trnAxis = V32S.trnAxis;
  V32S.trnAxis = () => null;
  // A retrain sends S, so the stalled start-up's own retrain is refused here.
  const firstOnly = (m) => { const b = m._beginRetrain; m._beginRetrain = function (w) { if (!/^no (E|R3) after/.test(w)) b.call(this, w); }; return m; };
  const blind = run(`NEGATIVE CONTROL: ${name} caller that needs S`, 'to it\r\n', 'from it\r\n', { A: firstOnly(mk('originate')), B: firstOnly(noS(mk('answer'))), rate });
  V32S.trnAxis = trnAxis;
  console.log(`  control ${blind ? 'connected: FAIL ❌' : 'did not connect: as it should ✅'}`);
  all &= !blind;
}
// A far signal that steps mid-data (a real Conexant after V.8 stepped about 0.6
// samples): the receiver must resync without a retrain; its control, unable to.
function delayFrom(D) {
  const H = 16, hist = new Float32Array(2 * H + 1), taps = [];
  for (let k = 0; k <= 2 * H; k++) { const x = k - H - D; taps.push((x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) * (0.54 + 0.46 * Math.cos(Math.PI * (k - H) / (H + 1)))); }
  let n = 0;
  const f = (x) => {
    const o = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++, n++) {
      hist.copyWithin(0, 1); hist[2 * H] = x[i];
      if (n < f.at) { o[i] = hist[H]; continue; }       // H samples late before the step too
      let y = 0; for (let k = 0; k <= 2 * H; k++) y += taps[k] * hist[2 * H - k];
      o[i] = y;
    }
    return o;
  };
  f.at = Infinity;
  return f;
}
function jumpRun(label, D, { resyncs = (n) => n > 0 } = {}) {
  const A = new V32bis('originate'), B = new V32bis('answer'), step = delayFrom(D);
  const line = (k) => `line ${k} of the far end's stream, all of it after the step`;
  const text = Array.from({ length: 150 }, (_, k) => line(k) + '\r\n').join('');
  let rA = [], ready = 0, sent = false, taken = 0, clock = 0;
  A.on('ready', () => ready++); B.on('ready', () => ready++);
  A.on('data', (d) => { for (const x of d) rA.push(x); });
  A.on('resync', (e) => { if (e.phase === 'taken') taken++; });
  for (let iter = 0; iter < 2500 && rA.length < text.length; iter++) {
    const a = wire(A.generateAudio(160));
    if (ready === 2 && step.at === Infinity) step.at = clock + 8000;
    const b = step(wire(B.generateAudio(160)));
    clock += 160;
    jitter(B, a); jitter(A, b);
    if (ready === 2 && !sent) { B.write(Buffer.from(text, 'latin1')); sent = true; }
  }
  const got = new Set(Buffer.from(rA).toString('latin1').split('\r\n'));
  const lost = Array.from({ length: 150 }, (_, k) => k).filter((k) => !got.has(line(k)));
  // The search's window and its work, under 0.2 s (6 lines at 14 400), then nothing more.
  const ok = !A.retrains && lost.length <= 6 && resyncs(taken);
  console.log(`\n[${label}]\n  resyncs ${taken}, retrains ${A.retrains || 0}, lines lost ${lost.length} [${lost.slice(0, 12)}] ${ok ? '✅' : '❌'}`);
  return ok;
}
all &= jumpRun('a clean line: no resync', 0, { resyncs: (n) => n === 0 });
all &= jumpRun('the far end steps 0.625 samples mid-data', 0.625);
all &= jumpRun('the far end slips -1.4 samples mid-data', -1.4);
{
  const rs = V32bis.prototype._resyncStep;
  V32bis.prototype._resyncStep = function () {};
  const blind = jumpRun('NEGATIVE CONTROL: no resync, 0.625 samples', 0.625, { resyncs: () => true });
  V32bis.prototype._resyncStep = rs;
  console.log(`  control ${blind ? 'rode it out: FAIL ❌' : 'lost the stream: as it should ✅'}`);
  all &= !blind;
}
// §8: a renegotiation from data mode, each end asking in turn, down then back up.
function reneg(label, steps, { deaf = false, block = 0 } = {}) {
  const A = new V32bis('originate'), B = new V32bis('answer'), m = { A, B }, rx = { A: '', B: '' };
  if (deaf) B._rnHeard = () => {};
  let up = 0, k = 0, wait = 0, ok = true;
  for (const [x, X] of [['A', A], ['B', B]]) { X.on('ready', () => up++); X.on('data', (d) => { rx[x] += d.toString('latin1'); }); }
  console.log(`\n[${label}]`);
  for (let iter = 0; iter < 4000 && k <= steps.length; iter++) {
    const a = wire(A.generateAudio(block || 160)), b = wire(B.generateAudio(block || 160));
    if (block) { B.receiveAudio(a); A.receiveAudio(b); } else { jitter(B, a); jitter(A, b); }
    if (up < 2 || ++wait < 100) continue;
    if (k > 0) {
      const [who, bps] = steps[k - 1], t = `after ${who}>${bps}`;
      const good = A.bps === bps && B.bps === bps && rx.A.includes(`B ${t}`) && rx.B.includes(`A ${t}`) && !A.retrains && !B.retrains;
      console.log(`  ${t}: bps ${A.bps}/${B.bps}, renegotiations ${A.renegotiations}/${B.renegotiations}, retrains ${A.retrains || 0}/${B.retrains || 0}, text ${rx.A.includes(`B ${t}`) && rx.B.includes(`A ${t}`)} ${good ? '✅' : '❌'}`);
      ok = ok && good;
    }
    if (k < steps.length) {
      const [who, bps] = steps[k];
      if (!m[who].renegotiate(bps)) { console.log(`  ${who} refused ${bps} ❌`); ok = false; }
      A.write(Buffer.from(`A after ${who}>${bps}\r\n`)); B.write(Buffer.from(`B after ${who}>${bps}\r\n`));
    }
    k++; wait = 0;
  }
  return ok && k > steps.length;
}
all &= reneg('§8 renegotiation: B asks 9600, A asks 4800, B asks 14400', [['B', 9600], ['A', 4800], ['B', 14400]]);
// 40 ms blocks: the far end's R5, E and 24T of ones land in one, before our R4
// reaches the sequence boundary where it may end. The control ends §8 when the
// receiver is done, as this class did; its R4 then ran on for good.
all &= reneg('§8 renegotiation in 40 ms blocks', [['B', 9600]], { block: 320 });
{
  const done = V32bis.prototype._rnDone;
  V32bis.prototype._rnDone = function () { if (this._rn && this._rn.rxDone) { this._rn = null; this.renegotiations++; this.emit('retrained', { bps: this._rate, renegotiated: true }); } };
  const early = reneg('NEGATIVE CONTROL: §8 ended by the receiver alone, 40 ms blocks', [['B', 9600]], { block: 320 });
  V32bis.prototype._rnDone = done;
  console.log(`  control ${early ? 'renegotiated: FAIL ❌' : 'did not: as it should ✅'}`);
  all &= !early;
}
const rnDeaf = reneg('NEGATIVE CONTROL: the responder deaf to the preamble', [['A', 9600]], { deaf: true });
console.log(`  control ${rnDeaf ? 'renegotiated: FAIL ❌' : 'did not: as it should ✅'}`);
all &= !rnDeaf;
// A far end that cannot read us at 14 400 and keeps offering it (a real Conexant
// after V.8): each retrain that does not hold steps our offer down until one does.
// Controls: no step down never settles; R1 ended on S alone deadlocks when S is missed.
let seed = 7;
const gauss = () => { const r = () => ((seed = (seed * 1103515245 + 12345) >>> 0) + 1) / 4294967297; return Math.sqrt(-2 * Math.log(r())) * Math.cos(2 * Math.PI * r()); };
function falls(label, { noise = 0.06, secs = 40, b = () => {} } = {}) {
  const A = new V32bis('originate'), B = new V32bis('answer');
  B._lineRoom = () => true;
  const unsat = B._unsatisfactory.bind(B);
  B._unsatisfactory = (...x) => { const keep = B._rates, r = unsat(...x); if (r) B._rates = keep; return r; };
  b(A, B);
  let up = 0, on = false, text = '', n = 0;
  A.on('ready', () => up++); B.on('ready', () => up++);
  B.on('data', (d) => { text += d.toString('latin1'); });
  for (let i = 0; i < secs * 50; i++) {
    const a = wire(A.generateAudio(160));
    if (on && A.bps >= 14400) for (let k = 0; k < a.length; k++) a[k] += noise * gauss();
    jitter(B, a); jitter(A, wire(B.generateAudio(160)));
    if (up === 2) on = true;
    if (on && i % 25 === 0) A.write(Buffer.from(`line ${++n}\r\n`));
  }
  const last = text.split('\r\n').filter((l) => /^line \d+$/.test(l)).map((l) => +l.slice(5));
  const held = last.length >= 20 && last[last.length - 1] >= n - 4;
  console.log(`\n[${label}]\n  bps ${A.bps}/${B.bps}, retrains ${A.retrains || 0}/${B.retrains || 0}, lines ${last.length} of ${n}, the last ${last[last.length - 1] || 0} ${held ? '✅' : '❌'}`);
  return { held, bps: A.bps };
}
{
  const r = falls('a far end deaf to 14 400 in data: step down');
  all &= r.held && r.bps < 14400;
  const c = falls('NEGATIVE CONTROL: no step down', { b: (A) => { A._stepDown = () => {}; } });
  console.log(`  control ${c.held ? 'settled: FAIL ❌' : 'never settled: as it should ✅'}`);
  all &= !c.held;
  const g = falls('NEGATIVE CONTROL: R1 ends on S alone', { b: (A, B) => {
    for (const M of [A, B]) M._suRateGateOpen = function () { return this._su.which === 'r1' ? this._sawPeerS : V32bis.prototype._suRateGateOpen.call(this); };
  } });
  console.log(`  control ${g.held ? 'settled: FAIL ❌' : 'never settled: as it should ✅'}`);
  all &= !g.held;
}
// §8 asked by the far end, our R5 lost (outbound 04 call 2): the retrain that follows
// offers no more than its R4 asked; its control comes back at 14 400.
function lostR5(label, { b = () => {} } = {}) {
  const A = new V32bis('originate'), B = new V32bis('answer');
  b(A, B);
  B._rnSymbol = () => {};
  let up = 0, asked = false, rx = '', waited = 0;
  A.on('ready', () => up++); B.on('ready', () => up++);
  A.on('data', (d) => { rx += d.toString('latin1'); });
  for (let i = 0; i < 3000; i++) {
    jitter(B, wire(A.generateAudio(160))); jitter(A, wire(B.generateAudio(160)));
    if (up < 2 || ++waited < 100) continue;
    if (!asked) { asked = B.renegotiate(9600); B._rates = B._ratesCfg; }
    if (asked && A.retrains && A._rxOpen && i % 25 === 0) B.write(Buffer.from('after\r\n'));
  }
  const ok = A.retrains > 0 && A.bps <= 9600 && rx.includes('after');
  console.log(`\n[${label}]\n  bps ${A.bps}/${B.bps}, retrains ${A.retrains || 0}/${B.retrains || 0}, text after ${rx.includes('after')} ${ok ? '✅' : '❌'}`);
  return ok;
}
all &= lostR5('§8 from the far end, our R5 lost: the retrain keeps to its R4');
{
  const c = lostR5('NEGATIVE CONTROL: R4 not kept', { b: (A) => { A._farAsked = () => {}; } });
  console.log(`  control ${c ? 'kept to 9600: FAIL ❌' : 'came back above it: as it should ✅'}`);
  all &= !c;
}
const seen = V32bis.prototype._suSequenceSeen;
V32bis.prototype._suSequenceSeen = function (hit, rot) {
  return seen.call(this, hit.kind === 'e' ? hit : { ...hit, bits: hit.bits.map((b, k) => (k === 4 || k === 8 ? 1 : b)) }, rot);
};
const deaf = run('NEGATIVE CONTROL: V.32bis deaf to B4 and B8 calls V.32', 'to the V.32 answerer\r\n', 'from it\r\n', { B: v32('answer', false), rate: 9600 });
console.log(`  control ${deaf ? 'passed text: FAIL ❌' : 'no text: as it should ✅'}`);
all &= !deaf;
console.log(`\n=== ${all ? 'ALL PASS ✅' : 'FAILURES ❌'} ===`);
process.exit(all ? 0 : 1);
