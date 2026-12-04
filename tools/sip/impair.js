'use strict';
// tools/sip/impair.js — DEVELOPMENT ONLY: a poorer line between the gateway and
// answer.js (--rx-gain, --noise), seeded so replay.js puts back exactly what the
// modem heard.
const { rmsAt } = require('../../vendor/src/dsp/LineLevel');

/** Gaussian noise at `dbm0` and a gain of `db`, applied in place; null when neither. */
function impairment(db, dbm0, seed) {
  const g = Math.pow(10, (+db || 0) / 20), sd = dbm0 == null || dbm0 === '' ? 0 : rmsAt(+dbm0);
  if (g === 1 && !sd) return null;
  let s = seed >>> 0 || 1, spare = null;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s + 0.5) / 4294967296; };
  const gauss = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    const r = Math.sqrt(-2 * Math.log(rnd())), t = 2 * Math.PI * rnd();
    spare = r * Math.sin(t); return r * Math.cos(t);
  };
  return (f32) => { for (let i = 0; i < f32.length; i++) f32[i] = f32[i] * g + (sd ? sd * gauss() : 0); return f32; };
}

module.exports = { impairment };
