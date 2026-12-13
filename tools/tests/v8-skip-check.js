'use strict';
// A web call with V.8 off (config.modem.native.enableV8 = false) and/or V.42 off
// (errorControl.enabled = false), as config/site.json's webSkipV8Protocols and
// webSkipV42Protocols ask for. Two whole ModemDSPs wired audio to audio with
// dsptest2's jitter, each call in its own cold child process.
//
// Asserted per protocol: both ends connect, banner and echo exact, the two ends
// up within a second of each other; with V.8 off no V.8 signal (CI, CM, JM, CJ,
// ANSam) is ever reported by either end, and the answer modem's first signal is
// V.25's plain ANS (V.32 and V.32bis send their own); V.42 runs or
// not exactly as configured. V.34 and V.90 with V.8 "off" still negotiate
// through it: their start-up begins with V.8, and the switch must not lose it.
// And V.8 left ON still runs V.8. The negative control for "up together" is
// V.23 without its caller's wait for mark: it calls the link up on the answer
// tone, about 4.5 s before the answerer.
//
// Automode: a calling modem offering V.34 and below with V.8 (a SIP dial from the
// menu) against an answerer without V.8 hears plain ANS, sends no CM, and starts
// what follows ANS. Its control has the listener hear nothing: it then starts the
// list's last entry, and against V.32bis does not connect. And the answerer's: ours
// offering everything with V.8 hears a caller without it during ANSam (AA, or a
// V.21, Bell 103 or V.23 mark) and starts that; deaf, a V.32bis caller fails. A
// V.23 caller silent until our answer tone has ended (a real Conexant's) is heard
// out past V.8's timeout, or, starting later still, found by the V.23 probe (an
// answerer offering V.34 and V.23 alone, which probes only V.23).
//
//   node tools/tests/v8-skip-check.js            every case
//   ONLY=V23,V32 node tools/tests/v8-skip-check.js
//
// About two minutes for every case; the cases run four at a time.

const { fork } = require('child_process');

const V8_SIGNALS = ['CI', 'CM', 'JM', 'CJ', 'ANSam'];

if (process.env.V8SKIP_CHILD) {
  const config = require('../../vendor/synthlink-config');
  const { ModemDSP } = require('../../vendor/src/dsp/ModemDSP');
  const { proto, v8, v42, secs, offer, deaf, ansOffer, mute, hangup } = JSON.parse(process.env.V8SKIP_CHILD);
  if (deaf) require('../../vendor/src/dsp/AutomodeListen').AutomodeListen.prototype.process = () => null;
  const nat = config.modem.native;
  const set = (list, v8_) => {
    nat.protocolPreference = list.slice(); nat.v8ModulationModes = list.slice();
    nat.enableV8 = v8_; nat.errorControl = { ...nat.errorControl, enabled: v42 };
  };
  set(offer || [proto], offer ? true : v8);
  const A = new ModemDSP('originate');
  A.start();                                  // the caller's settings are read here
  set(ansOffer || [proto], ansOffer ? true : v8);
  const B = new ModemDSP('answer');
  const jitter = (dst, f) => {
    let o = 0;
    while (o < f.length) { const n = 1 + Math.floor(Math.random() * 60); dst.receiveAudio(f.subarray(o, Math.min(f.length, o + n))); o += n; }
  };
  let sent = 0, dropped = false;
  A.on('audioOut', (f) => { sent += f.length; jitter(B, dropped || sent <= (mute || 0) * 8000 ? new Float32Array(f.length) : f); });
  B.on('audioOut', (f) => jitter(A, f));
  const sigs = { A: [], B: [] }, up = {};
  A.on('phase', (d) => sigs.A.push(d.signal));
  B.on('phase', (d) => sigs.B.push(d.signal));
  let rxA = '', rxB = '', typed = false;
  const typeWhenUp = () => {
    if (typed || !up.A || !up.B) return;
    typed = true;
    B.write(Buffer.from('BANNER from the board\r\n'));
    setTimeout(() => A.write(Buffer.from('hi there\r')), 800);
  };
  const t0 = Date.now();
  A.on('connected', (i) => { up.A = { ms: Date.now() - t0, protocol: i.protocol, ec: i.errorControl }; typeWhenUp(); });
  B.on('connected', (i) => { up.B = { ms: Date.now() - t0, protocol: i.protocol, ec: i.errorControl }; typeWhenUp(); });
  A.on('data', (d) => { rxA += d.toString('latin1'); });
  B.on('data', (d) => { rxB += d.toString('latin1'); });
  const gone = {};
  B.on('carrierLost', (e) => { if (!gone.why) gone.why = e.why, gone.lostMs = Date.now() - gone.at; });
  const done = () => {
    try { A.stop(); B.stop(); } catch (_) {}
    process.send({ sigs, up, rxA, rxB, gone });
    process.exit(0);
  };
  const iv = setInterval(() => {
    if (!(rxA.includes('BANNER from the board\r\n') && rxB.includes('hi there\r'))) return;
    clearInterval(iv);
    if (!hangup) { done(); return; }
    // The caller hangs up: 'release' as ATH does, 'drop' (the control) just goes quiet.
    gone.at = Date.now();
    const quiet = () => { dropped = true; gone.doneMs = Date.now() - gone.at; gone.ua = A._handshake.released; setTimeout(done, 4000); };
    if (hangup === 'release') A.hangup(quiet); else quiet();
  }, 100);
  setTimeout(done, secs * 1000);
  B.start();
  return;
}

let pass = 0, fail = 0;
function ok(cond, what, extra) {
  if (cond) { pass++; console.log(`  ok   ${what}`); }
  else { fail++; console.log(`  FAIL ${what}${extra ? `\n       ${extra}` : ''}`); }
}

function run(c) {
  return new Promise((resolve) => {
    const child = fork(__filename, [], { env: { ...process.env, V8SKIP_CHILD: JSON.stringify(c) }, silent: true });
    let res = null;
    child.on('message', (m) => { res = m; });
    child.on('exit', () => resolve(res));
  });
}

// [protocol, V.8, V.42, seconds]. V.42 off over pumps that would run it, on over
// those that would, and the first-signal expectation follows the protocol.
const CASES = [
  ['V21', false, false, 30], ['V22', false, false, 30], ['V22bis', false, false, 30],
  ['V23', false, false, 30], ['V32', false, false, 40], ['V32bis', false, false, 40],
  ['V22bis', false, true, 30], ['V32bis', true, false, 40],
  ['V34', false, true, 40], ['V90', false, true, 40],
  ['V22', true, true, 30], ['V23', true, false, 30],
];
const V42_PUMPS = ['V22', 'V22bis', 'V32', 'V32bis', 'V34', 'V90'];
const OWN_TONE = ['V32', 'V32bis'];
const V8_REQUIRED = ['V34', 'V90'];
// [answerer's protocol, what the caller should start, seconds]: V.8 off at the answerer.
const LADDER = ['V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21'];
const FULL = ['V90', 'V34', 'V32bis', 'V32', 'V22bis', 'V22', 'V23', 'V21', 'Bell103'];
// [caller's protocol without V.8, what our answerer should start, seconds].
const ANSWER = [['V32bis', 'V32bis', 40], ['V32', 'V32bis', 40], ['V23', 'V23', 30], ['V21', 'V21', 30],
                ['Bell103', 'Bell103', 30], ['V22bis', 'V22bis', 30]];
// [protocol, how the caller hangs up]: V.42's DISC (8.7.2), and the control without it.
const RELEASE = [['V22bis', 'release'], ['V34', 'release'], ['V22bis', 'drop']];
const AUTOMODE = [['V32bis', 'V32bis', 40], ['V32', 'V32bis', 40], ['V22bis', 'V22bis', 30], ['V22', 'V22bis', 30],
                  ['V23', 'V23', 30], ['V21', 'V21', 30]];

(async () => {
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const cases = CASES.filter(([p]) => !only || only.includes(p));
  console.log('v8-skip-check — web calls with V.8 and V.42 per protocol\n');
  const auto = AUTOMODE.filter(([p]) => !only || only.includes(p));
  const answer = ANSWER.filter(([p]) => !only || only.includes(p));
  const v23 = !only || only.includes('V23'), v32b = !only || only.includes('V32bis');
  const releases = RELEASE.filter(([p]) => !only || only.includes(p));
  // One pool of four over every call, so no CPU waits on a batch's longest call.
  const jobs = [
    ...cases.map(([proto, v8, v42, secs]) => ({ proto, v8, v42, secs })),
    ...auto.map(([proto, , secs]) => ({ proto, v8: false, v42: true, secs, offer: LADDER })),
    ...answer.map(([proto, , secs]) => ({ proto, v8: false, v42: true, secs, ansOffer: FULL })),
    ...(v23 ? [[4.7, FULL], [6, ['V34', 'V23']]].map(([mute, ansOffer]) => ({ proto: 'V23', v8: false, v42: true, secs: 30, ansOffer, mute })) : []),
    ...releases.map(([proto, hangup]) => ({ proto, v8: false, v42: true, secs: 40, hangup })),
    ...(v32b ? [{ proto: 'V32bis', v8: false, v42: true, secs: 40, ansOffer: FULL, deaf: true },
                { proto: 'V32bis', v8: false, v42: true, secs: 30, offer: LADDER, deaf: true }] : []),
  ];
  // The deaf controls always run their full time: start them first, not last.
  const order = jobs.map((_, k) => k).sort((a, b) => (jobs[b].deaf ? 1 : 0) - (jobs[a].deaf ? 1 : 0));
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all([0, 1, 2, 3].map(async () => { while (next < order.length) { const k = order[next++]; out[k] = await run(jobs[k]); } }));
  let at = 0;
  const take = (n) => out.slice(at, at += n);
  const results = take(cases.length), autoRes = take(auto.length), ansRes = take(answer.length);
  const late = take(v23 ? 2 : 0), relRes = take(releases.length);
  const [ansControl = null, control = null] = v32b ? take(2) : [];
  cases.forEach(([proto, v8, v42], k) => {
    const r = results[k];
    const tag = `${proto} V.8 ${v8 ? 'on' : 'off'}, V.42 ${v42 ? 'on' : 'off'}:`;
    if (!r) { ok(false, `${tag} the call ran`); return; }
    ok(r.up.A && r.up.B && r.up.A.protocol === proto && r.up.B.protocol === proto,
       `${tag} both ends connect on ${proto}`, JSON.stringify(r.up));
    // A caller that took an answer tone for carrier calls the link up seconds
    // before the answerer (V.23's forward space IS 2100 Hz) and types into nothing.
    ok(r.up.A && r.up.B && Math.abs(r.up.A.ms - r.up.B.ms) < 1000,
       `${tag} both ends come up together`, r.up.A && r.up.B ? `caller ${r.up.A.ms} ms, answerer ${r.up.B.ms} ms` : '');
    ok(r.rxA.includes('BANNER from the board\r\n') && r.rxB.includes('hi there\r'),
       `${tag} banner and echo exact`, JSON.stringify([r.rxA, r.rxB]));
    const sawV8 = [...r.sigs.A, ...r.sigs.B].filter((s) => V8_SIGNALS.includes(s));
    const expectV8 = v8 || V8_REQUIRED.includes(proto);
    ok(expectV8 ? sawV8.length > 0 : sawV8.length === 0,
       `${tag} ${expectV8 ? 'V.8 runs' : 'no V.8 signal from either end'}`, `saw ${sawV8.join(',') || 'none'}`);
    if (!expectV8) {
      const first = r.sigs.B[0];
      ok(first === 'ANS',
         `${tag} the answerer opens with V.25's plain ANS${OWN_TONE.includes(proto) ? ", its own" : ''}`,
         `answer side's signals: ${r.sigs.B.slice(0, 4).join(',')}`);
    }
    const wantEc = v42 && V42_PUMPS.includes(proto) ? 'LAPM' : 'NONE';
    ok(r.up.A && r.up.B && r.up.A.ec === wantEc && r.up.B.ec === wantEc,
       `${tag} error control ${wantEc} at both ends`, JSON.stringify(r.up));
  });
  auto.forEach(([proto, want], k) => {
    const r = autoRes[k], tag = `automode, answerer ${proto} without V.8:`;
    if (!r) { ok(false, `${tag} the call ran`); return; }
    ok(r.up.A && r.up.B && r.up.A.protocol === want && r.up.B.protocol === proto,
       `${tag} the caller starts ${want} and both connect`, JSON.stringify(r.up));
    ok(r.rxA.includes('BANNER from the board\r\n') && r.rxB.includes('hi there\r'), `${tag} banner and echo exact`, JSON.stringify([r.rxA, r.rxB]));
    ok(!r.sigs.A.includes('CM'), `${tag} no CM to an answerer that cannot read it`, r.sigs.A.slice(0, 6).join(','));
  });
  answer.forEach(([proto, want], k) => {
    const r = ansRes[k], tag = `answerer offering all with V.8, caller ${proto} without:`;
    if (!r) { ok(false, `${tag} the call ran`); return; }
    ok(r.up.A && r.up.B && r.up.A.protocol === proto && r.up.B.protocol === want, `${tag} ours starts ${want} and both connect`, JSON.stringify(r.up));
    ok(r.rxA.includes('BANNER from the board\r\n') && r.rxB.includes('hi there\r'), `${tag} banner and echo exact`, JSON.stringify([r.rxA.slice(0, 40), r.rxB.slice(0, 40)]));
  });
  late.forEach((r, k) => {
    const tag = [`answerer offering all with V.8, a V.23 caller silent for 4.7 s:`, `answerer offering V.34 and V.23, a V.23 caller silent for 6 s (the probe):`][k];
    ok(r && r.up.A && r.up.B && r.up.B.protocol === 'V23', `${tag} ours starts V23 and both connect`, r && JSON.stringify(r.up));
    ok(r && r.rxA.includes('BANNER from the board\r\n') && r.rxB.includes('hi there\r'), `${tag} banner and echo exact`, r && JSON.stringify([r.rxA.slice(0, 40), r.rxB.slice(0, 40)]));
  });
  releases.forEach(([proto, how], k) => {
    const r = relRes[k], g = (r && r.gone) || {}, tag = `${proto}, the caller hangs up (${how}):`;
    if (!r || !r.up.A || !r.up.B || r.up.A.ec !== 'LAPM') { ok(false, `${tag} a V.42 call ran`, r && JSON.stringify(r.up)); return; }
    if (how === 'drop') { ok(g.why === 'no carrier', `${tag} without DISC the answerer drops only on lost carrier`, JSON.stringify(g)); return; }
    ok(g.ua === true && g.doneMs < 2000, `${tag} our DISC is answered with UA before the wait runs out`, JSON.stringify(g));
    ok(g.why === 'far end released' && g.lostMs < 2000, `${tag} the answerer drops on the DISC, not on lost carrier`, JSON.stringify(g));
  });
  if (ansControl) ok(!(ansControl.up.A && ansControl.up.B), 'answerer control, the listener deaf: a V.32bis caller does not connect', JSON.stringify(ansControl.up));
  if (control) ok(!(control.up.A && control.up.B), 'automode control, the listener deaf: no connection with V.32bis', JSON.stringify(control.up));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
