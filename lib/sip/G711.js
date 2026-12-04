'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// G.711 exact to the codeword: levels per G.711 Tables 1a/2a (V.90 Table 1), and
// encoding to the NEAREST codeword, so a V.90 digital modem's choice survives.

function linear(law, u) {
  const chord = u >> 4, step = u & 15;
  if (law === 'mu') return 4 * (((2 * step + 33) << chord) - 33);
  return u < 32 ? 16 * u + 8 : ((2 * step + 33) << (chord - 1)) * 8;
}
// Octets carry the bit inversions G.711 specifies: all bits for µ-law, the even
// bits for A-law.
function octet(law, u, negative) {
  if (law === 'mu') return negative ? 0x7f - u : 0xff - u;
  return ((negative ? u : 0x80 | u) ^ 0x55) & 0xff;
}
function fromOctet(law, o) {
  if (law === 'mu') { const negative = o < 0x80; return { u: negative ? 0x7f - o : 0xff - o, negative }; }
  const raw = o ^ 0x55;
  return { u: raw & 0x7f, negative: (raw & 0x80) === 0 };
}

function build(law) {
  const dec = new Float32Array(256);
  for (let o = 0; o < 256; o++) { const { u, negative } = fromOctet(law, o); dec[o] = (negative ? -1 : 1) * linear(law, u) / 32768; }
  const mags = Int32Array.from({ length: 128 }, (_, u) => linear(law, u));
  const near = new Uint8Array(32769);
  let u = 0;
  for (let v = 0; v <= 32768; v++) {
    while (u < 127 && Math.abs(mags[u + 1] - v) < Math.abs(mags[u] - v)) u++;
    near[v] = u;
  }
  const pos = new Uint8Array(128), neg = new Uint8Array(128);
  for (let k = 0; k < 128; k++) { pos[k] = octet(law, k, false); neg[k] = octet(law, k, true); }
  return {
    law,
    silence: pos[0],
    decode(buf) { const out = new Float32Array(buf.length); for (let i = 0; i < buf.length; i++) out[i] = dec[buf[i]]; return out; },
    encode(f32) {
      const out = Buffer.allocUnsafe(f32.length);
      for (let i = 0; i < f32.length; i++) {
        let v = Math.round(f32[i] * 32768);
        if (v >= 0) out[i] = pos[near[v > 32768 ? 32768 : v]];
        else { v = -v; out[i] = neg[near[v > 32768 ? 32768 : v]]; }
      }
      return out;
    },
  };
}

const CODECS = { PCMU: build('mu'), PCMA: build('a') };
const PAYLOAD_TYPES = { PCMU: 0, PCMA: 8 };

function codec(name) {
  const c = CODECS[name];
  if (!c) throw new Error(`G711: no codec ${name}`);
  return c;
}

module.exports = { codec, linear, octet, fromOctet, PAYLOAD_TYPES };
