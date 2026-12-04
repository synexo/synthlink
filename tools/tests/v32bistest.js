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
  for (let iter = 0; iter < 5000; iter++) {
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
  const blind = run(`NEGATIVE CONTROL: ${name} caller that needs S`, 'to it\r\n', 'from it\r\n', { A: mk('originate'), B: noS(mk('answer')), rate });
  V32S.trnAxis = trnAxis;
  console.log(`  control ${blind ? 'connected: FAIL ❌' : 'did not connect: as it should ✅'}`);
  all &= !blind;
}
// §8: a renegotiation from data mode, each end asking in turn, down then back up.
function reneg(label, steps, { deaf = false } = {}) {
  const A = new V32bis('originate'), B = new V32bis('answer'), m = { A, B }, rx = { A: '', B: '' };
  if (deaf) B._rnHeard = () => {};
  let up = 0, k = 0, wait = 0, ok = true;
  for (const [x, X] of [['A', A], ['B', B]]) { X.on('ready', () => up++); X.on('data', (d) => { rx[x] += d.toString('latin1'); }); }
  console.log(`\n[${label}]`);
  for (let iter = 0; iter < 4000 && k <= steps.length; iter++) {
    const a = wire(A.generateAudio(160)), b = wire(B.generateAudio(160));
    jitter(B, a); jitter(A, b);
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
const rnDeaf = reneg('NEGATIVE CONTROL: the responder deaf to the preamble', [['A', 9600]], { deaf: true });
console.log(`  control ${rnDeaf ? 'renegotiated: FAIL ❌' : 'did not: as it should ✅'}`);
all &= !rnDeaf;
const seen = V32bis.prototype._suSequenceSeen;
V32bis.prototype._suSequenceSeen = function (hit, rot) {
  return seen.call(this, hit.kind === 'e' ? hit : { ...hit, bits: hit.bits.map((b, k) => (k === 4 || k === 8 ? 1 : b)) }, rot);
};
const deaf = run('NEGATIVE CONTROL: V.32bis deaf to B4 and B8 calls V.32', 'to the V.32 answerer\r\n', 'from it\r\n', { B: v32('answer', false), rate: 9600 });
console.log(`  control ${deaf ? 'passed text: FAIL ❌' : 'no text: as it should ✅'}`);
all &= !deaf;
console.log(`\n=== ${all ? 'ALL PASS ✅' : 'FAILURES ❌'} ===`);
process.exit(all ? 0 : 1);
