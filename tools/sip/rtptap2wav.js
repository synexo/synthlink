#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip/rtptap2wav.js — DEVELOPMENT ONLY: turn a raw RTP tap into a capture.
//
//   node tools/sip/rtptap2wav.js <..._ext.rtp> [out dir]
//
// The tap is a local test patch to synthmodem's RtpBridge (RTP_TAP_DIR), which
// sees every packet of a call that slmodemd answers: <time>_ext.rtp is what the
// ATA sent (the calling modem's signal) and <time>_int.rtp what went back (the
// answering modem's). Each record is [u32 length][f64 ms since start][RTP packet].
// This writes them as answer.js's captures are written — rx.wav (the far modem),
// tx.wav (the answering modem), G.711 as carried — so replay.js's analyses and
// the scratch tools read a known-good call the same way as ours. Packets go in
// sequence order; a lost one is silence of its length; the two directions are
// aligned on the tap's clock, the later one padded at its start.

const fs = require('fs');
const path = require('path');

const ext = process.argv[2];
if (!ext || !/_ext\.rtp$/.test(ext)) { console.error('usage: rtptap2wav.js <..._ext.rtp> [out dir]'); process.exit(2); }
const int = ext.replace(/_ext\.rtp$/, '_int.rtp');
const out = process.argv[3] || ext.replace(/_ext\.rtp$/, '_slmodemd');

function read(file) {
  const b = fs.readFileSync(file);
  const pk = [];
  for (let o = 0; o + 12 <= b.length;) {
    const len = b.readUInt32LE(o), ms = b.readDoubleLE(o + 4);
    const m = b.subarray(o + 12, o + 12 + len); o += 12 + len;
    if (m.length < 12 || (m[0] >> 6) !== 2) continue;
    const cc = m[0] & 15, x = (m[0] >> 4) & 1, pt = m[1] & 0x7f;
    let off = 12 + cc * 4;
    if (x) off += 4 + m.readUInt16BE(off + 2) * 4;
    pk.push({ ms, pt, seq: m.readUInt16BE(2), ts: m.readUInt32BE(4), payload: m.subarray(off) });
  }
  // The audio payload type is the commonest; others (events, NSE) are dropped.
  const counts = {};
  for (const p of pk) counts[p.pt] = (counts[p.pt] || 0) + 1;
  const pt = +Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const a = pk.filter((p) => p.pt === pt);
  // Unwrap sequence numbers, then lay packets out by RTP timestamp.
  let base = a[0].seq, last = a[0].seq, wrap = 0;
  for (const p of a) { if (p.seq < last && last - p.seq > 30000) wrap += 65536; last = p.seq; p.u = p.seq + wrap - base; }
  a.sort((x, y) => x.u - y.u);
  const ts0 = a[0].ts, chunks = [];
  let at = 0, lost = 0, dup = 0;
  for (const p of a) {
    const want = ((p.ts - ts0) >>> 0);
    if (want < at) { dup++; continue; }
    if (want > at) { chunks.push(Buffer.alloc(want - at, pt === 8 ? 0xd5 : 0xff)); lost += want - at; }
    chunks.push(p.payload); at = want + p.payload.length;
  }
  return { pt, octets: Buffer.concat(chunks), firstMs: a[0].ms, packets: a.length, lost, dup,
           ptime: a.length > 1 ? a[1].payload.length / 8 : null, otherPt: pk.length - a.length };
}

function wav(file, octets, law) {
  const h = Buffer.alloc(46);
  h.write('RIFF', 0); h.writeUInt32LE(38 + octets.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(18, 16); h.writeUInt16LE(law === 8 ? 6 : 7, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.writeUInt16LE(0, 36);
  h.write('data', 38); h.writeUInt32LE(octets.length, 42);
  fs.writeFileSync(file, Buffer.concat([h, octets]));
}

const rx = read(ext), tx = read(int);
// Align: both files begin at the earlier stream's first packet.
const t0 = Math.min(rx.firstMs, tx.firstMs);
const pad = (s) => Buffer.alloc(Math.round((s.firstMs - t0) * 8), s.pt === 8 ? 0xd5 : 0xff);
fs.mkdirSync(out, { recursive: true });
wav(path.join(out, 'rx.wav'), Buffer.concat([pad(rx), rx.octets]), rx.pt);
wav(path.join(out, 'tx.wav'), Buffer.concat([pad(tx), tx.octets]), tx.pt);
const line = (n, s) => `${n}: PT ${s.pt}, ${s.packets} packets of ${s.ptime} ms, ${(s.octets.length / 8000).toFixed(1)} s, ${s.lost} samples lost, ${s.dup} duplicates, ${s.otherPt} other-PT, starts ${(s.firstMs - t0).toFixed(1)} ms in`;
const summary = [line('rx (from the ATA)', rx), line('tx (from slmodemd)', tx)].join('\n');
fs.writeFileSync(path.join(out, 'call.log'), summary + '\n');
console.log(`${summary}\nwritten to ${out}`);
