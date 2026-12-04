'use strict';
/**
 * tools/tests/lv-v90.js — our CALLING modem against libv90modem's answering one,
 * the digital modem Netstalgia's nsdiald runs (tools/libv90/lvpeer, DEVELOPMENT
 * ONLY: `sh tools/libv90/build.sh` first; without it this SKIPs, and a skip is not
 * a pass).
 *
 * Our side is lib/sip/ModemLeg exactly as an outbound SIP call runs it, behind a
 * stand-in for its RTP session: G.711 codewords both ways, our modem clocked by the
 * peer's 20 ms blocks as by a gateway's packets, paced in real time for Handshake's
 * timers. An optional delay each way stands in for the internet.
 *
 *   1. V.90 offered both ends: V.90 connects, upstream at the rate libv90modem
 *      allows (3200: its INFO0d bit 40 is clear), V.42 text exact both ways;
 *   2. the same with Netstalgia's measured round trip (about 376 ms);
 *   3. V.34 only at the peer: V.34 connects, text exact;
 *   4. NEGATIVE CONTROL: our analogue modem forced to ask for 3429 upstream, as it
 *      did before; the peer must end the call without connecting (what nsdiald did).
 *   5. V.90 forced (offered alone) to a server without it: V.8's no-deal clears down.
 *   6. An internet line: each end on its own clock (the peer's 100 ppm off ours) and
 *      behind its own playout buffer, every packet 40 ms late plus up to 40 ms of
 *      jitter (so out of order too) and 0.5 % lost. Buffered, V.90 connects and the
 *      text is exact. (Unbuffered also passes here: Rtp's 3-packet reorder window
 *      covers 40 ms, and V.42 repairs the rest.)
 *   7. Jitter up to 200 ms toward us, past that window: buffered at 220 ms, 32 kB
 *      from the peer arrive exact with no packet late; NEGATIVE CONTROL, our end
 *      unbuffered on the same line has Rtp drop at least 5 % of the packets.
 *   8. V.22bis's §6.4 retrain, each end asking in turn (libv90modem asks as the
 *      caller, lvpeer -o -r; we answer): both count it, text exact after. NEGATIVE
 *      CONTROL: our end deaf to S1 in data mode, so its retrain never completes.
 *   9. V.32bis §8 rate renegotiation: we ask for 9600 as the answer modem, libv90modem
 *      (the caller) responds; both count one, no retrain, text exact after. NEGATIVE
 *      CONTROL: our end deaf to the far preamble, so it never reads R5.
 *
 *   node tools/tests/lv-v90.js
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const PEER = path.join(__dirname, '..', 'libv90', 'lvpeer');
if (!fs.existsSync(PEER)) { console.log('SKIP — tools/libv90/lvpeer not built (sh tools/libv90/build.sh)'); process.exit(0); }

const { ModemLeg } = require('../../lib/sip/ModemLeg');
const { codec } = require('../../lib/sip/G711');
const { V90 } = require('../../vendor/src/dsp/protocols/V90');
const mu = codec('PCMU');

let pass = 0, fail = 0;
const ok = (c, what, extra) => { if (c) { pass++; console.log(`  ok   ${what}`); } else { fail++; console.log(`  FAIL ${what}${extra ? '\n       ' + extra : ''}`); } };

/** lvpeer -b's bytes: xorshift32 from 1, the low byte of each step. */
function bulk(n, seed = 1) {
  const out = Buffer.alloc(n); let x = seed >>> 0;
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out[i] = x & 255; }
  return out;
}

/** One call. Resolves with what each end saw. */
function call({ mods = 'v90,v34,v32bis,v22,v21', delayMs = 0, secs = 45, text = 'SYNTHLINK SAYS HI\r\n' } = {}) {
  return new Promise((resolve) => {
    const peer = spawn(PEER, ['-m', mods]);
    const ev = [];
    let errBuf = '';
    peer.stderr.on('data', (b) => {
      errBuf += b;
      let i; while ((i = errBuf.indexOf('\n')) >= 0) { const l = errBuf.slice(0, i); errBuf = errBuf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch (_) {} }
    });
    const rtp = new EventEmitter();
    rtp.law = 'mu';
    let up = null;
    rtp.send = (f32) => { up = up ? Buffer.concat([up, mu.encode(f32)]) : mu.encode(f32); };
    const leg = new ModemLeg('originate', rtp);
    const got = [];
    let info = null, sent = false, ended = null;
    leg.on('connected', (i) => { info = i; });
    leg.on('data', (b) => got.push(...b));
    leg.on('end', (w) => { ended = w; });
    leg.start();

    const lag = Math.round(delayMs / 20);
    const toPeer = Array.from({ length: lag }, () => Buffer.alloc(160, 0xff));
    const toUs = Array.from({ length: lag }, () => Buffer.alloc(160, 0xff));
    let pending = Buffer.alloc(0), waiting = null;
    peer.stdout.on('data', (b) => { pending = Buffer.concat([pending, b]); if (waiting && pending.length >= 160) { const w = waiting; waiting = null; w(); } });
    const readBlock = () => new Promise((r) => { if (pending.length >= 160) r(); else waiting = r; });

    const t0 = Date.now();
    let n = 0;
    const finish = () => {
      try { peer.stdin.end(); } catch (_) {}
      setTimeout(() => {
        peer.kill(); leg.end('test over');
        const p = leg.dsp || null;
        resolve({ ev, info, got: Buffer.from(got).toString('latin1'), ended, upBaud: leg._upBaud });
      }, 200);
    };
    (async function tick() {
      // Our block for this 20 ms: the peer's packet clocks it (the leg replies first).
      rtp.emit('audio', mu.decode(toUs.shift() || Buffer.alloc(160, 0xff)));
      const mine = up && up.length >= 160 ? up.subarray(0, 160) : Buffer.alloc(160, 0xff);
      up = up && up.length > 160 ? up.subarray(160) : null;
      toPeer.push(Buffer.from(mine));
      peer.stdin.write(toPeer.shift());
      await readBlock();
      toUs.push(pending.subarray(0, 160)); pending = pending.subarray(160);
      n++;
      const p = leg.dsp && leg.dsp._handshake && leg.dsp._handshake._protocol;
      if (p && p.up && p.up.negotiatedSymbolRate) leg._upBaud = p.up.negotiatedSymbolRate;
      if (info && !sent) { leg.write(Buffer.from(text, 'latin1')); sent = true; }
      const echoed = Buffer.from(got).toString('latin1').includes(text.trim());
      const peerEnded = ev.some((e) => e.ev === 'end');
      if (echoed || peerEnded || ended || n * 20 > secs * 1000) return finish();
      setTimeout(tick, Math.max(0, t0 + n * 20 - Date.now()));
    })();
  });
}

/**
 * A call over an impaired line, in real time: both ends on their own clocks, the
 * peer behind a JitterBuffer as nsdiald is behind its own.
 */
function wanCall({ jitterMs, secs = 40, seed = 7, msg = 'OVER THE INTERNET\r\n', bulkN = 0, jit = 40 }) {
  const { JitterBuffer } = require('../../lib/sip/JitterBuffer');
  let s = seed; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const net = (fn, j = 40) => { if (rnd() < 0.005) return; setTimeout(fn, 40 + rnd() * j); };
  return new Promise((resolve) => {
    const peer = spawn(PEER, bulkN ? ['-b', String(bulkN)] : []);
    const ev = []; let eb = '';
    peer.stderr.on('data', (b) => { eb += b; let i; while ((i = eb.indexOf('\n')) >= 0) { try { ev.push(JSON.parse(eb.slice(0, i))); } catch (_) {} eb = eb.slice(i + 1); } });
    const rtp = new EventEmitter(); rtp.law = 'mu'; rtp.codecName = 'PCMU';
    const peerJb = new JitterBuffer({ depthMs: 60 });
    let ourTs = 0, peerTs = 1e6, upq = Buffer.alloc(0);
    rtp.send = (f) => {                     // our audio, packetised, onto the line
      upq = Buffer.concat([upq, mu.encode(f)]);
      while (upq.length >= 160) { const p = Buffer.from(upq.subarray(0, 160)), ts = ourTs; upq = upq.subarray(160); ourTs += 160; net(() => peerJb.push(ts, p)); }
    };
    const leg = new ModemLeg('originate', rtp, { jitterMs });
    let info = null, rs = null; const got = [];
    leg.on('connected', (i) => { info = i; if (!bulkN) leg.write(Buffer.from(msg, 'latin1')); });
    leg.on('data', (b) => got.push(...b));
    if (!jitterMs) { // unbuffered: the leg plays what Rtp's reorder window hands it
      const { Rtp } = require('../../lib/sip/Rtp');
      const r = new Rtp({ codec: 'PCMU' }); rs = r.stats;
      r.on('audio', (f, o) => rtp.emit('audio', f, o));
      rtp.on('packet', (ts, o) => { const pkt = Buffer.alloc(12 + o.length); pkt[0] = 0x80; pkt.writeUInt16BE((ts / 160) & 0xffff, 2); pkt.writeUInt32BE(ts >>> 0, 4); o.copy(pkt, 12); r._onPacket(pkt, { address: '127.0.0.1', port: 1 }); });
    }
    leg.start();
    let pend = Buffer.alloc(0); peer.stdout.on('data', (b) => { pend = Buffer.concat([pend, b]); });
    const t0 = Date.now(); let n = 0, timer = null;
    const peerTick = () => {                // the peer's own clock, 100 ppm fast
      const blk = peerJb.pull().octets;
      peer.stdin.write(blk);
      if (pend.length >= 160) { const p = Buffer.from(pend.subarray(0, 160)), ts = peerTs; pend = pend.subarray(160); peerTs += 160; net(() => rtp.emit('packet', ts, p), jit); }
      n++;
      const echoed = bulkN ? got.length >= bulkN : Buffer.from(got).toString('latin1').includes(msg.trim());
      if (echoed || Date.now() - t0 > secs * 1000) {
        clearTimeout(timer); peer.kill(); const jt = leg.jitterText(); leg.end('over');
        return resolve({ info, got: Buffer.from(got).toString('latin1'), raw: Buffer.from(got), ev, jt, rs, jb: leg.jb && leg.jb.stats });
      }
      timer = setTimeout(peerTick, Math.max(0, t0 + n * 20 * (1 - 100e-6) - Date.now()));
    };
    peerTick();
  });
}

/** A V.22bis call held `secs` real seconds; `ask(p)` runs on our protocol 5 s after CONNECT. */
function legacyCall({ peerArgs, role, ask = null, secs = 18, mod = 'v22', proto = 'V22bis', textAt = 450 }) {
  const asks = typeof ask === 'function' ? [[250, ask]] : ask || [];
  return new Promise((resolve) => {
    const peer = spawn(PEER, ['-m', mod, ...peerArgs]);
    const ev = []; let eb = '';
    peer.stderr.on('data', (b) => { eb += b; let i; while ((i = eb.indexOf('\n')) >= 0) { try { ev.push(JSON.parse(eb.slice(0, i))); } catch (_) {} eb = eb.slice(i + 1); } });
    const rtp = new EventEmitter(); rtp.law = 'mu'; let upq = Buffer.alloc(0);
    rtp.send = (f) => { upq = Buffer.concat([upq, mu.encode(f)]); };
    const leg = new ModemLeg(role, rtp, { protocols: [proto] });
    const got = []; let at = null, ours = 0, bps = null;
    leg.on('connected', () => { at = 0; });
    leg.on('data', (b) => got.push(...b));
    leg.start();
    let pend = Buffer.alloc(0); peer.stdout.on('data', (b) => { pend = Buffer.concat([pend, b]); });
    const t0 = Date.now(); let n = 0;
    (function tick() {
      rtp.emit('audio', mu.decode(pend.length >= 160 ? pend.subarray(0, 160) : Buffer.alloc(160, 0xff)));
      if (pend.length >= 160) pend = pend.subarray(160);
      peer.stdin.write(upq.length >= 160 ? upq.subarray(0, 160) : Buffer.alloc(160, 0xff));
      upq = upq.subarray(Math.min(160, upq.length));
      const p = leg.dsp && leg.dsp._handshake._protocol;
      if (at !== null) {
        if (at === 0) p.on('retrained', (e) => { ours++; bps = e && e.bps; });
        for (const [when, fn] of asks) if (at === when) fn(p);
        if (at === textAt) leg.write(Buffer.from('AFTER THE RETRAIN\r\n'));
        at++;
      }
      if (++n >= secs * 50) {
        peer.stdin.end();
        return setTimeout(() => { peer.kill(); leg.end('over'); resolve({ ev, ours, bps, got: Buffer.from(got).toString('latin1') }); }, 300);
      }
      setTimeout(tick, Math.max(0, t0 + n * 20 - Date.now()));
    })();
  });
}

const text = (r) => r.ev.filter((e) => e.ev === 'data').map((e) => Buffer.from(e.hex, 'hex').toString('latin1')).join('');

(async () => {
  console.log('1. V.90 both ends');
  let r = await call();
  let pc = r.ev.find((e) => e.ev === 'connected');
  ok(r.info && r.info.protocol === 'V90', `we connected V.90 (${r.info ? `${r.info.protocol} ${Math.floor(r.info.bps)} ${r.info.errorControl}` : 'no'})`);
  ok(pc && pc.mod === 'V90', `libv90modem connected V.90 (${pc ? `${pc.mod} ${pc.tx}/${pc.rx}` : JSON.stringify(r.ev.slice(-2))})`);
  ok(r.upBaud === 3200, `our upstream runs at 3200 baud, which its INFO0d allows (${r.upBaud})`);
  ok(text(r).includes('SYNTHLINK SAYS HI'), 'our text reached it');
  ok(r.got.includes('LIBV90 SAYS HI') && r.got.includes('SYNTHLINK SAYS HI'), 'its greeting and its echo reached us', JSON.stringify(r.got.slice(0, 80)));

  console.log('2. V.90 with a 376 ms round trip');
  r = await call({ delayMs: 188 });
  pc = r.ev.find((e) => e.ev === 'connected');
  ok(r.info && r.info.protocol === 'V90' && pc && pc.mod === 'V90', `V.90 connected both ends (${pc ? `${pc.mod} ${pc.tx}/${pc.rx}` : 'no'})`);
  ok(r.got.includes('SYNTHLINK SAYS HI'), 'text exact both ways');

  console.log('3. V.34 only at the peer');
  r = await call({ mods: 'v34,v32bis,v22,v21' });
  pc = r.ev.find((e) => e.ev === 'connected');
  ok(r.info && r.info.protocol === 'V34' && pc && pc.mod === 'V34', `V.34 connected both ends (${pc ? `${pc.mod} ${pc.tx}/${pc.rx}` : 'no'})`);
  ok(r.got.includes('SYNTHLINK SAYS HI'), 'text exact both ways');

  console.log('4. negative control: our analogue modem asks for 3429 upstream');
  const orig = V90.prototype._upstreamSymbolRate;
  V90.prototype._upstreamSymbolRate = () => 3429;
  r = await call({ secs: 30 });
  V90.prototype._upstreamSymbolRate = orig;
  const end = r.ev.find((e) => e.ev === 'end');
  ok(!r.ev.some((e) => e.ev === 'connected') && end && end.end === 1, `libv90modem ended the call unconnected (end ${end ? end.end : 'none'}), as nsdiald did`);

  console.log('5. V.90 forced (offered alone) to a server without V.90');
  {
    const { EventEmitter: EE } = require('events');
    const peer = spawn(PEER, ['-m', 'v34,v32bis,v22,v21']);
    const rtp = new EE(); rtp.law = 'mu'; let upq = Buffer.alloc(0);
    rtp.send = (f) => { upq = Buffer.concat([upq, mu.encode(f)]); };
    const leg = new ModemLeg('originate', rtp, { protocols: ['V90'] });
    let ended = null, connected = null; const t0 = Date.now();
    leg.on('end', (w) => { ended = { w, at: Date.now() - t0 }; });
    leg.on('connected', (i) => { connected = i; });
    leg.start();
    let pend = Buffer.alloc(0); peer.stdout.on('data', (b) => { pend = Buffer.concat([pend, b]); });
    for (let n = 0; n < 1000 && !ended && !connected; n++) {
      const blk = pend.length >= 160 ? pend.subarray(0, 160) : Buffer.alloc(160, 0xff);
      if (pend.length >= 160) pend = pend.subarray(160);
      rtp.emit('audio', mu.decode(blk));
      peer.stdin.write(upq.length >= 160 ? upq.subarray(0, 160) : Buffer.alloc(160, 0xff));
      upq = upq.subarray(Math.min(160, upq.length));
      await new Promise((r) => setTimeout(r, Math.max(0, t0 + (n + 1) * 20 - Date.now())));
    }
    peer.kill(); leg.end('test over');
    ok(!connected && ended && /no-deal/.test(ended.w) && ended.at < 8000,
       `our modem cleared down on V.8's no-deal (${ended ? `${ended.w} at ${(ended.at / 1000).toFixed(1)} s` : connected ? 'it connected ' + connected.protocol : 'no end'})`);
  }

  console.log('6. an internet line: 40 ms + up to 40 ms jitter, 0.5 % loss, clocks 100 ppm apart');
  r = await wanCall({ jitterMs: 60 });
  pc = r.ev.find((e) => e.ev === 'connected');
  ok(r.info && r.info.protocol === 'V90' && pc && pc.mod === 'V90', `buffered: V.90 connected both ends (${pc ? `${pc.mod} ${pc.tx}/${pc.rx}` : r.info ? 'ours ' + r.info.protocol : 'no'}) — ${r.jt}`);
  ok(r.got.includes('OVER THE INTERNET'), 'buffered: text exact both ways', JSON.stringify(r.got.slice(0, 60)));

  console.log('7. up to 200 ms of jitter toward us, past Rtp\'s 3-packet reorder window; 32 kB from the peer');
  const want = bulk(32 * 1024);
  r = await wanCall({ jitterMs: 220, bulkN: want.length, jit: 200, secs: 60 });
  ok(r.info && r.info.protocol === 'V90' && r.raw.equals(want), `buffered (220 ms): 32 kB exact (${r.raw.length} bytes) — ${r.jt}`);
  ok(r.jb && r.jb.late === 0, `buffered: no packet came after its turn (${r.jb ? r.jb.late : '?'} late)`);
  // Not "never connects": past the window the modem and V.42 sometimes ride it out
  // (1 run in 4). What the buffer does is keep the audio whole, so that is what fails here.
  r = await wanCall({ jitterMs: 0, bulkN: want.length, jit: 200, secs: 60 });
  const dropped = r.rs ? r.rs.lost + r.rs.late : 0, seen = r.rs ? r.rs.rxPackets + dropped : 0;
  ok(seen > 0 && dropped / seen >= 0.05,
     `negative control, unbuffered on the same line: Rtp drops reordered audio (${dropped} of ${seen} packets; ${r.info ? 'connected, ' + r.raw.length + ' bytes' : 'never connected'})`);

  console.log('8. V.22bis §6.4 retrain, each end asking');
  const lvRt = (r) => { const st = r.ev.find((e) => e.ev === 'status'); return st ? st.v22_retrains : -1; };
  const after = (r) => r.got.includes('AFTER THE RETRAIN') && text(r).includes('AFTER THE RETRAIN');
  r = await legacyCall({ peerArgs: [], role: 'originate', ask: (p) => p.retrain() });
  ok(r.ours === 1 && lvRt(r) === 1 && after(r), `we ask: one retrain each end (ours ${r.ours}, libv90modem ${lvRt(r)}), text exact after`);
  r = await legacyCall({ peerArgs: ['-o', '-r', '5'], role: 'answer' });
  ok(r.ours === 1 && lvRt(r) === 1 && after(r), `libv90modem asks: one retrain each end (ours ${r.ours}, libv90modem ${lvRt(r)}), text exact after`);
  const { V22bis } = require('../../vendor/src/dsp/protocols/V22');
  const heard = V22bis.prototype._onRetrainS1;
  V22bis.prototype._onRetrainS1 = function () {};
  r = await legacyCall({ peerArgs: [], role: 'originate', ask: (p) => p.retrain() });
  V22bis.prototype._onRetrainS1 = heard;
  ok(r.ours === 0 && lvRt(r) === 0 && !r.got.includes('AFTER THE RETRAIN'), `negative control, our end deaf to S1: no retrain completes (ours ${r.ours}, libv90modem ${lvRt(r)})`);

  console.log('9. V.32bis §8 rate renegotiation, we ask (answer mode), libv90modem responds');
  const st = (r) => r.ev.find((e) => e.ev === 'status') || {};
  const v32 = { peerArgs: ['-o'], role: 'answer', mod: 'v32bis', proto: 'V32bis', secs: 30 };
  r = await legacyCall({ ...v32, ask: (p) => p.renegotiate(9600) });
  ok(r.ours === 1 && r.bps === 9600 && st(r).v32_renegs === 1 && st(r).v32_retrains === 0 && st(r).v32_bps === 9600 && after(r),
     `9600 asked: one renegotiation, no retrain, both at 9600, text exact after (${r.ours} at ${r.bps}; libv90modem ${JSON.stringify(st(r))})`);
  r = await legacyCall({ ...v32, secs: 40, textAt: 1200, ask: [[250, (p) => p.renegotiate(9600)], [750, (p) => p.renegotiate(14400)]] });
  ok(r.ours === 2 && r.bps === 14400 && st(r).v32_renegs === 2 && st(r).v32_retrains === 0 && st(r).v32_bps === 14400 && after(r),
     `9600, then 14400 asked: two renegotiations, no retrain, both back at 14400, text exact after (${r.ours} at ${r.bps}; libv90modem ${JSON.stringify(st(r))})`);
  const { V32bis } = require('../../vendor/src/dsp/protocols/V32bis');
  const heardRn = V32bis.prototype._rnHeard;
  V32bis.prototype._rnHeard = function () {};
  r = await legacyCall({ ...v32, ask: (p) => p.renegotiate(9600) });
  V32bis.prototype._rnHeard = heardRn;
  ok(r.ours !== 1 || r.bps !== 9600 || st(r).v32_renegs !== 1 || st(r).v32_retrains !== 0,
     `negative control, our end deaf to its preamble: no clean renegotiation (${r.ours} at ${r.bps}; libv90modem ${JSON.stringify(st(r))})`);

  console.log(`\n${fail ? 'FAILED' : 'PASS'} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
