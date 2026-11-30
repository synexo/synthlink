#!/usr/bin/env node
'use strict';
// tools/tests/block-budget-check.js — the most time a modem takes over one block.
//
//   node tools/tests/block-budget-check.js            BUDGET_MS=<ms> RUNS=<n> ONLY=V34,V90
//
// A modem runs against a sample clock that does not wait: a sound card's, a
// gateway's, a WebSocket pump's. However it is deployed, it is handed a block and
// owes the next one back, and whatever buffer sits between it and the line is all
// that covers a block that takes too long. A real Conexant, through an ATA whose
// jitter buffer grew when our replies came late, rated us at 4800 and never read
// our MP; those late replies were single blocks of 45 to 105 ms, our own canceller
// training and Phase 3's equaliser solve done all at once.
//
// So each protocol runs one whole call, SynthLink against SynthLink through
// Handshake, V.8 and all, in 20 ms blocks paced in real time, each end hearing its
// own echo 105 ms late as a real ATA returns it, and every block's
// generate-and-receive is timed on both ends. Each call runs in a COLD child
// process: a warm one has had its receiver optimised by V8, which is exactly the
// condition a real call's first start-up does not get. The slowest block of each
// end, at best of RUNS calls, must be under BUDGET_MS. It is measured on this
// machine, and a slower host scales it.

const path = require('path');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');
const ROOT = path.join(__dirname, '..', '..');

const BLOCK = 160;
const ECHO_DELAY = 840, ECHO_GAIN = 0.05;    // an ATA's echo: 105 ms back, 20 dB under the far end (the real one: 22)
// One block's own length: a modem that cannot do a block's work in a block's time
// cannot run in real time at all, whatever buffer is in front of it. Every
// regression this check has found was well past it (25 to 270 ms).
const BUDGET_MS = +(process.env.BUDGET_MS || 20);
const PROTOS = ['V32', 'V32bis', 'V34', 'V90'];
// Each call is run RUNS times, each cold, and an end's figure is the least of its
// runs' slowest blocks: a block slow by its own work is slow every time, where a
// collector's pause or another process lands on a different block each run.
const RUNS = +(process.env.RUNS || 3);
// V.90 runs with no echo here. Its analogue modem is our calling end, on a
// WebSocket that has none; and its digital modem, given one with our own analogue
// modem as the far end, finds no far echo to cancel (search 0.05, cleared) and
// does not connect, where against a real Conexant it trains. That is open, and
// not this check's question.
const ECHO_ROLES = { V90: [] };
// The far end's signal is halved (a line's loss), except V.90's: its downstream is
// exact codewords, which any gain but unity destroys.
const FAR_GAIN = { V90: 1 };
const SECS = { V32: 26, V32bis: 26, V34: 24, V90: 28 };

// ─── One call, in this (cold) process ──────────────────────────────────────

// BLOCK_TRACE=1 (with BLOCK_BUDGET_CHILD=<proto>): which methods a block over the
// budget spent its time in, outermost calls only.
function traceMethods() {
  const { performance: pf } = require('perf_hooks');
  const P = path.join(ROOT, 'vendor', 'src', 'dsp');
  const cur = { depth: 0, by: new Map() };
  for (const m of ['protocols/V32', 'protocols/V32bis', 'protocols/V34', 'protocols/V90', 'EchoCanceller', 'SymbolEqualizer']) {
    let M; try { M = require(path.join(P, m)); } catch (_) { continue; }
    for (const C of Object.values(M)) {
      if (typeof C !== 'function' || !C.prototype) continue;
      for (const k of Object.getOwnPropertyNames(C.prototype)) {
        const d = Object.getOwnPropertyDescriptor(C.prototype, k);
        if (!d || !d.writable || typeof d.value !== 'function' || k === 'constructor' || /^(receiveAudio|generateAudio|_tx|_update|_cost|_symInto|_symAt|_symMag|_bb|_eqRow|_trk)$/.test(k)) continue;
        if (d.value.constructor && d.value.constructor.name === 'GeneratorFunction') continue;
        const f = d.value;
        C.prototype[k] = function (...a) {
          if (cur.depth > 1) return f.apply(this, a);
          cur.depth++; const t = pf.now();
          try { return f.apply(this, a); } finally {
            cur.depth--;
            const key = `${C.name}.${k}`; cur.by.set(key, (cur.by.get(key) || 0) + pf.now() - t);
          }
        };
      }
    }
  }
  return cur;
}

async function child(proto) {
  const trace = process.env.BLOCK_TRACE ? traceMethods() : null;
  const config = require(path.join(ROOT, 'vendor', 'synthlink-config'));
  config.logging.level = 'warn';
  config.modem.native.protocolPreference = [proto];
  config.modem.native.v8ModulationModes = [proto];
  const { ModemDSP } = require(path.join(ROOT, 'vendor', 'src', 'dsp', 'ModemDSP'));
  const ends = {};
  for (const role of ['originate', 'answer']) {
    const md = new ModemDSP(role);
    md._handshake.start(); md._started = true;
    ends[role] = { md, worst: 0, at: null, n: 0, sum: 0, ready: false, echo: new Float32Array(ECHO_DELAY + BLOCK), rx: '' };
    md.on('connected', () => { ends[role].ready = true; });
    md.on('data', (d) => { ends[role].rx += d.toString('latin1'); });
  }
  const o = ends.originate, a = ends.answer;
  const t0 = Date.now();
  let k = 0, wrote = false;
  const step = () => {
    // Each end: generate its block, then take in what arrived, timed together, as
    // a modem on a gateway's clock answers one packet with the next.
    const out = {};
    for (const [name, e] of Object.entries(ends)) {
      if (trace) trace.by.clear();
      const s = performance.now();
      out[name] = e.md._handshake.generateAudio(BLOCK);
      e._gen = performance.now() - s;
    }
    for (const [name, e] of Object.entries(ends)) {
      const far = out[name === 'originate' ? 'answer' : 'originate'];
      // The far end's block, plus our own of ECHO_DELAY ago (an ATA's echo).
      e.echo.copyWithin(0, BLOCK); e.echo.set(out[name], ECHO_DELAY);
      const heard = new Float32Array(BLOCK);
      const g = (ECHO_ROLES[proto] || ['originate', 'answer']).includes(name) ? ECHO_GAIN : 0;
      const fg = FAR_GAIN[proto] == null ? 0.5 : FAR_GAIN[proto];
      for (let i = 0; i < BLOCK; i++) heard[i] = far[i] * fg + e.echo[i] * g;
      const s = performance.now();
      e.md.receiveAudio(heard);
      const ms = e._gen + performance.now() - s;
      if (trace) {
        if (ms > BUDGET_MS) {
          const top = [...trace.by].sort((x, y) => y[1] - x[1]).slice(0, 6).map(([kk, v]) => `${kk} ${v.toFixed(1)}`).join(', ');
          process.stderr.write(`[block ${(k * BLOCK / 8000).toFixed(2)} s ${name} ${ms.toFixed(1)} ms] gen ${e._gen.toFixed(1)}; ${top}\n`);
        }
        trace.by.clear();
      }
      e.n++; e.sum += ms;
      if (ms > e.worst) {
        e.worst = ms;
        let d = null; try { d = e.md._handshake.describe(); } catch (_) {}
        e.at = `${(k * BLOCK / 8000).toFixed(2)} s, ${d ? `${d.protocol || ''} ${d.phase != null ? d.phase : ''} ${d.signal || ''}`.trim() : '?'}`;
      }
    }
    k++;
    if (o.ready && a.ready && !wrote) { wrote = true; o.md.write(Buffer.from('CALLER\r\n')); a.md.write(Buffer.from('ANSWER\r\n')); }
  };
  // Real time: block k is due at k·20 ms; a late one runs as soon as it can.
  await new Promise((res) => {
    const tick = () => {
      const due = Math.floor((Date.now() - t0) / 20);
      while (k <= due && k * BLOCK < SECS[proto] * 8000) step();
      if (k * BLOCK >= SECS[proto] * 8000) return res();
      setTimeout(tick, 5);
    };
    tick();
  });
  for (const e of Object.values(ends)) { try { e.md.stop(); } catch (_) {} }
  const r = (e) => ({ worst: +e.worst.toFixed(1), mean: +(e.sum / e.n).toFixed(2), at: e.at, ready: e.ready });
  process.stdout.write(JSON.stringify({ proto, originate: r(o), answer: r(a), text: o.rx === 'ANSWER\r\n' && a.rx === 'CALLER\r\n' }) + '\n');
}

// ─── The parent: one cold child per protocol ───────────────────────────────

if (process.env.BLOCK_BUDGET_CHILD) {
  child(process.env.BLOCK_BUDGET_CHILD).then(() => process.exit(0), (e) => { console.error(e.stack); process.exit(1); });
} else {
  let pass = 0, fail = 0;
  const ok = (cond, msg) => { if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; console.log(`  FAIL ${msg}`); } };
  const only = process.env.ONLY ? process.env.ONLY.split(',') : PROTOS;
  (async () => {
    console.log(`[the slowest block of each end, budget ${BUDGET_MS} ms, our echo back at ${ECHO_DELAY / 8} ms]`);
    for (const proto of only) {
      const runs = [];
      for (let i = 0; i < RUNS; i++) {
        const out = await new Promise((res) => {
          const c = spawn(process.execPath, [__filename], { env: { ...process.env, BLOCK_BUDGET_CHILD: proto }, stdio: ['ignore', 'pipe', 'inherit'] });
          let s = ''; c.stdout.on('data', (d) => { s += d; }); c.on('exit', () => res(s));
        });
        let r = null; try { r = JSON.parse(out.trim().split('\n').pop()); } catch (_) {}
        if (r) runs.push(r);
      }
      if (runs.length < RUNS) { ok(false, `${proto}: all ${RUNS} calls ran (${runs.length})`); continue; }
      ok(runs.every((r) => r.originate.ready && r.answer.ready && r.text), `${proto}: ${RUNS} calls, each connected, text exact both ways`);
      for (const role of ['originate', 'answer']) {
        const best = runs.map((r) => r[role]).sort((x, y) => x.worst - y.worst)[0];
        ok(best.worst <= BUDGET_MS, `${proto} ${role}: slowest block ${best.worst} ms at best of ${RUNS} (worst runs ${runs.map((r) => r[role].worst).join(' / ')}), at ${best.at}`);
      }
    }
    console.log(fail ? `\nFAIL — ${pass} passed, ${fail} failed` : `\nPASS — ${pass} passed, 0 failed`);
    process.exit(fail ? 1 : 0);
  })();
}
