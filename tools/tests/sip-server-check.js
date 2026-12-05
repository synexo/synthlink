'use strict';
/**
 * tools/tests/sip-server-check.js — SIP in the product (lib/sip/), end to end.
 *
 * 1. Units: dial strings (parse, format, redact), digest against the RFCs'
 *    worked examples, G.711 codewords, the inbound menu; the jitter buffer on a
 *    simulated line and clock (far clock offset, jitter, reordering, loss, an
 *    outage, a new stream): timing kept, no slips, every sample where it belongs.
 * 1b. REGISTER against a registrar that checks the digest itself: the challenge
 *    answered, the address it reports behind NAT registered, Expires 0 at stop;
 *    a wrong password is refused and never registers (the negative control).
 * 2. Real SIP/RTP on loopback through the REAL server.js session handler (`ws`
 *    stubbed, as directtest does, so no WS listener enters the process tree),
 *    real modems at both ends; the test's own modems are host-clocked, standing
 *    in for an ATA's or a gateway's clock:
 *    a. an inbound caller: answered, the menu, a listed telnet board dialled,
 *       payload both ways, NO CARRIER back to the menu, Q hangs up;
 *    b. a second call from the same source is refused while the first is up;
 *       a scanner's OPTIONS gets no answer, anyone else's gets 200;
 *    c. a web caller dials a SIP board with an account: the board's 401 is
 *       answered, the modems connect, bytes (0xFF included) pass unescaped;
 *    d. the refusals: SIP dials off, a malformed string, a dial not on a data link;
 *    e. the password appears in no log line;
 *    i. saved accounts: only for a listed board, the login from config, toll limits
 *       per caller and per board (kept on disk), and the call time limit;
 *    h. with sipSimulateInternet set, an inbound call still connects through it, and
 *       the log says the call was simulated.
 *
 *   node tools/tests/sip-server-check.js
 */

const net = require('net');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const Module = require('module');

let pass = 0, fail = 0;
function ok(cond, what, extra) {
  if (cond) { pass++; console.log(`  ok   ${what}`); }
  else { fail++; console.log(`  FAIL ${what}${extra ? '\n       ' + extra : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 50) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(step); } return !!fn(); }

const sipdial = require('../../public/sipdial');
const digest = require('../../lib/sip/digest');
const G711 = require('../../lib/sip/G711');
const { Menu } = require('../../lib/sip/menu');

// ─── 1. Units ───────────────────────────────────────────────────────────────

function units() {
  console.log('1. units');
  const a = sipdial.parse('sip:18002273425@sip.example.net;user=bob;pass=s3cr%3Bt;proxy=proxy.example.net:5080;tcp');
  ok(a && a.target === '18002273425' && a.host === 'sip.example.net' && a.port === 5060 && a.user === 'bob' &&
     a.pass === 's3cr;t' && a.proxy.host === 'proxy.example.net' && a.proxy.port === 5080 && a.transport === 'tcp',
     'dial string: every part parsed, the password percent-decoded');
  ok(sipdial.parse(sipdial.format(a)).pass === 's3cr;t', 'dial string: format() round-trips an encoded password');
  const red = sipdial.redact('sip:2223@sip2sip.info:5070;user=bob;pass=hunter2;domain=sip2sip.info');
  ok(red === 'sip:2223@sip2sip.info:5070;user=bob;domain=sip2sip.info', 'redact() keeps the route and drops the password', red);
  ok(sipdial.parse('SIP:2223@Sip2Sip.Info').host === 'sip2sip.info', 'scheme and host are case-free');
  for (const bad of ['sip:@host', 'sip:123@', 'sip:123@bad_host!', 'sip:1@h.com;pass=x', 'sip:1@h.com;user=a;user=b',
                     'sip:1@h.com;colour=red', 'sip:1@h.com;;user=a', 'sips:1@h.com', 'sip:1@h.com;user=a\nb', 'h.com:23',
                     'sip:1@h.com:70000', 'sip:1@h.com;proxy=no_such:host']) {
    ok(sipdial.parse(bad) === null, `dial string refused: ${JSON.stringify(bad)}`);
  }
  ok(sipdial.redact('sip:1@h.com;pass=x') === '', 'redact() of an unparseable string is empty, never the string');
  ok(sipdial.boardKey(sipdial.parse('sip:ABC@h.com;user=x;pass=y')) === 'sip:abc@h.com:5060', 'boardKey() carries no account');
  const sa = sipdial.parse('sip:+15035551234;account=trunk');
  ok(sa && sa.account === 'trunk' && sa.host === '' && sipdial.format(sa) === 'sip:+15035551234;account=trunk' &&
     sipdial.redact('SIP:1@H.com:5070;account=x') === 'sip:1@h.com:5070;account=x', 'a saved account: the host may be left to it, and nothing is redacted');
  for (const bad of ['sip:1;account=a;user=b', 'sip:1@h.com;account=a;pass=x', 'sip:1@h.com;account=a;tcp', 'sip:1;account=a b', 'sip:1']) {
    ok(sipdial.parse(bad) === null, `saved-account string refused: ${JSON.stringify(bad)}`);
  }
  const cur = require('../../lib/bbslist').parseCurated('A, sip:5551234@SIP2SIP.info;account=s2s\nB, sip:1@h.com;user=u;pass=p\nC, bbs.example:23\n');
  ok(cur.length === 2 && cur[0].host === 'sip:5551234@sip2sip.info;account=s2s' && cur[0].port === 'sip' && cur[1].host === 'bbs.example',
     'curated.txt: a sip: board is kept as written, one with a password is dropped (the list is public)', JSON.stringify(cur));
  const chk = require('../../lib/site').RULES.sipAccounts.check;
  const T = { server: 'sip.example.net', user: 'u', pass: 'p', toll: true, maxCallMinutes: 10, minutesPerDay: 120, perSourceMinutesPerDay: 30, perBoardMinutesPerDay: 60 };
  ok(chk({ t: T, free: { server: 'sip2sip.info', user: 'u', pass: 'p', proxy: 'proxy.sip2sip.info:5060' } }) === null, 'sipAccounts: a toll and a free account pass');
  ok(chk({ t: { ...T, maxCallMinutes: 0 } }) && chk({ t: { ...T, perBoardMinutesPerDay: undefined } }) && chk({ t: { ...T, minutesPerDay: 0 } }) &&
     chk({ t: { ...T, colour: 1 } }) && chk({ t: { ...T, user: '' } }) && chk({ 'a b': { server: 'h.com' } }) && chk({ x: { user: 'u' } }),
     'sipAccounts: a toll account without its caps, an unknown key, a password for nobody, a bad name, no server: each refused');

  // RFC 2617 3.5 and RFC 7616 3.9.1's worked examples.
  const c2617 = digest.parseChallenge('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  ok(/response="6629fae49393a05397450978507c4ef1"/.test(digest.authorize(c2617, { method: 'GET', uri: '/dir/index.html', user: 'Mufasa', pass: 'Circle Of Life', cnonce: '0a4f113b' })),
     'digest MD5 matches RFC 2617');
  const ch = (alg) => digest.parseChallenge(`Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=${alg}, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"`);
  const r7616 = (alg) => digest.authorize(ch(alg), { method: 'GET', uri: '/dir/index.html', user: 'Mufasa', pass: 'Circle of Life', cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ' });
  ok(/response="8ca523f5e9506fed4657c9700eebdbec"/.test(r7616('MD5')), 'digest MD5 matches RFC 7616');
  ok(/response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"/.test(r7616('SHA-256')), 'digest SHA-256 matches RFC 7616');
  ok(digest.pickChallenge(['Digest realm="r", nonce="n", algorithm=MD5', 'Digest realm="r", nonce="n", algorithm=SHA-256']).algorithm === 'SHA-256',
     'the stronger of two challenges is answered');

  for (const name of ['PCMU', 'PCMA']) {
    const c = G711.codec(name), all = Buffer.from([...Array(256).keys()]);
    const back = c.encode(c.decode(all));
    // µ-law has two zeros (0x7F, 0xFF); both decode to 0 and come back as one.
    const diff = [...all].filter((o, i) => back[i] !== o && !(name === 'PCMU' && (o === 0x7f || o === 0xff)));
    ok(!diff.length, `${name}: every codeword's level encodes to that codeword`, diff.slice(0, 5).join(','));
  }

  const said = []; let dialled = null, hung = false, sipOk = false;
  const m = new Menu({ brand: 'Test', boards: () => Array.from({ length: 23 }, (_, i) => ({ name: `Board ${i + 1}`, host: `b${i + 1}.example`, port: 23 })),
    send: (t) => said.push(t), dial: (d) => { dialled = d; }, hangup: () => { hung = true; }, sipDials: () => sipOk });
  m.show('CONNECT 2400');
  ok(said.join('').split('\r\n').every((l) => l.length <= 40), 'menu: no line wider than 40 columns');
  m.feed(Buffer.from('N\r\n'));
  ok(said.join('').includes('Board 11') && said.join('').includes('Page 2/3'), 'menu: N pages forward');
  m.feed(Buffer.from('/board 2\r'));
  ok(/Page 1\/1/.test(said[said.length - 1]) && said[said.length - 1].includes('Board 23'), 'menu: /text filters the list');
  m.feed(Buffer.from('/\r12\r'));
  ok(dialled === 'b12.example:23', 'menu: a number dials that board', dialled);
  dialled = null; m.show();
  m.feed(Buffer.from('bbs.example.org:2323\r'));
  ok(dialled === 'bbs.example.org:2323', 'menu: a typed host:port dials it');
  dialled = null; m.show();
  m.feed(Buffer.from('sip:1@h.example;user=a;pass=b\r'));
  ok(dialled === null, 'menu: a sip: string is refused while SIP dials are off');
  sipOk = true; m.feed(Buffer.from('sip:1@h.example;user=a;pass=b\r'));
  ok(dialled === 'sip:1@h.example;user=a;pass=b', 'menu: and dialled when they are on');
  m.show(); m.feed(Buffer.from('xq\b\b\bQ\r'));
  ok(hung, 'menu: backspace edits the line; Q hangs up');
}

function jbSim({ ppm = 0, jitterMs = 0, loss = 0, secs = 120, outage = null, jumpAt = null, stall = null }) {
  const { JitterBuffer } = require('../../lib/sip/JitterBuffer');
  let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const jb = new JitterBuffer({ depthMs: 60 });
  const evs = []; let ts = 5000, lost = 0;
  for (let t = 0; t < secs * 1000; t += 20 / (1 + ppm * 1e-6)) {
    if (jumpAt !== null && t >= jumpAt && ts < 1e8) ts = 1e8;            // a new stream
    const o = Buffer.alloc(160); for (let i = 0; i < 160; i++) o[i] = (ts + i) % 251;
    const dropped = rnd() < loss || (outage && t >= outage[0] && t < outage[1]);
    if (dropped) lost++; else evs.push([t + 40 + rnd() * jitterMs, ts, o]);
    ts += 160;
  }
  evs.sort((a, b) => a[0] - b[0]);
  let e = 0, credit = 0, base = null, wrong = 0, firstAt = null, primes = 0, lateGaps = 0;
  for (let t = 0; t < secs * 1000; t += 5) {
    // A host stall: nothing runs for its length, then the tick's catch-up comes
    // BEFORE the packets that queued meanwhile (the order a timer can take).
    const stalled = stall && t >= stall[0] && t < stall[0] + stall[1];
    if (stalled) { credit += 40 * jb.rate; continue; }
    if (!(stall && t === stall[0] + stall[1])) while (e < evs.length && evs[e][0] <= t) { jb.push(evs[e][1], evs[e][2]); e++; }
    credit += 40 * jb.rate;
    while (credit >= 160) {
      credit -= 160;
      const b = jb.pull();
      if (b.waiting) continue;
      if (firstAt === null) firstAt = t;
      if (b.gap && t > secs * 500) lateGaps++;
      if (jb.stats.reprimes !== primes) { primes = jb.stats.reprimes; base = null; }   // in step again from here
      const v = b.octets[0];
      if (b.gap === 0) { if (base === null || jb.stats.resyncs) base = { v, n: 0 }; for (let i = 0; i < 160; i++) if (b.octets[i] !== (base.v + base.n * 160 + i) % 251 && !jb.stats.resyncs) wrong++; }
      if (base) base.n++;
    }
  }
  return { st: jb.stats, ppm: jb.ppm, lost, wrong, firstAt, lateGaps };
}

function jitterUnits() {
  console.log('1b. jitter buffer');
  let r = jbSim({});
  ok(r.st.gaps === 0 && r.wrong === 0 && r.st.slips === 0, 'a clean line: every sample in order, no gaps, no slips');
  ok(r.firstAt >= 60 && r.firstAt <= 120, `playout starts once the depth is reached (${r.firstAt} ms after the first packet's 40 ms flight)`);
  for (const ppm of [400, -400]) {
    r = jbSim({ ppm, secs: 600 });
    ok(r.st.slips === 0 && r.wrong === 0 && r.st.maxDepth <= 800 && r.st.minDepth >= 160,
       `far clock ${ppm} ppm: no slips, aligned, depth ${r.st.minDepth / 8}..${r.st.maxDepth / 8} ms`);
    ok(Math.abs(r.ppm - ppm) < 30, `and the far clock read after 10 minutes (${r.ppm.toFixed(0)} ppm)`);
  }
  r = jbSim({ ppm: 100, jitterMs: 40, loss: 0.01, secs: 300 });
  ok(r.st.late === 0 && r.st.slips === 0 && r.wrong === 0, `40 ms jitter (reordering), 1 % loss, 100 ppm: nothing late, no slips, aligned (${r.st.gaps} gaps for ${r.lost} lost)`);
  ok(Math.abs(r.st.gaps - r.lost) <= 2, 'and every gap is a lost packet');
  ok(Math.abs(r.ppm - 100) < 40, `the far clock read through the jitter (${r.ppm.toFixed(0)} ppm)`);
  r = jbSim({ outage: [30000, 30500] });
  ok(r.st.slips === 0 && r.wrong === 0 && r.st.gaps >= 25, `a 500 ms outage is played as silence and the stream resumes in step (${r.st.gaps} gaps)`);
  r = jbSim({ stall: [20000, 400], ppm: 80, secs: 120 });
  ok(r.st.reprimes === 1 && r.lateGaps === 0 && r.wrong === 0 && Math.abs(r.ppm - 80) < 60,
     `a 400 ms host stall, its catch-up before its packets: one reprime, then in step with no gaps (${r.st.gaps} gaps, ${r.st.late} late, far clock ${r.ppm.toFixed(0)} ppm)`);
  r = jbSim({ outage: [30000, 30500] });
  ok(r.st.reprimes === 0, 'an outage is not a reprime');
  r = jbSim({ jumpAt: 20000, secs: 60 });
  ok(r.st.resyncs === 1, 'a new stream (a timestamp jump of seconds) is followed, once');
}

/** 1c. lib/sip/netsim.js, on real timers: each path's arrival order and delay. */
async function netsimUnits() {
  console.log('1c. simulated internet');
  const { parseSimSpec } = require('../../lib/site');
  const netsim = require('../../lib/sip/netsim');
  const run = async (spec, n = 150) => {
    const p = netsim.paths(spec).rx, got = [], t0 = [];
    for (let i = 0; i < n; i++) {
      t0[i] = performance.now();
      p.send(() => got.push({ i, ms: performance.now() - t0[i] }));
      await sleep(5);
    }
    await sleep(spec.delayMs + spec.jitterMs + 100);
    let inversions = 0;
    for (let k = 1; k < got.length; k++) if (got[k].i < got[k - 1].i) inversions++;
    return { got, inversions, min: Math.min(...got.map((g) => g.ms)), lost: p.lost };
  };
  const spec = parseSimSpec('delay=30 jitter=40');
  ok(spec && spec.reorder === 0 && spec.dir === 'both', 'jitter keeps order unless reorder=1');
  let r = await run(spec);
  ok(r.got.length === 150 && r.inversions === 0 && r.min >= 29, `in order: all 150 arrived, none overtaken, none early (first after ${r.min.toFixed(0)} ms)`);
  r = await run(parseSimSpec('delay=30 jitter=40 reorder=1'));
  ok(r.inversions > 10, `reorder=1: packets overtake (${r.inversions} of 150)`);
  r = await run(parseSimSpec('delay=10 loss=20'), 300);
  ok(r.lost > 30 && r.lost < 90 && r.got.length === 300 - r.lost, `loss=20: ${r.lost} of 300 lost, the rest delivered`);
  r = await run(parseSimSpec('delay=10 loss=20 burst=4'), 300);
  const holes = (() => { let h = 0, prev = -1; for (const g of r.got) { if (g.i !== prev + 1) h++; prev = g.i; } return h; })();
  ok(r.lost > 30 && r.lost < 90 && holes * 3 < r.lost, `burst=4: ${r.lost} of 300 lost in ${holes} holes`);
  const one = netsim.paths(parseSimSpec('delay=10 dir=rx'));
  ok(one.rx && !one.tx && !parseSimSpec('dir=up') && !parseSimSpec('reorder=2') && !parseSimSpec('burst=1.5'), 'dir=rx simulates one direction; bad values refused');

  // §1d. The page's speed menu and AT+MS on a SIP dial (ModemLeg.callOffer, item 6b):
  // the choice is the modem's highest; with V.8, the lower ones too.
  const { callOffer } = require('../../lib/sip/ModemLeg');
  const P_ = (p, o) => callOffer(p, o).protocols.join(' ');
  ok(P_('V90') === 'V90 V34 V32bis V32 V22bis V22 V23 V21' && P_('V34') === 'V34 V32bis V32 V22bis V22 V23 V21' &&
     P_('V32bis') === 'V32bis V32 V22bis V22 V23 V21', 'with V.8: the choice and every modulation below it', P_('V34'));
  ok(P_('V34', { minBps: 9600 }) === 'V34 V32bis V32' && callOffer('V34', { maxBps: 9600 }).v34Rate === 9600 &&
     callOffer('V34').v34Rate === 33600, 'AT+MS=V34,1,9600,<max>: nothing below 9600; <max> caps V.34');
  ok(P_('V32bis', { v8: false }) === 'V32bis' && callOffer('V32bis', { v8: false }).v8 === false,
     'automode 0: the choice alone, without V.8');
  ok(callOffer('V34', { v8: false }).v8 === true && callOffer('Bell103').v8 === false && P_('Bell103') === 'Bell103' && P_('V23') === 'V23 V21',
     'V.34 and V.90 keep V.8; Bell 103 never has it');
  ok(callOffer('V32bis', { v42: false }).v42 === false && callOffer('V32bis').v42 === true, 'V.42 as the dial says');
  ok(callOffer('direct') === null && callOffer(undefined) === null, 'Telnet (max speed) or nothing: the whole list');
}

// ─── 1b. REGISTER ───────────────────────────────────────────────────────────

/** A registrar: 401 with a nonce, then 200 only for a digest made with `pass`. */
async function registrar(pass) {
  const crypto = require('crypto'), md5 = (x) => crypto.createHash('md5').update(x).digest('hex');
  const sock = dgram.createSocket('udp4'), seen = [];
  sock.on('message', (m, rinfo) => {
    const t = m.toString('latin1');
    if (!t.startsWith('REGISTER')) return;
    const h = (n) => { const x = new RegExp(`^${n}:\\s*(.*)$`, 'im').exec(t); return x ? x[1].trim() : ''; };
    const auth = h('Authorization'), expires = +h('Expires');
    const reply = (code, reason, extra = '') => sock.send(`SIP/2.0 ${code} ${reason}\r\nVia: ${h('Via')};received=198.51.100.9;rport=40000\r\nFrom: ${h('From')}\r\n` +
      `To: ${h('To')};tag=r1\r\nCall-ID: ${h('Call-ID')}\r\nCSeq: ${h('CSeq')}\r\n${extra}Content-Length: 0\r\n\r\n`, rinfo.port, rinfo.address);
    let good = false;
    if (auth) {
      const f = {}; auth.replace(/(\w+)="?([^",]*)"?/g, (_, k, v) => { f[k] = v; });
      const want = md5(`${md5(`${f.username}:t:${pass}`)}:n1:${f.nc}:${f.cnonce}:auth:${md5(`REGISTER:${f.uri}`)}`);
      good = f.response === want;
    }
    seen.push({ contact: h('Contact'), expires, auth: !!auth, good });
    if (!auth) return reply(401, 'Unauthorized', 'WWW-Authenticate: Digest realm="t", nonce="n1", algorithm=MD5, qop="auth"\r\n');
    if (!good) return reply(403, 'Forbidden');
    reply(200, 'OK', `Contact: ${h('Contact')};expires=${expires ? 120 : 0}\r\n`);
  });
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  return { port: sock.address().port, seen, close: () => sock.close() };
}

async function registerUnits() {
  console.log('1b. REGISTER');
  const { SipStack } = require('../../lib/sip/SipStack');
  const { Registration } = require('../../lib/sip/register');
  const stack = new SipStack({ host: '127.0.0.1', port: 0, publicHost: () => '127.0.0.1' });
  await stack.start();
  const svc = { stack, allowed: () => true, withDeadline: (p) => p, log: () => {}, publicHostSet: () => false };
  const run = async (pass) => {
    const reg = await registrar('right-pass');
    const r = new Registration(svc, 'acct', { server: '127.0.0.1', port: reg.port, user: 'alice', pass });
    await r.start();
    await until(() => r.state !== 'idle', 4000);
    return { r, reg };
  };
  {
    const { r, reg } = await run('right-pass');
    const ok200 = reg.seen.filter((x) => x.good && x.expires > 0);
    ok(r.state === 'registered' && r.expires === 120, `registered after the challenge, for the registrar's 120 s (${r.state} ${r.expires})`);
    ok(ok200.length >= 2 && /@127\.0\.0\.1:/.test(ok200[0].contact) && /@198\.51\.100\.9:40000/.test(ok200[ok200.length - 1].contact),
       'then registered again with the address the registrar sees (NAT)', ok200.map((x) => x.contact).join(' | '));
    await r.stop();
    const last = reg.seen[reg.seen.length - 1];
    ok(last && last.expires === 0 && last.good, 'stop unregisters: Expires 0, with the login');
    reg.close();
  }
  {
    const { r, reg } = await run('wrong-pass');
    ok(r.state === 'failed' && !reg.seen.some((x) => x.good), 'NEGATIVE CONTROL: a wrong password is refused and never registers', r.state);
    await r.stop(); reg.close();
  }
  await stack.stop();
}

// ─── 2. Through server.js ───────────────────────────────────────────────────

class FakeWSS extends EventEmitter {}
let wss = null;
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'ws') return { WebSocketServer: class extends FakeWSS { constructor() { super(); wss = this; } } };
  return origLoad.call(this, request, ...rest);
};
if (!process.argv.includes('--allow-private-ips=127.0.0.0/8')) process.argv.push('--allow-private-ips=127.0.0.0/8');
process.env.BBSLIST_UPDATE = '0';
process.env.PORT = String(21000 + (process.pid % 9000));

class FakeWS extends EventEmitter {
  constructor() { super(); this.OPEN = 1; this.readyState = 1; this.json = []; this.bytes = []; }
  send(d) { if (typeof d === 'string') this.json.push(JSON.parse(d)); else this.bytes.push(Buffer.from(d)); }
  close() { this.readyState = 3; }
  pause() {} resume() {}
  text() { return Buffer.concat(this.bytes).toString('latin1'); }
}

const PASSWORD = 'Zq9-not-a-real-password';
const logDir = require('../../lib/log').logDir();
const logStart = {};
if (fs.existsSync(logDir)) for (const f of fs.readdirSync(logDir)) logStart[f] = fs.statSync(path.join(logDir, f)).size;
const overrides = {};
const extraCurated = [];

async function viaServer() {
  // A telnet board that banners, echoes what it is sent, and hangs up on BYE.
  const atBoard = [];
  const bbs = net.createServer((s) => {
    s.write('Mock telnet board\r\n');
    s.on('data', (b) => { atBoard.push(...b); if (b.includes('BYE')) s.end(); else s.write(b); });
  });
  await new Promise((r) => bbs.listen(0, '127.0.0.1', r));

  const site = require('../../lib/site'), bbslist = require('../../lib/bbslist');
  const realCfg = site.config;
  site.config = () => ({ ...realCfg(), sipEnabled: true, sipBind: '127.0.0.1:0', sipRtpPorts: '30000-30099',
                          sipDialMinIntervalSeconds: 0, ...overrides });
  bbslist.directory = () => ({ curated: [{ name: 'Mock Board', host: '127.0.0.1', port: bbs.address().port }, ...extraCurated],
                               guide: [], guideFile: null, guideFetched: null, guideSource: '' });
  require('../../server.js');
  const sip = require('../../lib/sip');
  await until(() => sip.port > 0, 3000);
  ok(sip.port > 0, `server.js started SIP (port ${sip.port})`);

  const { SipStack } = require('../../lib/sip/SipStack');
  const { Rtp } = require('../../lib/sip/Rtp');
  const { ModemLeg } = require('../../lib/sip/ModemLeg');
  const sdp = require('../../lib/sip/sdp');
  const peer = new SipStack({ host: '127.0.0.1', port: 0, publicHost: () => '127.0.0.1' });
  await peer.start();

  /** A caller: a host-clocked modem behind a SIP UAC, as an ATA and its modem are. */
  async function caller(o = {}) {
    const rtp = new Rtp({ codec: 'PCMU' }); await rtp.open(31000, 31999, '127.0.0.1');
    const c = { rtp, got: [], state: 'calling', leg: null };
    c.call = peer.invite({ requestUri: `sip:modem@127.0.0.1:${sip.port}`, from: { user: 'caller', domain: '127.0.0.1' },
                           hop: { addr: '127.0.0.1', port: sip.port, transport: o.tcp ? 'tcp' : 'udp' }, sdp: (a) => sdp.offer(a, rtp.port) });
    c.call.on('failed', (code) => { c.state = `failed ${code}`; });
    c.call.on('ended', (why) => { c.ended = why; rtp.close(); if (c.leg) c.leg.end(why); });
    c.call.on('answered', (ans) => {
      const p = sdp.pick(ans); rtp.setRemote(p.addr, p.port); c.state = 'answered';
      c.leg = new ModemLeg('originate', rtp, { clock: 'host' });
      c.leg.on('connected', (info) => { c.info = info; c.state = 'connected'; });
      c.leg.on('data', (b) => c.got.push(...b));
      c.leg.start();
    });
    c.text = () => Buffer.from(c.got).toString('latin1');
    c.type = (s) => c.leg.write(Buffer.from(s, 'latin1'));
    return c;
  }

  console.log('2a. an inbound caller reaches a telnet board through the menu');
  const A = await caller();
  ok(await until(() => A.state === 'connected', 40000), `the caller's modem connected (${A.info ? A.info.protocol + ' ' + Math.floor(A.info.bps) : A.state})`);
  ok(await until(() => A.text().includes('Mock Board'), 15000), 'the menu lists the directory');

  console.log('2b. limits and scanners');
  const B = await caller();
  ok(await until(() => /failed 486/.test(B.state), 5000), 'a second call from the same source is refused busy', B.state);
  const optionsReply = async (ua) => {
    const s = dgram.createSocket('udp4'); let got = null;
    s.on('message', (m) => { got = m.toString().split('\r\n')[0]; });
    await new Promise((r) => s.bind(0, '127.0.0.1', r));
    const p = s.address().port;
    s.send(`OPTIONS sip:x@127.0.0.1 SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1:${p};branch=z9hG4bK${Date.now()}\r\nFrom: <sip:a@b>;tag=1\r\nTo: <sip:x@127.0.0.1>\r\n` +
           `Call-ID: o${Math.random()}\r\nCSeq: 1 OPTIONS\r\nUser-Agent: ${ua}\r\nContent-Length: 0\r\n\r\n`, sip.port, '127.0.0.1');
    await sleep(600); s.close(); return got;
  };
  ok((await optionsReply('Linksys/SPA2102-5.2.13')) === 'SIP/2.0 200 OK', 'OPTIONS from an ATA: 200');
  ok((await optionsReply('friendly-scanner')) === null, 'OPTIONS from a scanner: no answer at all');

  console.log('2a (cont.)');
  A.type('1\r');
  ok(await until(() => A.text().includes('Mock telnet board'), 15000), "the board's banner reached the caller's modem");
  A.got.length = 0;
  A.type('HELLO \xff THERE\r');
  ok(await until(() => A.text().includes('HELLO \xff THERE'), 10000), 'typed text went to the board and its echo came back');
  ok(Buffer.from(atBoard).includes(Buffer.from([0xff, 0xff])), 'a 0xFF from the caller reached the telnet board doubled (IAC-escaped)');
  A.got.length = 0;
  A.type('BYE\r');
  ok(await until(() => A.text().includes('NO CARRIER') && A.text().includes('pick a board'), 15000), 'the board hanging up: NO CARRIER, then the menu again');
  A.type('Q\r');
  ok(await until(() => !!A.ended, 10000), `Q hangs the call up (${A.ended})`);

  console.log('2c. a web caller dials a SIP board with an account');
  overrides.sipUserDials = true;
  const board = { atBoard: [], challenged: 0, authOk: false, bye: false };
  const boardStack = new SipStack({ host: '127.0.0.1', port: 0, publicHost: () => '127.0.0.1' });
  await boardStack.start();
  const CH = 'Digest realm="board.test", nonce="n0nce", qop="auth", algorithm=MD5';
  boardStack.on('invite', async (sc) => {
    const auth = sc.invite.getHeader('authorization');
    if (!auth) { board.challenged++; return sc.reject(401, 'Unauthorized', { 'WWW-Authenticate': CH }); }
    const cn = (/cnonce="([^"]+)"/.exec(auth) || [])[1];
    board.authOk = (/response="([^"]+)"/.exec(auth) || [])[1] ===
      (/response="([^"]+)"/.exec(digest.authorize(digest.parseChallenge(CH), { method: 'INVITE', uri: sc.requestUri, user: 'acct', pass: PASSWORD, cnonce: cn })) || [])[1];
    if (!board.authOk) return sc.reject(403, 'Forbidden');
    board.from = sc.from.uri;
    const p = sdp.pick(sc.offer);
    const rtp = new Rtp({ codec: p.codec }); await rtp.open(32000, 32999, '127.0.0.1'); rtp.setRemote(p.addr, p.port);
    sc.answer(sdp.answer('127.0.0.1', rtp.port, p.codec));
    board.sent = []; board.heard = [];
    rtp.on('sent', (o) => board.sent.push(Buffer.from(o)));
    rtp.on('audio', (f, o) => board.heard.push(Buffer.from(o)));
    sc.on('ack', () => {
      const leg = board.leg = new ModemLeg('answer', rtp, { clock: 'host' });
      leg.on('connected', (i) => { board.info = i; leg.write(Buffer.from('SIP BOARD BANNER\r\n')); });
      leg.on('data', (b) => board.atBoard.push(...b));
      leg.start();
    });
    sc.on('ended', (why) => { board.bye = why; rtp.close(); if (board.leg) board.leg.end(why); });
  });
  const W = new FakeWS();
  wss.emit('connection', W, { socket: { remoteAddress: '198.51.100.7' }, headers: {} });
  const dialString = `sip:board@127.0.0.1:${boardStack.port};user=acct;pass=${PASSWORD};domain=board.test`;
  // The page's speed menu says V.32bis; the board answers with everything (item 6b).
  W.emit('message', Buffer.from(JSON.stringify({ type: 'dial', host: dialString, link: 'data', protocol: 'V32bis' })), false);
  ok(await until(() => W.json.some((m) => m.type === 'connected'), 45000), 'the web caller got CONNECT',
     JSON.stringify(W.json.slice(-3)));
  ok(board.challenged === 1 && board.authOk, "the board's 401 was answered with the right digest");
  ok(board.from === 'sip:acct@board.test', 'From is the account at its domain', board.from);
  const con = W.json.find((m) => m.type === 'connected') || {};
  await until(() => board.info, 15000);      // each end's V.42 detection ends on its own time
  ok(con.data === true && con.protocol === (board.info && board.info.protocol), `connected names the modems' protocol (${con.protocol} ${con.bps})`);
  ok(con.protocol === 'V32bis', `the page's menu decided our calling modem's offer: ${con.protocol}, not the board's best`);
  ok(await until(() => W.text().includes('SIP BOARD BANNER'), 10000), "the board's bytes reached the web caller");
  W.emit('message', Buffer.from([0x41, 0xff, 0xfb, 0x01, 0x42]), true);
  ok(await until(() => Buffer.from(board.atBoard).includes(Buffer.from([0x41, 0xff, 0xfb, 0x01, 0x42])), 10000),
     "the web caller's bytes reached the board exactly: no telnet escaping on a modem", Buffer.from(board.atBoard).toString('hex'));
  W.emit('close');
  ok(await until(() => !!board.bye, 10000), `closing the page hangs the SIP call up (${board.bye})`);

  console.log('2c2. the call\'s audio to the web caller, until CONNECT');
  // Asked for, every binary frame down is tagged: 0 payload, 1 the far end's G.711
  // (what the board sent), 2 ours (what the board heard). Compared with the board's
  // own RTP, so a wrong direction or a resampled stream cannot pass.
  board.bye = false;
  const Au = new FakeWS();
  wss.emit('connection', Au, { socket: { remoteAddress: '198.51.100.17' }, headers: {} });
  Au.emit('message', Buffer.from(JSON.stringify({ type: 'dial', host: dialString, link: 'data', protocol: 'V32bis', audio: 'connect' })), false);
  ok(await until(() => Au.json.some((m) => m.type === 'connected'), 45000), 'connected with the audio asked for');
  const atConnect = Au.bytes.length;
  ok(await until(() => Buffer.concat(Au.bytes.filter((f) => f[0] === 0).map((f) => f.subarray(1))).toString('latin1').includes('SIP BOARD BANNER'), 10000),
     'payload frames carry tag 0, and the banner in them');
  const law = Au.json.find((m) => m.type === 'sipAudio');
  ok(law && law.law === 'PCMU', `the law is named (${law && law.law})`);
  const stream = (tag, frames) => Buffer.concat(frames.filter((f) => f[0] === tag).map((f) => f.subarray(1)));
  const far = stream(1, Au.bytes.slice(0, atConnect)), ours = stream(2, Au.bytes.slice(0, atConnect));
  ok(far.length > 8000 * 3 && ours.length > 8000 * 3, `both directions before CONNECT (${(far.length / 8000).toFixed(1)} s far, ${(ours.length / 8000).toFixed(1)} s ours)`);
  const sent = Buffer.concat(board.sent), heard = Buffer.concat(board.heard);
  ok(sent.indexOf(far.subarray(8000, 16000)) >= 0, "tag 1 is the board's own transmit, octet for octet");
  ok(heard.indexOf(ours.subarray(8000, 16000)) >= 0, 'tag 2 is what the board heard from our modem, octet for octet');
  ok(sent.indexOf(ours.subarray(8000, 16000)) < 0, 'and the two are not the same stream (the control on the comparison)');
  await new Promise((r) => setTimeout(r, 1500));
  ok(!Au.bytes.slice(atConnect).some((f) => f[0] !== 0), 'no audio frame once the board connected (a speaker off at carrier)');
  Au.emit('close');
  await until(() => !!board.bye, 10000);

  console.log('2d. refusals');
  const refused = async (host, link, why) => {
    const w = new FakeWS();
    wss.emit('connection', w, { socket: { remoteAddress: '198.51.100.8' }, headers: {} });
    w.emit('message', Buffer.from(JSON.stringify({ type: 'dial', host, link })), false);
    ok(await until(() => w.json.some((m) => m.type === 'busy'), 3000), why);
    w.emit('close');
  };
  await refused('sip:1@127.0.0.1;colour=red', 'data', 'a malformed dial string is answered busy');
  await refused(`sip:board@127.0.0.1:${boardStack.port}`, 'direct', 'a SIP dial that is not on a data link is answered busy');
  overrides.sipUserDials = false;
  await refused(`sip:board@127.0.0.1:${boardStack.port}`, 'data', 'with sipUserDials off, a SIP dial is answered busy');

  console.log('2f. a wrong password, then the lockout');
  overrides.sipUserDials = true;
  overrides.sipAuthFailuresPerHour = 1;
  const invitesBefore = () => board.challenged;
  const tryDial = async (pw) => {
    const w = new FakeWS();
    wss.emit('connection', w, { socket: { remoteAddress: '198.51.100.9' }, headers: {} });
    w.emit('message', Buffer.from(JSON.stringify({ type: 'dial', host: `sip:board@127.0.0.1:${boardStack.port};user=acct;pass=${pw}`, link: 'data' })), false);
    const busy = await until(() => w.json.some((m) => m.type === 'busy'), 10000);
    w.emit('close');
    return busy;
  };
  const before = invitesBefore();
  ok(await tryDial('wrong-' + PASSWORD), 'a wrong password: the board refuses, the caller hears busy');
  ok(invitesBefore() === before + 1, 'the board was asked once');
  ok(await tryDial(PASSWORD), 'past sipAuthFailuresPerHour, a dial with a password to that server is refused');
  ok(invitesBefore() === before + 1, 'without contacting it');
  delete overrides.sipAuthFailuresPerHour;

  console.log('2g. an inbound caller dials a SIP board from the menu');
  board.bye = false; board.atBoard.length = 0;
  const C = await caller();
  ok(await until(() => C.state === 'connected' && C.text().includes('pick a board'), 40000), 'connected, with the menu');
  C.type(`sip:board@127.0.0.1:${boardStack.port};user=acct;pass=${PASSWORD};domain=board.test\r`);
  ok(await until(() => C.text().includes('SIP BOARD BANNER'), 45000), "the SIP board's banner reached the inbound caller (two modems on our side)");
  C.got.length = 0;
  C.type('RELAYED\r');
  ok(await until(() => Buffer.from(board.atBoard).toString('latin1').includes('RELAYED'), 10000), "the caller's typing reached the board");
  C.call.hangup();
  ok(await until(() => !!board.bye, 10000), `the caller hanging up hangs the board up (${board.bye})`);

  console.log('2i. saved accounts: listed boards only, and their limits');
  const ACCT = `t${process.pid}`, ACCT2 = `c${process.pid}`;
  overrides.sipUserDials = false;
  overrides.sipAccounts = {
    [ACCT]: { server: '127.0.0.1', port: boardStack.port, user: 'acct', pass: PASSWORD, domain: 'board.test', toll: true,
              maxCallMinutes: 30, minutesPerDay: 600, perSourceCallsPerDay: 1, perSourceMinutesPerDay: 60, perBoardCallsPerDay: 2, perBoardMinutesPerDay: 60 },
    [ACCT2]: { server: '127.0.0.1', port: boardStack.port, user: 'acct', pass: PASSWORD, domain: 'board.test', maxCallMinutes: 0.5 },  // 30 s: the same cap, past the ~15 s training
  };
  const LISTED = `sip:board;account=${ACCT}`, LISTED2 = `sip:board@127.0.0.1:${boardStack.port};account=${ACCT2}`;
  extraCurated.push({ name: 'Toll Board', host: LISTED, port: 'sip' }, { name: 'Capped Board', host: LISTED2, port: 'sip' });
  const webDial = (src, host) => {
    const w = new FakeWS();
    wss.emit('connection', w, { socket: { remoteAddress: src }, headers: {} });
    w.emit('message', Buffer.from(JSON.stringify({ type: 'dial', host, link: 'data', protocol: 'V32bis' })), false);
    return w;
  };
  const errText = (w) => w.json.filter((m) => m.type === 'status' && m.level === 'error').map((m) => m.text).join('|');
  let asked = board.challenged;
  let w = webDial('198.51.100.30', `sip:other;account=${ACCT}`);
  ok(await until(() => w.json.some((m) => m.type === 'busy'), 3000) && board.challenged === asked,
     'a saved account on a board the directory does not list: refused, the board never asked');
  w.emit('close');
  board.bye = false; board.from = null;
  const w1 = webDial('198.51.100.31', LISTED);
  ok(await until(() => w1.json.some((m) => m.type === 'connected'), 45000) && board.authOk && board.from === 'sip:acct@board.test',
     'the listed board: dialled with SIP user dials off, logged in with the saved account', `${board.from} ${errText(w1)}`);
  w1.emit('close');
  await until(() => !!board.bye, 10000);
  const ledgerFile = path.join(logDir, 'sipAccounts.json');
  const ledgerOf = () => { try { return JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).filter((e) => e.acct === ACCT); } catch (_) { return []; } };
  ok(ledgerOf().length === 1 && ledgerOf()[0].ms > 1000 && ledgerOf()[0].src === '198.51.100.31', 'the call is kept on disk, with its minutes', JSON.stringify(ledgerOf()));
  require('../../lib/sip/accounts')._reset();          // as after a restart: read back from disk
  asked = board.challenged;
  w = webDial('198.51.100.31', LISTED);
  ok(await until(() => w.json.some((m) => m.type === 'busy'), 3000) && /calls for today/.test(errText(w)) && board.challenged === asked,
     'the same caller again, after a restart: over its calls for the day, told why, the board never asked', errText(w));
  w.emit('close');
  board.bye = false;
  const I = await caller();
  ok(await until(() => I.state === 'connected' && I.text().includes('Toll Board'), 40000), 'an inbound caller is offered the listed board');
  I.type('2\r');
  ok(await until(() => I.text().includes('SIP BOARD BANNER'), 45000), 'and reaches it through the saved account');
  I.call.hangup();
  await until(() => !!board.bye, 10000);
  asked = board.challenged;
  w = webDial('198.51.100.32', LISTED);
  ok(await until(() => w.json.some((m) => m.type === 'busy'), 3000) && /this board's calls/.test(errText(w)) && board.challenged === asked,
     'a third caller: over the board\'s calls for the day', errText(w));
  w.emit('close');
  board.bye = false;
  const wc = webDial('198.51.100.33', LISTED2);
  ok(await until(() => wc.json.some((m) => m.type === 'connected'), 45000), 'an account with a 30 s limit: connected');
  ok(await until(() => !!board.bye, 75000) && /time limit/.test(errText(wc)), `hung up at the limit, and told why (${board.bye})`, errText(wc));
  wc.emit('close');
  // The spam and spend limits, on the ledger directly: lines at once, one caller's
  // share of them, attempts an hour (answered or not), and the line's minutes a day.
  const acc = require('../../lib/sip/accounts');
  const U = `u${process.pid}`, TL = `l${process.pid}`;
  overrides.sipAccounts = { [U]: { server: 'h.example', maxConcurrent: 2, perSourceConcurrent: 1, perSourceCallsPerHour: 3 },
                            [TL]: { server: 'h.example', toll: true, maxCallMinutes: 30, minutesPerDay: 2, perSourceMinutesPerDay: 60, perBoardMinutesPerDay: 60 } };
  const t1 = acc.admit(U, 's1', 'b'), t2 = acc.admit(U, 's1', 'b'), t3 = acc.admit(U, 's2', 'b'), t4 = acc.admit(U, 's3', 'b');
  ok(!t1.why && t1.capMs === Infinity && /already have a call/.test(t2.why) && !t3.why && /in use/.test(t4.why),
     'untolled: no time limit; one call at once per caller, two on the line', [t2.why, t3.why, t4.why].join(' | '));
  t1.end(); t3.end();
  acc.admit(U, 's1', 'b').end(); acc.admit(U, 's1', 'b').end();
  ok(/this hour/.test(acc.admit(U, 's1', 'b').why || '') && !acc.admit(U, 's4', 'b').why,
     'a caller\'s fourth attempt in an hour is refused though none was answered; another caller is not');
  const k1 = acc.admit(TL, 'x', 'b1'), k2 = acc.admit(TL, 'y', 'b2');
  ok(!k1.why && k1.capMs === 120000 && /this line's minutes/.test(k2.why || ''),
     "toll: the line's minutes a day cap the first call and hold them against a second caller", `${k1.capMs} ${k2.why}`);
  k1.end();
  delete overrides.sipAccounts; extraCurated.length = 0;

  console.log('2h. sipSimulateInternet: an inbound call through a simulated internet');
  overrides.sipSimulateInternet = 'delay=40 jitter=10';
  const H = await caller();
  const tH = Date.now();
  ok(await until(() => H.state === 'connected' && H.text().includes('pick a board'), 45000), `connected through it, with the menu (${H.info ? H.info.protocol + ' ' + Math.floor(H.info.bps) : H.state})`);
  H.call.hangup();
  await until(() => !!H.ended, 5000);
  delete overrides.sipSimulateInternet;
  await sleep(300);

  console.log('2e. the password is in no log');
  await sleep(300);
  // Only what this run wrote: the files are the operator's and outlive it.
  const fresh = (f) => fs.readFileSync(path.join(logDir, f), 'latin1').slice(logStart[f] || 0);
  const hits = fs.readdirSync(logDir).filter((f) => fresh(f).includes(PASSWORD));
  ok(fs.readdirSync(logDir).some((f) => fresh(f).length > 0) && !hits.length, `nothing written to ${logDir} holds the password`, hits.join(', '));
  const logged = (t) => fs.readdirSync(logDir).some((f) => fresh(f).includes(t));
  ok(logged(`sip:board@127.0.0.1:${boardStack.port} `), "the board's address is what was logged");
  ok(!logged('user=acct'), 'and not the account');
  ok(logged('SIMULATED INTERNET on this call'), 'a simulated call says so in the log');
  ok(logged('reason=sip-time-limit'), "a call cut at its account's time limit ends with that reason");
}

(async () => {
  units();
  jitterUnits();
  await netsimUnits();
  await registerUnits();
  try { await viaServer(); } catch (e) { fail++; console.log(`  FAIL threw: ${e.stack}`); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
