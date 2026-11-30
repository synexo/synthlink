'use strict';
// tools/sip — DEVELOPMENT ONLY. G.711 for the real-modem test tool, exact to the
// codeword. Built on tools/bridge/v90net.js's Table 1/V.90 values (after BinModem,
// GPL-3.0-or-later; see NOTICE), so a V.90 digital modem's levels go on the wire as
// the very codewords it chose, and back.
//
// Scale: a float is the sixteen-bit linear value over 32768, the scale the modems
// and the bridge use. Encoding takes the NEAREST codeword (not G.711's truncation),
// which for any decoded level is that level's own codeword; a test pins it.

const { linear, octet, fromOctet } = require('../../bridge/v90net');

const LAWS = { PCMU: 'mu', PCMA: 'a' };

function build(law) {
  // Octet → float.
  const dec = new Float32Array(256);
  for (let o = 0; o < 256; o++) { const { u, negative } = fromOctet(law, o); dec[o] = (negative ? -1 : 1) * linear(law, u) / 32768; }
  // |value| 0..32768 → nearest Ucode, by walking the (rising) table once.
  const mags = Int32Array.from({ length: 128 }, (_, u) => linear(law, u));
  const near = new Uint8Array(32769);
  let u = 0;
  for (let v = 0; v <= 32768; v++) {
    while (u < 127 && Math.abs(mags[u + 1] - v) < Math.abs(mags[u] - v)) u++;
    near[v] = u;
  }
  const encPos = new Uint8Array(128), encNeg = new Uint8Array(128);
  for (let k = 0; k < 128; k++) { encPos[k] = octet(law, k, false); encNeg[k] = octet(law, k, true); }
  return {
    law,
    decode(buf) { const out = new Float32Array(buf.length); for (let i = 0; i < buf.length; i++) out[i] = dec[buf[i]]; return out; },
    encode(f32) {
      const out = Buffer.allocUnsafe(f32.length);
      for (let i = 0; i < f32.length; i++) {
        let v = Math.round(f32[i] * 32768);
        if (v >= 0) { if (v > 32768) v = 32768; out[i] = encPos[near[v]]; }
        else { v = -v; if (v > 32768) v = 32768; out[i] = encNeg[near[v]]; }
      }
      return out;
    },
  };
}

const CODECS = { PCMU: build('mu'), PCMA: build('a') };

/** @param {string} name 'PCMU' | 'PCMA' */
function codec(name) {
  const c = CODECS[name];
  if (!c) throw new Error(`G711: no codec ${name}`);
  return c;
}

module.exports = { codec, LAWS };
