#!/usr/bin/env node
'use strict';
// tools/tests/sip-loop-check.js — the real-modem test tool (tools/sip) proven
// without hardware: this script plays the ATA and its modem, and the tool answers.
//
//   node tools/tests/sip-loop-check.js [V22bis V34 V90 V23:nov8 V34:wan V32bis:menu ...]
//   (default V34 V32bis:nov8 V22bis:wan V32bis:menu V32bis:poor; V22bis:wan asserts all a plain
//   V22bis call does). :menu calls an answer.js
//   that offers everything, as the page's speed menu offers on a SIP dial.
//
// DEVELOPMENT ONLY. Two parts:
//  1. G.711 (tools/sip/lib/G711.js) is exact: every octet decodes and re-encodes to
//     itself, and any level goes to its nearest codeword, as a V.90 digital modem's
//     codewords must cross the wire.
//  2. Whole calls over real SIP and RTP on localhost, per protocol. answer.js runs as
//     its own process, as it would beside an ATA. This side is a minimal UAC that
//     behaves like a Linksys SPA: it offers PCMU, PCMA and telephone-event, sends a
//     packet of another payload type now and then (an NSE stand-in) and re-INVITEs
//     mid-call (its fax-tone detector does, on the answer tone). Its modem is
//     SynthLink's originate ModemDSP on this host's clock, so the answer side's
//     network clock is slaved to a stream it does not own. Each call: the banner
//     arrives, typed text echoes, /flood 1 arrives whole and in order, /bye ends the
//     call with the answerer's BYE, and the capture directory holds rx/tx WAVs and a
//     call log naming the CONNECT.

const path = require('path');
const fs = require('fs');
const os = require('os');
const dgram = require('dgram');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } }

// ─── 1. G.711 ───────────────────────────────────────────────────────────────

const { codec } = require(path.join(ROOT, 'tools', 'sip', 'lib', 'G711'));
const v90net = require(path.join(ROOT, 'tools', 'bridge', 'v90net'));
console.log('G.711 exact to the codeword');
for (const [name, law] of [['PCMU', 'mu'], ['PCMA', 'a']]) {
  const c = codec(name);
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const back = c.encode(c.decode(all));
  let bad = 0;
  for (let o = 0; o < 256; o++) if (back[o] !== o && !(law === 'mu' && o === 0x7f && back[o] === 0xff)) bad++;
  ok(bad === 0, `${name}: all 256 octets decode and re-encode to themselves (µ-law's −0 to +0 only)`);
  let off = 0;
  for (let i = 0; i < 4000; i++) {
    const v = Math.round((Math.random() * 2 - 1) * 32768);
    const want = v90net.nearest(law, v), got = v90net.fromOctet(law, c.encode(new Float32Array([v / 32768]))[0]);
    const dWant = Math.abs(v90net.linear(law, want.u) - Math.abs(v)), dGot = Math.abs(v90net.linear(law, got.u) - Math.abs(v));
    if (dGot !== dWant || (v !== 0 && dGot === dWant && want.negative !== got.negative && want.u !== 0)) off++;
  }
  ok(off === 0, `${name}: 4000 random levels each go to a nearest codeword`);
}

// ─── 2. Calls ───────────────────────────────────────────────────────────────

const CRLF = '\r\n';
const rnd = () => Math.random().toString(36).slice(2, 10);

function sdp(port) {
  return ['v=0', `o=- 1 1 IN IP4 127.0.0.1`, 's=-', 'c=IN IP4 127.0.0.1', 't=0 0',
    `m=audio ${port} RTP/AVP 0 8 101`, 'a=rtpmap:0 PCMU/8000', 'a=rtpmap:8 PCMA/8000',
    'a=rtpmap:101 telephone-event/8000', 'a=fmtp:101 0-15', 'a=ptime:20', 'a=sendrecv', ''].join(CRLF);
}

function parse(buf) {
  const s = buf.toString('utf8'); const [head, ...rest] = s.split(CRLF + CRLF);
  const lines = head.split(CRLF); const first = lines.shift();
  const h = {}; for (const l of lines) { const i = l.indexOf(':'); if (i > 0) { const k = l.slice(0, i).trim().toLowerCase(); (h[k] = h[k] || []).push(l.slice(i + 1).trim()); } }
  const m = first.match(/^SIP\/2\.0 (\d+)/);
  return { status: m ? +m[1] : null, method: m ? null : first.split(' ')[0], h, body: rest.join(CRLF + CRLF), first };
}

async function oneCall(proto, sipPort, rtpBase, extra = {}) {
  const tag = extra.tag ? `${proto} ${extra.tag}` : proto;
  console.log(`call: ${proto}`);
  const capDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siptest-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'sip', 'answer.js'), '--proto', proto, '--host', '127.0.0.1',
    '--port', String(sipPort), '--rtp-port', String(rtpBase), '--once', '--capture-dir', capDir, '--dsp-log', 'warn', ...(extra.args || [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let childOut = '';
  child.stdout.on('data', (d) => { childOut += d; }); child.stderr.on('data', (d) => { childOut += d; });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  for (let i = 0; i < 100 && !/answering with/.test(childOut); i++) await new Promise((r) => setTimeout(r, 50));
  ok(/answering with/.test(childOut), `${tag}: answer.js is listening`);

  // This side's modem, a whole originate ModemDSP, on this host's clock.
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}vendor${path.sep}`)) delete require.cache[k];
  const config = require(path.join(ROOT, 'vendor', 'synthlink-config'));
  // 'auto' here is a V.8 modem offering everything, as the real one will.
  const menu = proto === 'auto' ? ['V90', 'V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21'] : [proto];
  // extra.menu: this side offers as a SIP dial from the page's speed menu does.
  const offer = extra.menu ? require(path.join(ROOT, 'lib', 'sip', 'ModemLeg')).callOffer(extra.menu) : null;
  config.modem.native.protocolPreference = offer ? offer.protocols.slice() : menu.slice();
  config.modem.native.v8ModulationModes = offer ? offer.protocols.slice() : menu.slice();
  config.modem.native.v34Rate = 33600;
  // No V.8 at either end: a modem forced to the protocol with automode 0 calling an
  // answer.js run with --v8 off.
  if (extra.noV8) config.modem.native.enableV8 = false;
  config.logging.level = 'error';
  const { ModemDSP } = require(path.join(ROOT, 'vendor', 'src', 'dsp', 'ModemDSP'));
  const { Rtp } = require(path.join(ROOT, 'tools', 'sip', 'lib', 'Rtp'));

  const sip = dgram.createSocket('udp4'); await new Promise((r) => sip.bind(0, '127.0.0.1', r));
  const myPort = sip.address().port;
  const rtp = new Rtp({ codec: 'PCMU', pt: 0 }); await rtp.open(0, '127.0.0.1');
  const callId = `${rnd()}@127.0.0.1`, fromTag = rnd();
  let toTag = null, cseq = 1;
  const sendSip = (txt) => sip.send(Buffer.from(txt), sipPort, '127.0.0.1');
  const req = (method, seq, body = '', extra = []) => [
    `${method} sip:modem@127.0.0.1:${sipPort} SIP/2.0`,
    `Via: SIP/2.0/UDP 127.0.0.1:${myPort};branch=z9hG4bK${rnd()};rport`,
    `From: <sip:test@127.0.0.1>;tag=${fromTag}`,
    `To: <sip:modem@127.0.0.1>${toTag ? ';tag=' + toTag : ''}`,
    `Call-ID: ${callId}`, `CSeq: ${seq} ${method}`, `Contact: <sip:test@127.0.0.1:${myPort}>`,
    'Max-Forwards: 70', 'User-Agent: sip-loop-check', ...extra,
    ...(body ? ['Content-Type: application/sdp'] : []), `Content-Length: ${Buffer.byteLength(body)}`, '', body].join(CRLF);

  const got = { banner: false, stats: false, echo: false, flood: null, bye: false, reinviteTags: null, statuses: [] };
  let text = '';
  let dsp = null, nse = null;
  const done = new Promise((resolve) => { got.finish = resolve; });

  sip.on('message', (m) => {
    const msg = parse(m);
    if (msg.status) {
      got.statuses.push(msg.status);
      const seq = +(msg.h.cseq[0].split(' ')[0]);
      if (msg.status === 200 && seq === 1 && !dsp) {
        toTag = (msg.h.to[0].match(/tag=([^;]+)/) || [])[1];
        const port = +(msg.body.match(/m=audio (\d+)/) || [])[1];
        rtp.setRemote('127.0.0.1', port);
        sendSip(req('ACK', 1));
        dsp = new ModemDSP('originate');
        dsp.on('audioOut', (f) => rtp.send(f));
        dsp.on('data', (b) => { text += b.toString('latin1'); check(); });
        dsp.on('carrierLost', (e) => { if (!got.bye && !got.lost) got.lost = e.why; });
        dsp.start();
        // An NSE stand-in every second; the answerer must drop it.
        nse = setInterval(() => { const p = Buffer.alloc(16); p[0] = 0x80; p[1] = 100; rtp._sock.send(p, port, '127.0.0.1'); }, 1000);
        // Re-INVITE during the answer tone, as the SPA's fax detector does.
        setTimeout(() => sendSip(req('INVITE', ++cseq, sdp(rtp.port))), 2500);
      } else if (msg.status === 200 && seq === 2) {
        got.reinviteTags = (msg.h.to[0].match(/tag=/g) || []).length;
        sendSip(req('ACK', 2));
      }
    } else if (msg.method === 'BYE') {
      got.bye = true;
      const resp = ['SIP/2.0 200 OK', ...['via', 'from', 'to', 'call-id', 'cseq'].map((k) => `${k[0].toUpperCase()}${k.slice(1)}: ${msg.h[k][0]}`), 'Content-Length: 0', '', ''].join(CRLF);
      sendSip(resp);
      got.finish();
    }
  });
  rtp.on('audio', (f) => { if (dsp) dsp.receiveAudio(f); });

  let stage = 0;
  function check() {
    // runtests.ps1 waits for /stats' host line before typing, with or without --jitter.
    if (stage === 0 && text.includes('/bye         hang up')) { got.banner = true; stage = 0.5; text = ''; dsp.write(Buffer.from('/stats\r')); }
    if (stage === 0.5 && /host: [^\r\n]*\r\n/.test(text)) { got.stats = true; stage = 1; text = ''; dsp.write(Buffer.from('hello over sip\r')); }
    if (stage === 1 && text.includes('hello over sip')) { got.echo = true; stage = 2; setTimeout(() => dsp.write(Buffer.from('/flood 1\r')), 300); }
    const m = text.match(/-- end of flood: (\d+) lines --/);
    if (stage === 2 && m) {
      const lines = text.split(CRLF).filter((l) => /^\d{6} /.test(l));
      const inOrder = lines.every((l, i) => l === `${String(i + 1).padStart(6, '0')} The quick brown fox jumps over the lazy dog 0123456789`);
      got.flood = { want: +m[1], have: lines.length, inOrder };
      stage = 3; dsp.write(Buffer.from('/bye\r'));
    }
  }

  // Twice, as a real ATA's network delivered it: the copy is a retransmission
  // (same CSeq), to be answered again and not taken for a re-INVITE.
  const invite = req('INVITE', 1, sdp(rtp.port));
  sendSip(invite); sendSip(invite);
  const timeout = new Promise((r) => setTimeout(() => r('timeout'), proto === 'V90' || proto === 'V34' ? 90000 : 60000));
  const how = await Promise.race([done, timeout]);
  clearInterval(nse); if (dsp) dsp.stop(); rtp.close(); sip.close();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => { child.kill(); r('killed'); }, 3000))]);

  ok(got.statuses.includes(180) && got.statuses.includes(200), `${tag}: 180 Ringing then 200 OK`);
  ok(got.reinviteTags === 1, `${tag}: re-INVITE answered 200 with one To tag (${got.reinviteTags})`);
  ok(got.banner, `${tag}: banner arrived after CONNECT`);
  ok(got.stats, `${tag}: /stats ended with its host line`);
  ok(got.echo, `${tag}: typed text echoed`);
  ok(got.flood && got.flood.have === got.flood.want && got.flood.inOrder, `${tag}: /flood 1 arrived whole and in order (${got.flood ? `${got.flood.have}/${got.flood.want}` : 'none'})`);
  ok(how !== 'timeout' && got.bye, `${tag}: /bye ended the call with the answerer's BYE`);
  ok(code === 0, `${tag}: answer.js exited on its own after the call (--once)`);
  const dirs = fs.readdirSync(capDir);
  const d = dirs.length === 1 ? path.join(capDir, dirs[0]) : null;
  const size = (f) => { try { return fs.statSync(path.join(d, f)).size; } catch (_) { return 0; } };
  ok(d && size('rx.wav') > 8000 * 5 && size('tx.wav') > 8000 * 5, `${tag}: capture has rx.wav and tx.wav (${d ? size('rx.wav') + '/' + size('tx.wav') : 'no dir'} bytes)`);
  const callLog = d ? fs.readFileSync(path.join(d, 'call.log'), 'utf8') : '';
  const conn = (callLog.match(/CONNECT [^\n]*/) || [''])[0]; if (conn) console.log(`       ${conn}`);
  if (/LAPM/.test(conn)) ok(got.lost === 'far end released', `${tag}: /bye released V.42 (DISC) before the BYE (${got.lost || 'nothing heard'})`);
  ok(/CONNECT /.test(callLog) && /re-INVITE/.test(callLog), `${tag}: call.log names the CONNECT and the re-INVITE`);
  // By default what we send goes out from the modem's thread with no lead, 20 ms
  // packets: through a real SPA2102 the lead's delay cost 3429 baud its connect.
  // With --tx-lead (lib/RtpThread.js) it goes out from its own thread that far
  // ahead, and on a quiet loopback that queue never runs dry.
  const dry = (callLog.match(/tx queue: (\d+) times dry[^\n]*/) || [])[0];
  const times = dry ? +/tx queue: (\d+)/.exec(dry)[1] : -1;
  if (extra.expectDry) {
    // A stall past the lead is not hidden: the queue runs dry and call.log says so.
    ok(/host stall/.test(callLog) && times > 0, `${tag}: a stall longer than the lead ran the queue dry, and it is reported — ${dry || 'no tx queue line'}`);
  } else if (extra.lead) {
    ok(new RegExp(`tx lead ${extra.lead} ms`).test(callLog) && times === 0 && /host stall/.test(callLog),
       `${tag}: sent from its own thread a ${extra.lead} ms lead ahead, never run dry through the stall — ${dry || 'no tx queue line'}`);
  } else {
    ok(!/tx lead/.test(callLog) && /tx packets 20 ms/.test(callLog) && times === -1,
       `${tag}: sent from the modem's thread, no lead, 20 ms packets — ${(callLog.match(/modem started \([^)]*\)/) || ['no start line'])[0]}`);
  }
  // A packet back for every one that arrives, on the gateway's clock.
  const rtpLine = (callLog.match(/rtp: (\d+) in, (\d+) out/) || []);
  const pin = +rtpLine[1], pout = +rtpLine[2];
  ok(pin > 100 && Math.abs(pin - pout) <= 10, `${tag}: one packet back for each that arrived (${pin} in, ${pout} out)`);
  if (extra.noV8) ok(/\] V\.8 off/.test(callLog), `${tag}: call.log records V.8 off, for replay.js`);
  if (extra.poor) ok(/rx gain -20 dB, noise -50 dBm0/.test(callLog), `${tag}: call.log records the line, for replay.js`);
  if (extra.menu) ok(new RegExp(`CONNECT ${extra.menu} `).test(callLog), `${tag}: an answerer with everything settled on the menu's ${extra.menu}`);
  ok((callLog.match(/\] re-INVITE:/g) || []).length === 1, `${tag}: the duplicated INVITE was a retransmission, the one re-INVITE was the re-INVITE`);
  ok(/other-PT/.test(callLog) && !/ 0 other-PT/.test(callLog), `${tag}: the other payload type was counted and dropped`);
  if (fail) console.log(childOut.split('\n').slice(-30).join('\n'));
  fs.rmSync(capDir, { recursive: true, force: true });
}

(async () => {
  // An argument may end in ':nov8' (V32bis:nov8): no V.8 at either end; in ':wan'
  // (V34:wan): answer.js behind the product's jitter buffer and a simulated internet;
  // or in ':poor': answer.js's --rx-gain and --noise.
  const protos = process.argv.slice(2).length ? process.argv.slice(2) : ['V34', 'V32bis:nov8', 'V22bis:wan', 'V32bis:menu', 'V32bis:poor'];
  let port = 25060, rtpBase = 31000;
  for (const a of protos) {
    const [p, how] = a.split(':');
    if (how === 'menu') { await oneCall('auto', port, rtpBase, { tag: `menu ${p}`, menu: p }); port += 2; rtpBase += 200; continue; }
    const extra = how === 'nov8' ? { tag: 'no V.8', noV8: true, args: ['--v8', 'off'] }
      : how === 'wan' ? { tag: 'over a simulated internet', args: ['--jitter', '60', '--sim', 'delay=40,jitter=20'] }
      : how === 'poor' ? { tag: 'on a poor line', poor: true, args: ['--rx-gain', '-20', '--noise', '-50'] } : {};
    await oneCall(p, port, rtpBase, extra); port += 2; rtpBase += 200;
  }
  // The main thread held mid-call, with --tx-lead 60: 45 ms (a real host's stall at
  // our TRN's end) is absorbed by the lead; 150 ms is not, and must be reported.
  if (!process.argv.slice(2).length) {
    await oneCall('V22bis', port, rtpBase, { tag: 'stalled 45 ms', lead: 60, args: ['--tx-lead', '60', '--stall', '45@4'] }); port += 2; rtpBase += 200;
    await oneCall('V22bis', port, rtpBase, { tag: 'stalled 150 ms', args: ['--tx-lead', '60', '--stall', '150@4'], expectDry: true }); port += 2; rtpBase += 200;
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
