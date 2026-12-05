'use strict';
/**
 * v90-dil-level-check — the LEVEL CHARACTER of the DIL this modem requests.
 *
 * §8.4.1/V.90 leaves the descriptor to the analogue modem, so every bound here
 * is ours: a constant floor under every segment and no long climb across them
 * (a reference tracking the chord in ascending order once swept 58 dB). The
 * bounds are stated numbers, not the transmitter's constants, and the
 * descriptor goes through buildDIL/parseDIL first, so what is measured is what a
 * receiver recovers. The reference sits at U_INFO, the codeword TRN1d and Jd
 * ride, so the DIL carries Phase 3's own level as its floor.
 *
 * Run: node tools/tests/v90-dil-level-check.js
 */
const P3 = require('../../vendor/src/dsp/protocols/V90Phase3');
const { V90 } = require('../../vendor/src/dsp/protocols/V90');

let fail = 0;
const ok = (cond, msg) => { if (!cond) { console.error('  FAIL:', msg); fail++; } };

// G.711's magnitude for a Ucode on the 14-bit scale (Table 1/V.90), restated
// so V90Mapper cannot redefine "level" here.
const mag = (u) => (((((u & 15) << 1) | 33) << ((u >> 4) & 7))) - 33;
const FULL = mag(127);

// ── The descriptor as a receiver gets it ────────────────────────────────────
const built = new V90('originate')._dil;
ok(built && built.n > 0, 'the analogue modem installs a DIL descriptor at construction');
const desc = P3.parseDIL(P3.buildDIL(built));
ok(desc.sync && desc.crcOk, 'the descriptor round-trips through Table 12 with a valid CRC');
ok(desc.n === built.n, `N survives the round trip (${desc.n})`);

// ── Segment levels ─────────────────────────────────────────────────────────
// RMS of a segment's symbols in dB re full scale; only differences are used.
const segs = P3.dilSegments(desc);
const levels = segs.map((s) => {
  let e = 0;
  for (const y of s.syms) e += mag(y.ucode) ** 2;
  return 10 * Math.log10(e / s.syms.length / FULL ** 2);
});
const lo = Math.min(...levels), hi = Math.max(...levels);
const spread = hi - lo;

// 12 dB: loose against the 6.9 dB a constant reference gives, tight against 58.1.
ok(spread <= 12,
  `the DIL sequence spans ${spread.toFixed(1)} dB — a constant reference keeps it under 12`);

// No segment may be a hole. Same statement from the other side, and the one
// that fails first if a future descriptor probes a low chord with no anchor.
for (let i = 0; i < levels.length; i++) {
  ok(hi - levels[i] <= 12,
    `segment ${i} (chord ${segs[i].chord}, Ucode ${segs[i].ucode}) sits ` +
    `${(hi - levels[i]).toFixed(1)} dB under the loudest`);
}

// ── No crescendo: bound the longest run of rising segments ─────────────────
let run = 1, longest = 1;
for (let i = 1; i < levels.length; i++) {
  if (levels[i] > levels[i - 1]) { run++; if (run > longest) longest = run; } else run = 1;
}
ok(longest <= 4,
  `the longest run of rising segments is ${longest} of ${levels.length} — the order must not sort by level`);
ok(levels.some((v, i) => i > 0 && v < levels[i - 1]),
  'the sequence falls somewhere; a monotone DIL is a sweep, not a probe');

// ── The ordering keeps the coverage: every codeword up to a third of full
// scale (V90Dil's LOUDEST, 2457 here) but U_INFO, once ─────────────────────
const uRef = desc.ref[0];
const wanted = [];
for (let u = 0; u < 128; u++) if (u !== uRef && mag(u) * 4 <= 0.3 * 32768) wanted.push(u);
ok(JSON.stringify([...desc.ucodes].sort((a, b) => a - b)) === JSON.stringify(wanted),
  `every codeword up to a third of full scale but U_INFO is asked for, once (${desc.n} of ${wanted.length})`);
for (let i = 1; i < desc.ucodes.length; i++) {
  ok(Math.abs(desc.ucodes[i] - desc.ucodes[i - 1]) >= 3,
    `segments ${i - 1} and ${i} (Ucodes ${desc.ucodes[i - 1]}, ${desc.ucodes[i]}) are three or more apart, so a reader can tell them apart`);
}

// ── A reference must anchor, not follow ─────────────────────────────────────
ok(new Set(desc.ref).size === 1,
  `REFc is one value for all eight chords (got ${[...new Set(desc.ref)].join(',')})`);
ok(desc.ref.every((r) => r > 0),
  'REFc is non-zero — a zero-bearing DIL group would collide with the Sd discriminator');
for (const s of segs) {
  ok(s.ucode !== desc.ref[s.chord - 1],
    `segment ucode ${s.ucode} differs from its REFc — a segment where they coincide carries nothing`);
}

// ── The patterns: one frame of references, then five of the codeword ───────
// §8.4.1 restarts SP and TP each 36-symbol segment; SP nearly all one sign
// would be a spectral line.
const segLen = segs[0].length;
ok(segs.every((x) => x.length === 36), `every segment is six data frames (${segLen} symbols)`);
ok(desc.tp.length === 36 && desc.tp.every((b, n) => !!b === n >= 6), 'TP: the first frame references, the other five the codeword');
{
  const ones = desc.sp.slice(0, 36).reduce((t, b) => t + (b ? 1 : 0), 0);
  ok(ones >= 12 && ones <= 24, `SP is balanced over the 36 that play — ${ones} ones`);
}

// ── The rest of Phase 3 sits in the same band ──────────────────────────────
// §8.4.5 puts TRN1d and Jd on U_INFO and §8.4.4 Sd four Uchords above, so a
// flat DIL must not sit 45 dB off them.
const analogue = new V90('originate');
const uInfo = analogue._uInfo;
ok(P3.uInfoValid(uInfo), `U_INFO ${uInfo} is inside Table 10's range`);
const trn1d = 10 * Math.log10(mag(uInfo) ** 2 / FULL ** 2);
const sd = 10 * Math.log10((4 / 6) * mag(P3.sdWUcode(uInfo)) ** 2 / FULL ** 2);
// The step from the DIL's loudest segment up to TRN1d, and to Sd 4.3 dB above:
// 6 and 10 dB catch a drifted Phase 3.
ok(uRef === uInfo, `the references are U_INFO (${uRef}), the codeword TRN1d and Jd ride`);
ok(trn1d >= lo - 3 && trn1d <= hi + 6,
  `TRN1d/Jd at ${trn1d.toFixed(1)} dB is within 6 dB above the DIL's band ${lo.toFixed(1)}…${hi.toFixed(1)}`);
ok(sd >= lo - 3 && sd <= hi + 10,
  `Sd at ${sd.toFixed(1)} dB is within 10 dB above the DIL's band ${lo.toFixed(1)}…${hi.toFixed(1)}`);

console.log(`Phase 3: TRN1d/Jd ${trn1d.toFixed(1)} dB, Sd ${sd.toFixed(1)} dB (U_INFO ${uInfo})`);
console.log(`DIL: ${desc.n} segments, ${lo.toFixed(1)} → ${hi.toFixed(1)} dB, ` +
  `spread ${spread.toFixed(1)} dB, longest rising run ${longest}`);
console.log(fail ? `\nFAILED (${fail})` : '\nv90-dil-level-check OK');
process.exit(fail ? 1 : 0);
