'use strict';
/**
 * tools/tests/bm-wan.js — BinModem against our SIP modem over a simulated
 * internet, long calls carrying bulk data both ways. DEVELOPMENT ONLY (needs
 * bmpeer: cargo build --release --manifest-path tools/bridge/Cargo.toml; SKIPs
 * without, and a skip is not a pass).
 *
 * The line is a real VoIP call's. BinModem sits behind an "ATA": its own sample
 * clock (ppm off ours), a G.711 codec, a fixed playout buffer, and optionally a
 * 2-wire hybrid that returns what it plays at `hybridDb` (the far echo our
 * modem then hears a round trip later). Between the ATA and us, every 20 ms
 * packet takes `delayMs` plus up to `jitterMs` (so packets reorder) and `lossPct`
 * of them are lost. V.90 needs a far modem that runs V.8 as ours does, and
 * bmpeer's V.90 starts at Phase 2, so V.90's far end is libv90modem instead
 * (tools/libv90/lvpeer: `sh tools/libv90/build.sh`), calling as the analogue modem
 * or answering as the digital one. Our end is lib/sip/ModemLeg exactly as a SIP call runs it,
 * with its jitter buffer. Each call sends `kb` of pseudorandom bytes each way
 * through V.42 (V.44 cannot shorten it) and checks them byte for byte.
 *
 *   node tools/tests/bm-wan.js                 the default plan (about 20 min)
 *   ONLY=v34-in,v90-out node tools/tests/bm-wan.js
 */

const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { available } = require('../bridge/peer');
const { ModemLeg, callOffer } = require('../../lib/sip/ModemLeg');
const { JitterBuffer } = require('../../lib/sip/JitterBuffer');
const { codec } = require('../../lib/sip/G711');

const LV = path.join(__dirname, '..', 'libv90', 'lvpeer');
const BIN = path.join(__dirname, '..', 'bridge', 'target', 'release', process.platform === 'win32' ? 'bmpeer.exe' : 'bmpeer');
const mu = codec('PCMU');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`  ok   ${m}`); } else { fail++; console.log(`  FAIL ${m}`); } };

/** bmpeer's --bulk bytes: xorshift32 from 1, the low byte of each step. */
function bulk(n, seed = 1) {
  const out = Buffer.alloc(n); let x = seed >>> 0;
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out[i] = x & 255; }
  return out;
}

/**
 * One call. `dir` 'in': BinModem calls, we answer (a caller through an ATA);
 * 'out': we call, BinModem answers (a board behind a gateway).
 */
function wanCall({ proto, dir, kb = 64, delayMs = 60, jitterMs = 40, lossPct = 0.5, lossTo = 'both', ppm = 50, hybridDb = null,
                   jbMs = 60, secs = 240, seed = 5, protocols = null, menu = null, noV8 = false }) {
  return new Promise((resolve) => {
    let s = seed; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    // lossTo: 'us' loses only packets toward our modem, 'far' only toward the far one.
    const net = (fn, toUs) => {
      const lose = rnd() * 100 < lossPct && (lossTo === 'both' || (lossTo === 'us') === toUs);
      if (lose) return; setTimeout(fn, delayMs + rnd() * jitterMs);
    };
    const v90 = proto === 'v90';
    const bmRole = dir === 'in' ? 'call' : 'answer';
    const args = ['--proto', proto, '--role', bmRole, '--block', '160', '--v42', 'both', '--bulk', String(kb * 1024)];
    if (!v90 && proto !== 'v22bis' && !noV8) args.push('--v8');
    const lv = v90;
    const bm = lv ? spawn(LV, [...(dir === 'in' ? ['-o'] : []), '-b', String(kb * 1024)]) : spawn(BIN, args);
    const blockBytes = lv ? 160 : 640;
    const bmEv = []; let eb = '', bmRx = [];
    bm.stderr.on('data', (b) => {
      eb += b; let i;
      while ((i = eb.indexOf('\n')) >= 0) {
        const l = eb.slice(0, i); eb = eb.slice(i + 1);
        let e; try { e = JSON.parse(l); } catch (_) { continue; }
        if (lv && e.ev === 'connected') e.status = `${e.mod} ${e.tx}/${e.rx}`;
        if (e.ev === 'rx' || e.ev === 'data') { for (let k = 0; k < e.hex.length; k += 2) bmRx.push(parseInt(e.hex.slice(k, k + 2), 16)); }
        else bmEv.push(e);
      }
    });
    // BinModem's line level is about +3 dBm0, 13 dB over a modem's; V.90's pipe
    // carries the digital network's codewords and is left exactly as it is.
    const bmGain = v90 ? 1 : Math.pow(10, -13 / 20);
    const hyb = hybridDb === null ? 0 : Math.pow(10, hybridDb / 20);

    const rtp = new EventEmitter(); rtp.law = 'mu'; rtp.codecName = 'PCMU';
    const ataJb = new JitterBuffer({ depthMs: 60 });
    let ourTs = 0, ataTs = 7e6, up = Buffer.alloc(0);
    rtp.send = (f) => {
      up = Buffer.concat([up, mu.encode(f)]);
      while (up.length >= 160) { const p = Buffer.from(up.subarray(0, 160)), ts = ourTs; up = up.subarray(160); ourTs += 160; net(() => ataJb.push(ts, p), false); }
    };
    // menu: the page's speed menu on a SIP dial ('V34@28800'), as server.js offers it.
    const [mP, mRate] = menu ? menu.split('@') : [];
    const offer = mP ? callOffer(mP, { maxBps: +mRate || null }) : { protocols };
    const leg = new ModemLeg(dir === 'in' ? 'answer' : 'originate', rtp, { jitterMs: jbMs, ...offer });
    const toBm = bulk(kb * 1024, 0x5eed);
    let info = null, ourRx = [], t0 = Date.now(), tConn = null, ourDone = null, bmDone = null, ended = null;
    leg.on('connected', (i) => { info = i; tConn = Date.now(); leg.write(toBm); });
    leg.on('data', (b) => { for (const x of b) ourRx.push(x); });
    leg.on('end', (w) => { ended = w; });
    const ourPhases = []; const tp = Date.now();
    leg.on('phase', (d) => { if (d && d.signal) ourPhases.push(`${((Date.now() - tp) / 1000).toFixed(1)} ${d.protocol || ''} ${d.signal}`); });
    leg.start();
    if (leg.jb) {                         // when each gap was played, against our signals
      const pull = leg.jb.pull.bind(leg.jb);
      leg.jb.pull = () => { const b = pull(); if (b.gap) ourPhases.push(`${((Date.now() - tp) / 1000).toFixed(2)} GAP ${b.gap}`); return b; };
    }

    let pend = Buffer.alloc(0);
    bm.stdout.on('data', (b) => { pend = Buffer.concat([pend, b]); });
    const fromBm = bulk(kb * 1024);
    let n = 0, timer = null, starved = 0, lastPhase = '';
    bm.stderr.on('data', () => { const p = bmEv.filter((e) => e.ev === 'phase').pop(); if (p) lastPhase = `${p.phase} ${p.status}`.slice(0, 80); });
    const finish = () => {
      clearTimeout(timer); bm.kill();
      const jt = leg.jitterText(); leg.end('over');
      const okIn = Buffer.from(ourRx).equals(fromBm), okOut = Buffer.from(bmRx).equals(toBm);
      resolve({ info, bmConn: bmEv.find((e) => e.ev === 'connected'), notes: bmEv.filter((e) => e.ev === 'note').map((e) => e.text),
                starved, lastPhase, ticks: n, events: bmEv, ourPhases, okIn, okOut, gotIn: ourRx.length, gotOut: bmRx.length, tIn: ourDone, tOut: bmDone, tConn: tConn && (tConn - t0) / 1000, jt, ended });
    };
    const ataTick = () => {                 // the ATA's own clock: one 20 ms frame each way
      const played = ataJb.pull().octets, heard = mu.decode(played);
      if (lv) bm.stdin.write(played);            // the network's codewords, as they are
      else {
        const msg = Buffer.alloc(160 * 4);
        for (let i = 0; i < 160; i++) msg.writeFloatLE(heard[i], i * 4);
        bm.stdin.write(msg);
      }
      if (pend.length < blockBytes) starved++;
      if (pend.length >= blockBytes) {
        let p;
        if (lv && !hyb) p = Buffer.from(pend.subarray(0, 160));
        else {
          const said = lv ? mu.decode(pend.subarray(0, 160)) : new Float32Array(160);
          for (let i = 0; i < 160; i++) said[i] = (lv ? said[i] : pend.readFloatLE(i * 4) * bmGain) + hyb * heard[i];
          p = mu.encode(said);
        }
        pend = pend.subarray(blockBytes);
        const ts = ataTs; ataTs += 160;
        net(() => rtp.emit('packet', ts, p), true);
      }
      n++;
      if (ourDone === null && ourRx.length >= fromBm.length) ourDone = (Date.now() - tConn) / 1000;
      if (bmDone === null && bmRx.length >= toBm.length) bmDone = (Date.now() - tConn) / 1000;
      if ((ourDone !== null && bmDone !== null) || ended || Date.now() - t0 > secs * 1000) return finish();
      timer = setTimeout(ataTick, Math.max(0, t0 + n * 20 * (1 - ppm * 1e-6) - Date.now()));
    };
    ataTick();
  });
}

const PLAN = {
  'v34-in':     { proto: 'v34', dir: 'in' },
  'v34-out':    { proto: 'v34', dir: 'out' },
  'v90-in':     { proto: 'v90', dir: 'in' },
  'v90-out':    { proto: 'v90', dir: 'out' },
  'v32bis-in':  { proto: 'v32bis', dir: 'in', kb: 32 },
  'v32-in':     { proto: 'v32', dir: 'in', kb: 16, protocols: ['V32'] },   // BinModem's v32 pump is V.32 only
  'v32bis-out': { proto: 'v32bis', dir: 'out', kb: 32 },
  'v22bis-in':  { proto: 'v22bis', dir: 'in', kb: 8 },
  'v34-hybrid': { proto: 'v34', dir: 'in', hybridDb: -15 },
  'v90-hybrid': { proto: 'v90', dir: 'in', hybridDb: -15 },
  // The ATA's echo a round trip back, past 256 ms: found only once the canceller's
  // reach follows Phase 2's measured round trip (it read 12 000 bps before).
  'v34-hybrid-long': { proto: 'v34', dir: 'in', hybridDb: -15, delayMs: 150, jitterMs: 0, lossPct: 0, kb: 16, want: /^V34 3[13]\d{3} / },
  // Loss toward us only, on a seed whose lost packets land in BinModem's Phase 3
  // and its Phase 4: before V34.js bridged dropouts (DROP_MIN), a 20 ms hole ended
  // the far end's burst there and the call never connected.
  'v34-gaps':   { proto: 'v34', dir: 'in', jitterMs: 0, lossPct: 0.5, lossTo: 'us', seed: 5, kb: 16 },
  // The page's speed menu on a SIP dial (item 6b), on a clean line: what V.8 settles
  // on, its V.34 ceiling, and a far end with no V.8 started in the menu's modulation.
  'menu-v32bis':      { proto: 'v32bis', dir: 'out', menu: 'V32bis', want: /^V32bis 14400/, kb: 8, delayMs: 20, jitterMs: 0, lossPct: 0 },
  'menu-v34-28800':   { proto: 'v34', dir: 'out', menu: 'V34@28800', want: /^V34 (2[0-8]\d{3}|2400|4800|9600|1\d{4}) /, kb: 8, delayMs: 20, jitterMs: 0, lossPct: 0 },
  'menu-v32bis-nov8': { proto: 'v32bis', dir: 'out', menu: 'V32bis', noV8: true, want: /^V32bis 14400/, kb: 8, delayMs: 20, jitterMs: 0, lossPct: 0 },
  // V.34 chosen, a board without V.8: plain ANS, and automode hears its AC.
  'menu-v34-nov8':    { proto: 'v32bis', dir: 'out', menu: 'V34', noV8: true, want: /^V32bis 14400/, kb: 8, delayMs: 20, jitterMs: 0, lossPct: 0 },
  'menu-v22bis-nov8': { proto: 'v22bis', dir: 'out', menu: 'V22bis', want: /^V22bis 2400/, kb: 4, delayMs: 20, jitterMs: 0, lossPct: 0 },
  'v34-rough':  { proto: 'v34', dir: 'in', delayMs: 150, jitterMs: 80, lossPct: 2, ppm: -100 },
  'v90-rough':  { proto: 'v90', dir: 'in', delayMs: 150, jitterMs: 80, lossPct: 2, ppm: -100 },
  'v34-long':   { proto: 'v34', dir: 'in', kb: 512, secs: 600 },
  'v90-long':   { proto: 'v90', dir: 'in', kb: 512, secs: 600 },
};

(async () => {
  if (!available().ok) { console.log('SKIP — bmpeer not built'); process.exit(0); }
  if (!require('fs').existsSync(LV)) { console.log('SKIP — tools/libv90/lvpeer not built'); process.exit(0); }
  if (process.env.KB) for (const k of Object.keys(PLAN)) PLAN[k].kb = +process.env.KB;
  const only = process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(PLAN);
  for (const name of only) {
    const c = { kb: 64, delayMs: 60, jitterMs: 40, lossPct: 0.5, ppm: 50, ...PLAN[name], ...(process.env.LINE ? JSON.parse(process.env.LINE) : {}) };
    console.log(`\n${name}: ${c.proto} ${c.dir === 'in' ? 'BinModem calls us' : 'we call BinModem'}; ${c.delayMs} ms + ${c.jitterMs} ms jitter, ` +
                `${c.lossPct} % loss, ATA clock ${c.ppm} ppm${c.hybridDb !== undefined ? `, hybrid ${c.hybridDb} dB` : ''}; ${c.kb} kB each way`);
    const r = await wanCall(c);
    const rate = (kb, t) => (t ? `${(kb * 8 * 1024 / t / 1000).toFixed(1)} kbit/s` : 'unfinished');
    ok(!!(r.info && r.bmConn), `connected: ours ${r.info ? `${r.info.protocol} ${Math.floor(r.info.bps)} ${r.info.errorControl}/${r.info.compression || '-'}` : 'no'}, ` +
                               `BinModem ${r.bmConn ? r.bmConn.status : 'no'} (${r.tConn ? r.tConn.toFixed(1) + ' s' : '-'})`);
    if (c.want) ok(r.info && c.want.test(`${r.info.protocol} ${Math.floor(r.info.bps)} `), `${c.menu ? `menu ${c.menu}: ` : ''}ours came up as ${c.want}`);
    ok(r.okIn, `${c.kb} kB to us exact (${r.gotIn} bytes, ${rate(c.kb, r.tIn)})`);
    ok(r.okOut, `${c.kb} kB to BinModem exact (${r.gotOut} bytes, ${rate(c.kb, r.tOut)})`);
    console.log(`       far end events: ${JSON.stringify(r.events.filter((e) => e.ev !== 'phase' && e.ev !== 'diag').slice(-6))}`);
    console.log(`       our signals: ${r.ourPhases.slice(-(+process.env.SIGNALS || 25)).join(' | ')}`);
    console.log(`       ATA ticks ${r.ticks}, ${r.starved} with nothing from BinModem; its last phase: ${r.lastPhase}`);
    console.log(`       ${r.jt}${r.ended ? `; our modem ended: ${r.ended}` : ''}; BinModem: ${r.notes.filter((t) => /V\.42|retrain|renegot/i.test(t)).join(' | ')}`);
  }
  console.log(`\n${fail ? 'FAILED' : 'PASS'} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
