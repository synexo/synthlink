'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later

const { buildSdp } = require('./SipParser');

const CODECS = [
  { name: 'PCMU', payloadType: 0, clockRate: 8000 },
  { name: 'PCMA', payloadType: 8, clockRate: 8000 },
];

/** An offer: both laws, µ-law preferred. */
function offer(addr, port) { return buildSdp({ addr, port, codecs: CODECS }) + 'a=ptime:20\r\n'; }

/** An answer naming the one codec chosen. */
function answer(addr, port, name, sessionId) {
  return buildSdp({ addr, port, codecs: CODECS.filter((c) => c.name === name), sessionId }) + 'a=ptime:20\r\n';
}

/**
 * What a description asks for: the first of OUR codecs it also lists, and where
 * its audio goes. Formats are matched by static payload type or rtpmap name.
 */
function pick(sdp) {
  const audio = sdp && sdp.media && sdp.media.find((m) => m.type === 'audio' && m.port > 0);
  if (!audio) return null;
  const named = (fmt) => ((audio.rtpmap[fmt] || {}).codec || '').toUpperCase();
  let codec = null;
  for (const c of CODECS) {
    if (audio.formats.some((f) => f === String(c.payloadType) || named(f) === c.name)) { codec = c.name; break; }
  }
  if (!codec) return null;
  const conn = audio.connection || sdp.connection || {};
  return { codec, addr: conn.address || '', port: audio.port };
}

module.exports = { offer, answer, pick, CODECS };
