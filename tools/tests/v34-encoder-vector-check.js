'use strict';
// tools/tests/v34-encoder-vector-check.js — V34Coder against BinModem's V.34
// data-mode encoder, point for point.
//
//   node tools/tests/v34-encoder-vector-check.js
//
// tools/tests/vectors/bm-v34-encoder.json was written by BinModem's encoder (see
// tools/bridge/examples/v34_encoder_vectors.rs, which names the rev): from B1
// (§10.1.3.1, every register at zero), a fixed bit source through clause 7's
// scrambler, then §9's parser, shell mapper, differential encoder, mapper, trellis
// and superframe inversions. Needs no Rust — the vector is data.
//
// Not a round trip, and that is the point. Our receiver discards U0, so a loopback
// is green with the trellis wrong; this was red with Figure 9's Im = +1 row
// transcribed with two entries swapped, which is exactly what it was. EXACT: these
// are lattice points, not samples. A mismatch is a disagreement between two
// readings of the Recommendation — read the clause, then decide which is wrong.

const fs = require('fs');
const path = require('path');
const { V34Coder, makeConfig, RATE_CONFIGS: CONFIGS } = require('../../vendor/src/dsp/protocols/V34Mapper');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors', 'bm-v34-encoder.json'), 'utf8'));
let pass = 0, fail = 0;

for (const c of V.cases) {
  const cfg = makeConfig(CONFIGS[c.config]);
  const coder = new V34Coder(cfg);
  // The generator's bit source: xorshift32, low bit.
  let x = parseInt(V.seed, 16) >>> 0;
  const src = () => { x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0; return x & 1; };
  // Clause 7: GPC = 1 + x⁻¹⁸ + x⁻²³ for the call modem, GPA = 1 + x⁻⁵ + x⁻²³ for
  // the answer modem, from zero at B1.
  const tap = c.scrambler === 'call' ? 17 : 4;
  const reg = new Array(23).fill(0);
  const scr = (b) => { const o = b ^ reg[tap] ^ reg[22]; reg.unshift(o); reg.pop(); return o; };
  const got = [];
  for (let i = 0; got.length < c.points.length; i++) {
    const high = cfg.isHighFrame(i);
    const bits = Array.from({ length: high ? cfg.frameBitsHigh : cfg.frameBitsLow }, () => scr(src()));
    for (const p of coder.encodeFrame(bits, high)) got.push([p.i, p.q]);
  }
  let first = -1;
  for (let k = 0; k < c.points.length; k++) {
    if (got[k][0] !== c.points[k][0] || got[k][1] !== c.points[k][1]) { first = k; break; }
  }
  if (first < 0) { pass++; console.log(`  ok   ${c.config} ${c.scrambler}: ${c.points.length} points identical`); }
  else {
    fail++;
    console.log(`  FAIL ${c.config} ${c.scrambler}: first difference at 2D symbol ${first} ` +
                `(4D interval ${first >> 1}) — ours ${JSON.stringify(got[first])}, BinModem ${JSON.stringify(c.points[first])}`);
  }
}
// What a far end's MP may ask of our transmitter: 32- and 64-state codes, the
// non-linear encoder, expanded shaping, and precoding with taps a real Conexant
// sent (tools/bridge/examples/v34_encoder_features.rs). Points leave the grid here,
// so the match is to BinModem's six decimals.
const { expandedFraming } = require('../../vendor/src/dsp/protocols/V34Mapper');
const F = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors', 'bm-v34-encoder-features.json'), 'utf8'));
const run = (cfg, coder, n) => {
  let x = parseInt(F.seed, 16) >>> 0;
  const src = () => { x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0; return x & 1; };
  const reg = new Array(23).fill(0);
  const scr = (b) => { const o = b ^ reg[17] ^ reg[22]; reg.unshift(o); reg.pop(); return o; };
  const got = [];
  for (let i = 0; got.length < n; i++) {
    const high = cfg.isHighFrame(i);
    const bits = Array.from({ length: high ? cfg.frameBitsHigh : cfg.frameBitsLow }, () => scr(src()));
    for (const p of coder.encodeFrame(bits, high)) got.push([p.i, p.q]);
  }
  return got;
};
for (const c of F.cases) {
  const base = CONFIGS[c.config];
  const cfg = makeConfig(c.expanded ? expandedFraming(base) : base);
  const tag = `${c.config} ${c.code}-state${c.nonlinear ? ' Θ' : ''}${c.expanded ? ' expanded' : ''} precoder ${c.precoding}`;
  if (cfg.mRings !== c.m) { fail++; console.log(`  FAIL ${tag}: M = ${cfg.mRings}, BinModem's is ${c.m}`); continue; }
  const coder = new V34Coder(cfg, { code: c.code, nonlinear: c.nonlinear, precoding: c.h });
  // The 16-state plain case would take the original path; take the new one too.
  if (coder.plain) coder.plain = false;
  // BinModem's points leave at unit power and are scaled back by grid_scale, which
  // is the non-linear energy: ours are in grid units before that, so the same.
  const got = run(cfg, coder, c.points.length);
  let first = -1, worst = 0;
  for (let k = 0; k < c.points.length; k++) {
    const d = Math.max(Math.abs(got[k][0] - c.points[k][0]), Math.abs(got[k][1] - c.points[k][1]));
    worst = Math.max(worst, d);
    if (d > 2e-6 && first < 0) first = k;
  }
  if (first < 0) { pass++; console.log(`  ok   ${tag}: ${c.points.length} points, worst ${worst.toExponential(1)}`); }
  else { fail++; console.log(`  FAIL ${tag}: first difference at 2D symbol ${first} — ours ${JSON.stringify(got[first])}, BinModem ${JSON.stringify(c.points[first])}`); }
}

console.log(`\nv34-encoder-vector-check: ${pass} passed, ${fail} failed  [${V.source}]`);
process.exit(fail ? 1 : 0);
