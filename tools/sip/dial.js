#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/sip/dial.js — place ONE call to a SIP board with the product's own SIP
// code (lib/sip/: digest, RTP, our calling modem), and type to it from this
// terminal. For trying a provider (Netstalgia, sip2sip) from a machine that can
// reach it, before the server is pointed at it.
//
//   node tools/sip/dial.js "sip:18002273425@sip.netstalgia.online;user=NAME"
//
// A dial string with ;user= and no ;pass= asks for the password with the echo
// off (or reads SIP_PASS from the environment), so it is never in an argument,
// a shell history or a file. After CONNECT, keys go to the board and its bytes
// come here; Ctrl-] hangs up.
//
// Options:
//   --bind A:P         SIP socket (default 0.0.0.0:5062, clear of an ATA's 5060)
//   --public-host A    the address to advertise (default: this host's interface)
//   --rtp-ports lo-hi  default 10200-10299
//   --trace            print every SIP message (Authorization lines elided)
//   --timeout s        give up on the whole call after this long (default 300)
//   --proto P[,P..]    what our modem offers, best first (default: everything);
//                      e.g. V34 to tell a V.90 problem from a path problem, or V90
//                      to FORCE V.90: the call hangs up if the far end's V.8 JM
//                      does not offer it, rather than landing on V.34
//   --menu P[@max]     as the page offers P (AT+MS=P,1,<min>,<max>): P and those below
//                      it with V.8 (V34@9600 caps V.34); --min bps drops those below;
//   --v8 off           AT+MS=P,0: P alone, no V.8 (not V34/V90); --ec off: no V.42
//   --v32-trn N        DEVELOPMENT: our V.32/V.32bis start-up TRN, N symbols (1280..8192;
//                      default 8192), to A/B a real answerer
//   --v32-mirror S     DEVELOPMENT: step our transmit with (+1) or against (-1) each
//                      far-end timing step our V.32bis resync takes (slipmirror.js)
//   --jitter ms        playout buffer depth (default 60; 0 plays packets as they arrive)
//   --no-capture       by default the call is kept as tools/sip/captures/<time>_<proto>/
//                      rx.wav, tx.wav and call.log, as answer.js keeps them, for
//                      replay.js --role originate; --capture-dir D puts it under D
// Script mode (for test-outbound.ps1; stdin is not read): --say TEXT sends TEXT and
// a CR 2 s after CONNECT; --expect A|B needs each in what the far end sends;
// --min-bytes N needs N bytes from it; --hold s gives up that long after CONNECT
// (default 30). --bulk s sends numbered lines for s seconds at 95% of the line rate,
// starting --bulk-after s (default 2) after CONNECT,
// and checks the echo line by line (lib/Bulk.js), into call.log second by second;
// it passes at 99% back intact. --send-at 5:n,55:ESC sends those keys that many
// seconds after CONNECT (ESC, CR, LF, SP name control keys) and holds the call to
// --hold before judging. One "RESULT pass|fail <protocol> <bps> <ec> <bytes>"
// line, then hang up.

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const sipdial = require('../../public/sipdial');
const { SipStack } = require('../../lib/sip/SipStack');
const { SipBoard } = require('../../lib/sip/outbound');
const { localAddressFor } = require('../../lib/sip/host');
const { callOffer } = require('../../lib/sip/ModemLeg');
const { Bulk, LINE } = require('./lib/Bulk');

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const dialArg = argv.find((a) => /^sips?:/i.test(a));
const trnArg = +opt('--v32-trn', 0);
if (trnArg) require('../../vendor/src/dsp/protocols/V32bis').V32bis.trnSymbols = trnArg;
const mirrorArg = Math.sign(+opt('--v32-mirror', 0));
if (mirrorArg) require('./slipmirror').install(mirrorArg);
if (!dialArg || argv.includes('--help')) {
  console.error('usage: node tools/sip/dial.js "sip:<number>@<server>[;user=<u>][;domain=..][;proxy=..][;tcp]" [--trace] [--bind A:P] [--public-host A]');
  process.exit(2);
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    const realWrite = rl._writeToOutput ? rl._writeToOutput.bind(rl) : null;
    rl._writeToOutput = (s) => { if (!muted && realWrite) realWrite(s); };
    rl.question(prompt, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
    muted = true;
  });
}

const t0 = Date.now();
const STALL_MS = 100;     // a host stall or an arrival gap this long is logged with its time
let logFd = null;
const toLog = (s) => { if (logFd !== null) fs.writeSync(logFd, s.replace(/\r/g, '') + '\n'); };
const say = (s) => {
  const line = `${((Date.now() - t0) / 1000).toFixed(2)}s ${s}`;
  process.stderr.write(`\r\n[dial] ${line}\r\n`); toLog(line);
};

// G.711 octets as carried, playable and exact (WAVE format 7 µ-law / 6 A-law).
class G711Wav {
  constructor(file, law) { this.fd = fs.openSync(file, 'w'); this.n = 0; this.law = law; fs.writeSync(this.fd, this._h(0)); }
  _h(n) {
    const h = Buffer.alloc(46);
    h.write('RIFF', 0); h.writeUInt32LE(38 + n, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(18, 16);
    h.writeUInt16LE(this.law === 'a' ? 6 : 7, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28);
    h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.writeUInt16LE(0, 36); h.write('data', 38); h.writeUInt32LE(n, 42);
    return h;
  }
  write(b) { if (this.fd !== null) { fs.writeSync(this.fd, b); this.n += b.length; } }
  close() { if (this.fd === null) return; fs.writeSync(this.fd, this._h(this.n), 0, 46, 0); fs.closeSync(this.fd); this.fd = null; }
}

(async () => {
  const d = sipdial.parse(dialArg);
  if (!d) { console.error('That is not a dial string this code can parse.'); process.exit(2); }
  if (d.pass) say('note: a password on the command line is in your shell history; prefer leaving ;pass= out.');
  if (d.user && !d.pass) d.pass = process.env.SIP_PASS || (process.stdin.isTTY ? await askHidden(`Password for ${d.user}: `) : '');

  const [bh, bp] = opt('--bind', '0.0.0.0:5062').split(':');
  const [lo, hi] = opt('--rtp-ports', '10200-10299').split('-').map(Number);
  const pub = opt('--public-host', '');
  const publicHost = pub ? () => pub : localAddressFor;
  const [menuP, menuRate] = opt('--menu', '').split('@');
  const offer = menuP ? callOffer(menuP, { v8: opt('--v8', 'on') !== 'off', v42: opt('--ec', 'on') !== 'off', minBps: +opt('--min', 0), maxBps: +menuRate || null }) : null;
  if (menuP && !offer) { console.error(`--menu: no such modulation ${menuP}`); process.exit(2); }
  const protos = offer ? offer.protocols : opt('--proto', '') ? opt('--proto', '').split(',') : null;
  const capture = !argv.includes('--no-capture');
  let dir = null;
  if (capture) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    dir = path.join(path.resolve(opt('--capture-dir', path.join(__dirname, 'captures'))), `${stamp}_${protos && protos.length === 1 ? protos[0] : 'auto'}`);
    fs.mkdirSync(dir, { recursive: true });
    logFd = fs.openSync(path.join(dir, 'call.log'), 'w');
    toLog(`role originate; offered ${protos ? protos.join('/') : 'everything'}${opt('--v8', 'on') === 'off' ? '; V.8 off' : ''}${opt('--ec', 'on') === 'off' ? '; V.42 off' : ''}${trnArg ? `; V.32 TRN ${trnArg}` : ''}${mirrorArg ? `; V.32 mirror ${mirrorArg}` : ''}`);
  }
  const showTrace = argv.includes('--trace');
  const trace = (dir_, text, peer) => {
    const t = `--- ${((Date.now() - t0) / 1000).toFixed(2)}s ${dir_} ${peer.addr}:${peer.port}/${peer.transport}\n` +
      text.replace(/^((?:Proxy-)?Authorization:).*$/gim, '$1 <elided>');
    toLog(t);
    if (showTrace) process.stderr.write(`\n${t}\n`);
  };
  const stack = new SipStack({ host: bh, port: +bp, publicHost, trace, userAgent: 'SynthLink-dial' });
  await stack.start();
  say(`SIP on ${bh}:${stack.port}; calling ${sipdial.format(d, { redact: true })}`);

  const svc = {
    stack, rtpPorts: [lo, hi], bindHost: bh, ringMs: 60000, publicHost, jitterMs: +opt('--jitter', 60),
    allowed: () => true,                     // the operator's own tool, aimed by hand
    withDeadline: (p) => p, authFailed: () => {}, log: () => {}, _outboundDone: () => {},
  };
  const board = new SipBoard(svc, d, { onStatus: (t) => say(t), ...(offer || {}), protocols: protos });
  let up = false, rx = null, tx = null, finished = false;
  board.on('leg', (leg) => {
    const rtp = leg.rtp;
    if (dir) {
      rx = new G711Wav(path.join(dir, 'rx.wav'), rtp.law); tx = new G711Wav(path.join(dir, 'tx.wav'), rtp.law);
      leg.on('rx', (oct) => rx.write(oct));          // what the modem heard, as it heard it
      rtp.on('sent', (oct) => tx.write(oct));
    }
    rtp.on('latched', (r) => say(`RTP from ${r.addr}:${r.port}`));
    // The far end's V.8 answer, said out loud: which modulation it would take is
    // its choice, and a forced V.90 that it does not offer ends here.
    setImmediate(() => {
      const seq = leg.dsp && leg.dsp._handshake && leg.dsp._handshake._v8seq;
      if (!seq) return;
      // 'agreed' comes first for a protocol that starts in V.8's closing silence (V.34).
      let told = false;
      const agreed = (r) => {
        if (told || !r) return; told = true;
        say(`V.8 agreed: ${r.protocol || '?'}; the far end's JM offers ${Object.keys(r.modes || {}).filter((k) => r.modes[k] && k !== 'callFn').join(',')}`);
      };
      seq.on('agreed', agreed);
      seq.on('result', agreed);
      seq.on('failed', (why) => {
        say(`V.8 failed: ${why}${why === 'no-deal' ? ' — the far end offers none of what we offered' : ''}`);
        if (why === 'no-deal' && protos) finish(1);
      });
    });
    // What replay.js needs to run the call again: how much we sent on this host's
    // clock before the far end's first packet, and the size of its packets.
    let txOct = 0, firstRx = false;
    rtp.on('sent', (oct) => { txOct += oct.length; });
    leg.on('rx', (oct) => {
      if (firstRx) return; firstRx = true;
      toLog(`first rx after ${txOct} tx samples; rx packets of ${oct.length} samples; network clock, tx first`);
    });
    // A long gap in arrivals with this loop on time is the network's or the OS's; with
    // a host stall at the same moment it is this process's.
    let last = null, gapMax = 0;
    rtp.on('audio', () => {
      const n = Date.now();
      if (last) { gapMax = Math.max(gapMax, n - last); if (n - last >= STALL_MS) toLog(`${((n - t0) / 1000).toFixed(2)}s rtp gap ${n - last} ms`); }
      last = n;
    });
    let tick = process.hrtime.bigint(), stalls = 0, stallMax = 0;
    const probe = setInterval(() => {
      const now = process.hrtime.bigint(), late = Number(now - tick) / 1e6 - 10;
      tick = now;
      if (late < STALL_MS) return;
      stalls++; stallMax = Math.max(stallMax, late);
      toLog(`${((Date.now() - t0) / 1000).toFixed(2)}s host stall ${late.toFixed(0)} ms`);
    }, 10);
    probe.unref();
    board.stats = () => { const s = rtp.stats;
      return `rtp ${s.rxPackets} in (${(s.rxSamples / 8000).toFixed(1)} s), ${s.txPackets} out, ${s.lost} lost, ${s.late} late, ` +
             `${s.otherPt} other-PT, ${s.ssrcChanges} SSRC changes; largest gap between arrivals ${gapMax} ms; ` +
             `host stalls of ${STALL_MS} ms or more: ${stalls}${stalls ? `, longest ${stallMax.toFixed(0)} ms` : ''}` +
             (leg.jitterText() ? `; ${leg.jitterText()}` : ''); };
  });
  const finish = async (code) => {
    if (finished) return; finished = true;
    if (process.stdin.isTTY) try { process.stdin.setRawMode(false); } catch (_) {}
    if (board.stats) say(board.stats());
    const exit = () => {
      if (rx) { rx.close(); tx.close(); }
      if (dir) say(`capture: ${dir}`);
      setTimeout(async () => { await stack.stop(); if (logFd !== null) fs.closeSync(logFd); process.exit(code); }, 1500);
    };
    // A connected board releases V.42 first (its 'close' comes after); anything else closes now.
    let gone = false;
    const once = () => { if (!gone) { gone = true; exit(); } };
    board.once('close', once);
    board.destroy();
    if (board.destroyed) setImmediate(once);     // closed already, its 'close' maybe gone
  };
  board.on('error', (e) => { say(`failed: ${e.code} ${e.message}`); if (scripted) result(false); else finish(1); });
  // A far end that hangs up after the last timed key (a board's log-off) is judged, not failed.
  board.on('close', () => { say('call ended'); if (scripted && !finished) result(keysSent > 0 && keysSent === sends.length && met()); else finish(up ? 0 : 1); });
  const sayText = opt('--say', null), expects = (opt('--expect', '') || '').split('|').filter(Boolean);
  const bulkSecs = +opt('--bulk', 0);
  const KEYS = { ESC: '\x1b', CR: '\r', LF: '\n', SP: ' ' };
  const sends = (opt('--send-at', '') || '').split(',').filter(Boolean).map((e) => {
    const m = /^([\d.]+):(.*)$/.exec(e);
    if (!m) { console.error(`--send-at: "${e}" is not secs:keys`); process.exit(2); }
    return { at: +m[1], text: m[2] in KEYS ? KEYS[m[2]] : m[2] };
  });
  const minBytes = +opt('--min-bytes', 0), scripted = sayText !== null || expects.length > 0 || minBytes > 0 || bulkSecs > 0 || sends.length > 0;
  let heard = '', bulk = null, keysSent = 0;
  let told = false;
  const result = (pass) => {
    if (told) return; told = true;
    const i = board.info || {};
    say(`RESULT ${pass ? 'pass' : 'fail'} ${i.protocol || '-'} ${Math.floor(i.bps || 0)} ${i.errorControl || '-'} ${bulk ? bulk.bytesIn : heard.length}`);
    finish(pass ? 0 : 1);
  };
  const met = () => heard.length >= minBytes && expects.every((e) => heard.includes(e));
  // With timed keys the call is held to --hold, so the capture covers them all.
  const check = () => { if (scripted && !bulkSecs && !sends.length && up && !finished && met()) setTimeout(() => result(true), 1000); };
  board.on('connect', () => {
    up = true;
    const i = board.info;
    say(`CONNECT ${i.protocol} ${Math.floor(i.bps)}${i.errorControl && i.errorControl !== 'NONE' ? ' ' + i.errorControl : ''}${scripted ? '' : ' — Ctrl-] hangs up'}`);
    if (bulkSecs) { runBulk(i); return; }
    if (scripted) {
      if (sayText !== null) setTimeout(() => board.write(Buffer.from(sayText + '\r', 'latin1')), 2000);
      for (const k of sends) setTimeout(() => { if (finished) return; say(`sending ${JSON.stringify(k.text)}`); board.write(Buffer.from(k.text, 'latin1')); keysSent++; }, k.at * 1000);
      setTimeout(() => { if (!finished) result(sends.length > 0 && met()); }, (+opt('--hold', 30)) * 1000);
      return;
    }
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', (b) => { if (b.includes(0x1d)) { say('hanging up'); finish(0); } else board.write(b); });
  });
  // Paced by the clock as well as txPending, so the far end's echo never queues.
  const runBulk = (i) => setTimeout(() => {
    if (finished) return;
    bulk = new Bulk(Date.now());
    const perSec = 0.95 * (i.bps || 2400) / 10;
    say(`bulk: ${bulkSecs} s of ${LINE}-byte lines at ${Math.round(perSec)} bytes/s`);
    let out = 0;
    const tick = setInterval(() => {
      const t = (Date.now() - bulk.t0) / 1000;
      if (finished) { clearInterval(tick); return; }
      if (t < bulkSecs) {
        while (out + LINE <= perSec * t && board.txPending < 512) { board.write(Buffer.from(bulk.next(), 'latin1')); out += LINE; }
        return;
      }
      if (Date.now() - bulk.lastAt < 5000 && t < bulkSecs + 30) return;
      clearInterval(tick);
      for (const r of bulk.rows()) toLog(r);
      say(bulk.summary());
      result(bulk.sent > 0 && bulk.good.size >= 0.99 * bulk.sent);
    }, 50);
  }, (+opt('--bulk-after', 2)) * 1000);
  board.on('data', (b) => { process.stdout.write(b); if (bulk) bulk.feed(b, Date.now()); else if (scripted) { heard += b.toString('latin1'); check(); } });
  process.on('SIGINT', () => finish(130));
  setTimeout(() => { say('timeout'); finish(1); }, (+opt('--timeout', 300)) * 1000).unref();
  board.start();
})().catch((e) => { console.error(e.stack); process.exit(1); });
