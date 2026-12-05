'use strict';
/**
 * §11.2.2 — does Phase 2 complete without falling back on a recovery bound?
 *
 * In REAL TIME (a lockstep loop keeps the two sample clocks together, hiding the
 * failure) and one call per COLD CHILD PROCESS (by the second call in a process
 * V8 has optimised the receiver; a fresh page load is cold). The originate end
 * is the bundle, so `npm run build` first.
 *
 * Per run and end: data mode inside the deadline, `phase2Incomplete` false, and
 * `phase2TimedOut` empty: with no propagation delay, a fired recovery bound is a
 * defect however well it recovered. It does not prove a recovery works.
 *
 * RUNS=<n> (12), SECS=<n> (per-call deadline, 20), AT_ONCE=<n> (3). PROTO=V90
 * runs §9.2/V.90, the same procedure, on the V.34 instance V90.js owns.
 */
const path = require('path');

// ── one call, in the child ──────────────────────────────────────────────────
if (process.env.V34P2_ONECALL) {
  const fs = require('fs');
  // The bundle is evaluated BEFORE the vendored source is required, which is the
  // order `bundle-smoke` uses and the order a cold process's optimiser sees.
  const bundlePath = path.join(__dirname, '..', '..', 'public', 'dsp-bundle.js');
  const Bundle = new Function(fs.readFileSync(bundlePath, 'utf8') + '\nreturn SynthModemDSP;')();
  const config = require('../../vendor/synthlink-config');
  const { ModemDSP } = require('../../vendor/src/dsp/ModemDSP');
  const PROTO = process.env.PROTO || 'V34';
  for (const c of [Bundle.config, config]) {
    c.modem.native.protocolPreference = [PROTO];
    c.modem.native.v8ModulationModes = [PROTO];
  }
  const SECS = parseInt(process.env.SECS || '20', 10);
  /**
   * The live V.34 instance behind a ModemDSP. Private, and a harness may look.
   * Under V.90 it is the upstream instance V90.js owns, which is where §9.2 runs.
   */
  const proto = (dsp) => {
    const p = (dsp._handshake && dsp._handshake._protocol) || {};
    return p.up || p;
  };
  const o = new Bundle.ModemDSP('originate');
  const a = new ModemDSP('answer');
  // How far each end's transmit clock has drifted from real time. Every duration in
  // Phase 2 is counted in transmitted samples, so an end whose pump falls behind is
  // late on the wire by exactly this much while its peer's bounds run on regardless.
  const sent = { originate: 0, answer: 0 };
  o.on('audioOut', (s) => { sent.originate += s.length; a.receiveAudio(s); });
  a.on('audioOut', (s) => { sent.answer += s.length; o.receiveAudio(s); });
  const t0 = Date.now();
  let oc = false, ac = false, ended = false;
  const finish = (why) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    const rec = (dsp, role) => {
      const p = proto(dsp);
      // On a failure the interesting thing is where Phase 2 STOPPED, and only the
      // live state says that — `phase2TimedOut` does not exist until it settles.
      const p2 = p._p2;
      const at = p2 && p2.steps && p2.steps[p2.step];
      return {
        role, timedOut: p.phase2TimedOut || null, incomplete: !!p.phase2Incomplete,
        lagMs: Math.round(1000 * ((Date.now() - t0) / 1000 - sent[role] / 8000)),
        stuck: p2 && !p2.settled ? {
          step: at ? at.name : '(past the end)', ms: Math.round(1000 * p2.inStep / 8000),
          info0: !!p2.peerInfo0, info1: !!p2.peerInfo1, rev: p2.peerRev,
          toneOn: p2.toneOn, probeEnded: p2.probeEnded, so_far: p2.timedOut.slice(),
        } : null,
      };
    };
    process.stdout.write(JSON.stringify({
      why, secs: (Date.now() - t0) / 1000, oc, ac,
      ends: [rec(o, 'originate'), rec(a, 'answer')],
    }) + '\n');
    o.stop(); a.stop();
    process.exit(0);
  };
  const both = () => { if (oc && ac) setTimeout(() => finish('connected'), 150); };
  o.on('connected', () => { oc = true; both(); });
  a.on('connected', () => { ac = true; both(); });
  const timer = setTimeout(() => finish('timeout'), SECS * 1000);
  o.start(); a.start();
  return;
}

// ── the runner ──────────────────────────────────────────────────────────────
const { spawn } = require('child_process');
const RUNS = parseInt(process.env.RUNS || '12', 10);
const SECS = parseInt(process.env.SECS || '20', 10);
const AT_ONCE = parseInt(process.env.AT_ONCE || '3', 10);   // a call uses ~15% of a CPU
function oneCall() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename], { env: { ...process.env, V34P2_ONECALL: '1', SECS: String(SECS) } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => child.kill(), (SECS + 15) * 1000);
    child.on('close', () => { clearTimeout(kill); resolve({ stdout: out, stderr: err }); });
  });
}
(async () => {
let bad = 0;
const calls = new Array(RUNS);
let next = 0;
await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (next < RUNS) { const k = next++; calls[k] = await oneCall(); } }));
for (let i = 1; i <= RUNS; i++) {
  const child = calls[i - 1];
  const line = (child.stdout || '').trim().split('\n').pop();
  let r = null;
  try { r = JSON.parse(line); } catch (e) { /* reported below */ }
  const problems = [];
  if (!r) problems.push(`child produced no result${child.stderr ? `: ${child.stderr.trim().split('\n')[0]}` : ''}`);
  else {
    if (r.why === 'timeout') problems.push(`no connect in ${SECS}s (o=${r.oc} a=${r.ac})`);
    for (const e of r.ends) {
      if (e.timedOut === null) {
        problems.push(`${e.role}: Phase 2 never settled` +
          (e.stuck ? ` — stuck in ${JSON.stringify(e.stuck)}` : ''));
      }
      else if (e.timedOut.length) problems.push(`${e.role}: recovered at [${e.timedOut.join(', ')}] (clock ${e.lagMs > 0 ? '+' : ''}${e.lagMs} ms behind real time)`);
      if (e.incomplete) problems.push(`${e.role}: INFO1 never received`);
    }
  }
  if (problems.length) bad++;
  console.log(`run ${String(i).padStart(2)}/${RUNS}  ${r ? r.secs.toFixed(1) + 's' : '   -'}  ` +
    (problems.length ? `❌ ${problems.join(' | ')}` : '✅'));
}
const WHAT = `${process.env.PROTO || 'V34'} PHASE 2 RECOVERY`;
console.log(bad ? `\n${WHAT} FAIL ❌ — ${bad}/${RUNS} runs did not complete cleanly`
                : `\n${WHAT} PASS ✅ — ${RUNS}/${RUNS} clean`);
process.exit(bad ? 1 : 0);
})();
