#!/usr/bin/env node
'use strict';
// tools/tests/bm-nov8.js — whole calls with V.8 OFF at our end, against BinModem.
//
//   node tools/tests/bm-nov8.js
//   ONLY=V22bis,V32 node tools/tests/bm-nov8.js
//
// DEVELOPMENT ONLY, and SKIPs cleanly — not counted as a pass — when the Rust
// Our side is a whole ModemDSP with enableV8 false (V.42 on or off), as the
// site's webSkipV8Protocols / webSkipV42Protocols make it. BinModem keeps its
// V.8: calling, it hears our plain ANS and goes on (8.1.1/V.8); answering, its
// ANSam runs out with no CM (8.2.2/V.8). V.32/V.32bis also run against bmpeer
// with no V.8 at all. Asserted: BinModem took the no-V.8 way, both ends at the
// top rate, V.42 LAPM where both run it and NONE where ours does not, text
// exact both ways.

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { available, call, wholeModem } = require(path.join(ROOT, 'tools', 'bridge', 'peer'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

const TO_BM = 'SYNTHLINK SAYS HI 0123456789\r\n';
const TO_SL = 'BINMODEM SAYS HI 0123456789\r\n';
const TOP = { V21: 300, V22: 1200, V22bis: 2400, V32: 9600, V32bis: 14400 };
const BM_STATUS = { V21: null, V22: /Bps1200/, V22bis: /Bps2400/, V32: /9600/, V32bis: /14400/ };

// [protocol, our V.42, BinModem's V.8 in front of its pump]
const CASES = [
  ['V21', false, true],
  ['V22', false, true], ['V22', true, true],
  ['V22bis', false, true], ['V22bis', true, true],
  ['V32', false, true], ['V32', false, false],
  ['V32bis', false, true], ['V32bis', true, true], ['V32bis', false, false],
];

async function one(proto, v42, bmV8, role) {
  const fsk = proto === 'V21';
  const peer = ['--proto', proto.toLowerCase(), '--role', role === 'originate' ? 'answer' : 'call', '--send', TO_SL];
  // bmpeer's V.21 and V.22 peers always put BinModem's V.8 first; V.32's needs it asked for.
  if (bmV8 && (proto === 'V32' || proto === 'V32bis')) peer.push('--v8');
  if (!fsk) peer.push('--v42', 'both');
  // V.22's BinModem connects before §6.3.1.2's 765 ms and sends at once (bm-v22).
  if (proto === 'V22' || fsk) peer.push('--send-delay', '1');
  if (proto === 'V22' && role === 'originate' && v42) peer.push('--v42-late');
  return call({
    synth: wholeModem(role, proto, { v8: false, v42 }), secs: fsk ? 20 : 24, send: TO_BM,
    ...(fsk ? { realtime: true, sendDelay: 1 } : {}),
    peer,
  });
}

async function main() {
  const av = available();
  if (!av.ok) { console.log(`SKIP bm-nov8: ${av.reason}`); process.exit(0); }
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;

  for (const [proto, v42, bmV8] of CASES.filter(([p]) => !only || only.includes(p))) {
    for (const [label, role] of [['SynthLink calls, BinModem answers', 'originate'],
                                 ['BinModem calls, SynthLink answers', 'answer']]) {
      console.log(`\n[${proto}, our V.8 off, V.42 ${v42 ? 'on' : 'off'}, BinModem ${bmV8 ? 'with' : 'without'} V.8] ${label}`);
      const res = await one(proto, v42, bmV8, role);
      const notes = res.bm.filter(e => e.ev === 'note').map(e => e.text);
      if (bmV8) {
        ok(notes.includes('V.8: no negotiation') && !notes.some(n => /V\.8 agreed/.test(n)),
           `BinModem's V.8 found no V.8 here and went on without it — ${notes.filter(n => n.startsWith('V.8')).join(', ') || 'no V.8 note'}`);
      }
      const st = res.bmConnected ? String(res.bmConnected.status) : '';
      ok(!!res.bmConnected && (!BM_STATUS[proto] || BM_STATUS[proto].test(st)), `BinModem connected — ${st || 'no'}`);
      ok(res.slReady && res.slReady.info.bps === TOP[proto], `SynthLink connected at ${TOP[proto]} — ${res.slReady ? res.slReady.info.bps : 'no'}`);
      if (!fsk(proto)) {
        const want = v42 ? 'LAPM' : 'NONE';
        ok(res.slReady && res.slReady.info.errorControl === want &&
           (v42 ? notes.some(n => /^V\.42: LAPM/.test(n)) : !notes.some(n => /^V\.42: LAPM/.test(n))),
           `error control ${want} at both ends — ours ${res.slReady ? res.slReady.info.errorControl : '-'}, BinModem's ${notes.filter(n => n.startsWith('V.42')).join(', ') || 'none'}`);
      }
      ok(res.bmRx.toString('latin1') === TO_BM, `BinModem received our text exactly — ${JSON.stringify(res.bmRx.toString('latin1').slice(0, 50))}`);
      // Our V.42 off and BinModem calling with its own: its ODP (DC1, either
      // parity) reaches our terminal as characters, as it does on any modem with
      // error control off, until its T400 runs out. Nothing else may precede the text.
      const rx = res.slRx.toString('latin1');
      const odpOk = !v42 && !fsk(proto) && role === 'answer';
      const lead = rx.endsWith(TO_SL) ? rx.slice(0, rx.length - TO_SL.length) : null;
      // Its last ODP character may be cut when T400 ends: the bits after the cut
      // are mark, so it reads as the character's first bits with ones above.
      const cut = new Set();
      for (const c of [0x11, 0x91]) for (let k = 0; k < 8; k++) cut.add((c | (0xff << k)) & 0xff);
      const odpOnly = lead !== null && lead.length > 0 && /^[\x11\x91]*$/.test(lead.slice(0, -1)) &&
        (/[\x11\x91]/.test(lead.slice(-1)) || cut.has(lead.charCodeAt(lead.length - 1)));
      ok(rx === TO_SL || (odpOk && odpOnly),
         `we received BinModem's text exactly${odpOk ? ', after its ODP' : ''} — ${JSON.stringify(rx.slice(0, 50))}`);
    }
  }

  // A V.22 caller (no S1) against our V.22bis answerer: §6.3.1.1.2 answers its 270 ms
  // of scrambled ones with ours at once. A real CX93010 hung up on the 1.3 s our
  // answerer held them while its receiver trained; the control holds them so again.
  if (!only || only.includes('V22')) {
    const { QAMDemodulator } = require(path.join(ROOT, 'vendor', 'src', 'dsp', 'protocols', 'V22Demodulator'));
    const emit = QAMDemodulator.prototype.emit;
    const gap = {};
    for (const held of [false, true]) {
      if (held) QAMDemodulator.prototype.emit = function (ev, ...a) { return ev === 'v22-caller' ? false : emit.call(this, ev, ...a); };
      const synth = wholeModem('answer', 'V22bis', { v8: false, v42: true });
      let n = 0; const at = {};
      const gen = synth.generateAudio;
      synth.generateAudio = (k) => { const d = synth.describe(); if (d && d.signal && !(d.signal in at)) at[d.signal] = n; n += k; return gen(k); };
      const res = await call({ synth, secs: 24, send: TO_BM, peer: ['--proto', 'v22', '--role', 'call', '--send', TO_SL, '--v42', 'both', '--send-delay', '1'] });
      QAMDemodulator.prototype.emit = emit;
      gap[held] = at['v22-sb1'] != null && at['v22-usb1'] != null ? (at['v22-sb1'] - at['v22-usb1']) / 8 : null;
      console.log(`\n[V22 caller, our V.22bis answerer${held ? ', reply held (control)' : ''}] USB1 to our SB1 ${gap[held]} ms`);
      if (!held) {
        ok(res.slReady && res.slReady.info.bps === 1200 && res.bmRx.toString('latin1') === TO_BM, `connected at 1200, text exact — ${res.slReady ? res.slReady.info.bps : 'no'}`);
        // 155 + 456 ms of the caller's §6.3.1.2.1 b), its 270 ms, our acquisition.
        ok(gap[held] !== null && gap[held] < 1200, `our scrambled ones answered the caller's within the clause (${gap[held]} ms)`);
      } else ok(gap[held] === null || gap[held] > 1600, `control: held for our receiver's training, the reply is late (${gap[held]} ms)`);
    }
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
function fsk(p) { return p === 'V21'; }

main().catch(e => { console.error(e); process.exit(1); });
