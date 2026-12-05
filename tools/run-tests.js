#!/usr/bin/env node
'use strict';
// tools/run-tests.js — `npm test`: every harness in tools/tests/, each in its own
// process, with totals. A harness that cannot run here (no
// Playwright, no BinModem bridge, no libv90modem peer) is a SKIP, never a pass;
// one that ran and skipped a section passes with that section named.
//
//   npm test                      the release run: all but the long real-time ones
//   npm test -- --full            everything (a change to the modem or SIP media path)
//   npm test -- v34 bm-           only harnesses whose name contains one of these
//   npm test -- --list            the names, nothing run
//   TEST_TIMEOUT_S=900 npm test   per-harness limit (default 600 s; bm-wan's own is 3000)
//   TEST_JOBS=1 npm test          everything one at a time, as before
//
// Three lanes. SOLO harnesses run one at a time: real time, a listener, or a
// scratch config/ file, where contention or a swapped file is not a finding; the
// scratch-config writers go first. BROWSER harnesses (Playwright, no modem in real
// time, config/site.json read) run one at a time on one of the pool's slots, once
// those writers are done. The rest run on the other slots. A new harness that is
// any of those goes on SOLO or BROWSER. Each harness's output goes to a log whose path is printed;
// a failure prints its tail.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'tools', 'tests');
const NOT_HARNESSES = new Set(['boxsheet.js']);   // a module the box-join test imports
const LOGS = path.join(os.tmpdir(), 'synthlink-tests');
// bm-wan runs about 35 min of calls in real time: at 600 s it could only time out.
const LIMIT_S = { 'bm-wan.js': 3000 };
const limitMs = (file) => (+process.env.TEST_TIMEOUT_S || LIMIT_S[file] || 600) * 1000;

// Real-time and minutes each (about 45 min together): --full, or by name.
const LONG = new Set(['block-budget-check.js', 'lv-v90.js', 'twowire-check.js', 'bm-wan.js']);
const SOLO = new Set(['altfonttest', 'atlastest', 'block-budget-check', 'bm-fsk', 'bm-nov8', 'bm-wan',
  'bundle-smoke', 'bustest', 'directtest', 'dsptest2', 'guidetest', 'httptest', 'idletest', 'logtest',
  'lost-carrier-check', 'lv-v90', 'netguardtest', 'phasetest', 'sip-loop-check', 'sip-server-check',
  'sitetest', 'sysoptest', 'twowire-check', 'v34-phase2-recovery', 'v8-skip-check',
  'v90-phase2-check', 'xfertest'].map((n) => n + '.js'));
const BROWSER = new Set(['boxjointest', 'embedhosttest', 'sinktest', 'uitest', 'urltest'].map((n) => n + '.js'));
// They swap config/ files out and back: nothing that reads config/ may overlap them.
const WRITERS = new Set(['idletest', 'logtest', 'sitetest', 'sysoptest'].map((n) => n + '.js'));
const JOBS = Math.max(1, +process.env.TEST_JOBS || Math.min(4, os.cpus().length - 2));

const args = process.argv.slice(2);
const filters = args.filter((a) => !a.startsWith('--'));
const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.js') && !NOT_HARNESSES.has(f)).sort();
const chosen = filters.length ? all.filter((f) => filters.some((x) => f.includes(x)))
  : all.filter((f) => args.includes('--full') || !LONG.has(f));
if (args.includes('--list')) { for (const f of chosen) console.log(f.replace(/\.js$/, '')); process.exit(0); }
if (!chosen.length) { console.error(`no harness matches ${filters.join(' ')}`); process.exit(2); }

// The scratch-config harnesses restore the operator's files, so those must exist.
const missing = fs.readdirSync(path.join(ROOT, 'config')).filter((f) => f.endsWith('.example'))
  .map((f) => f.replace(/\.example$/, '')).filter((f) => !fs.existsSync(path.join(ROOT, 'config', f)));
if (missing.length) {
  console.error(`config/ lacks ${missing.join(', ')}: copy each *.example into place first (CLAUDE.md).`);
  process.exit(2);
}

// The bundle harnesses read public/dsp-bundle.js: a stale one tests old DSP.
const BUNDLE_USERS = new Set(chosen.filter((f) => /dsp-bundle/.test(fs.readFileSync(path.join(DIR, f), 'utf8'))));
let bundleWhy = null;
if (BUNDLE_USERS.size) {
  const b = spawnSync(process.execPath, [path.join(ROOT, 'build.js')], { cwd: ROOT, encoding: 'utf8' });
  if (b.status !== 0) bundleWhy = `the bundle did not build (${(b.stderr || b.stdout || '').trim().split('\n').pop()})`;
}

fs.mkdirSync(LOGS, { recursive: true });

/** What a finished harness's output and exit say. */
function verdict(code, out, timedOut, file) {
  if (timedOut) return { kind: 'FAIL', note: `no result in ${limitMs(file) / 1000} s` };
  if (/needs Playwright/.test(out)) return { kind: 'SKIP', note: 'no Playwright (npm install --no-save playwright-core)' };
  if (code !== 0) return { kind: 'FAIL', note: `exit ${code}` };
  if (/^\s*FAIL\b/m.test(out)) return { kind: 'FAIL', note: 'printed FAIL but exited 0' };
  // A whole-harness skip is printed at the start of a line; a section's is indented.
  const whole = out.match(/^SKIP\b[^\n]*/m);
  if (whole) return { kind: 'SKIP', note: whole[0].replace(/^SKIP[\s:—-]*/, '') };
  const parts = out.match(/^[ \t]+SKIP\b[^\n]*/gm);
  return { kind: 'PASS', note: parts ? `skipped: ${parts.map((s) => s.trim().replace(/^SKIP[\s:—-]*/, '')).join('; ')}` : '' };
}

function run(file) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const log = path.join(LOGS, file.replace(/\.js$/, '.log'));
    const child = spawn(process.execPath, [path.join(DIR, file)], { cwd: ROOT, env: process.env });
    let out = '', timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, limitMs(file));
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.writeFileSync(log, out);
      resolve({ file, log, secs: (Date.now() - t0) / 1000, out, ...verdict(code, out, timedOut, file) });
    });
  });
}

(async () => {
  const results = [], t0 = Date.now();
  const one = async (f) => {
    const name = f.replace(/\.js$/, '');
    if (bundleWhy && BUNDLE_USERS.has(f)) {
      results.push({ file: f, kind: 'SKIP', note: bundleWhy, secs: 0 });
      console.log(`SKIP ${name}: ${bundleWhy}`);
      return;
    }
    const r = await run(f);
    results.push(r);
    console.log(`${r.kind} ${name} (${r.secs.toFixed(1)} s)${r.note ? ': ' + r.note : ''}`);
    if (r.kind === 'FAIL') {
      const tail = r.out.trimEnd().split('\n').slice(-15).map((l) => '     | ' + l).join('\n');
      console.log(`${tail}\n     log: ${r.log}`);
    }
  };
  const lane = async (list) => { while (list.length) await one(list.shift()); };
  if (JOBS === 1) await lane([...chosen]);
  else {
    const writers = chosen.filter((f) => WRITERS.has(f)), solo = chosen.filter((f) => SOLO.has(f) && !WRITERS.has(f));
    const browser = chosen.filter((f) => BROWSER.has(f)), pool = chosen.filter((f) => !SOLO.has(f) && !BROWSER.has(f));
    const written = lane(writers);
    const poolLanes = Math.max(1, JOBS - (browser.length ? 1 : 0));
    await Promise.all([written.then(() => lane(solo)), written.then(() => lane(browser)), ...Array.from({ length: poolLanes }, () => lane(pool))]);
  }
  const n = (k) => results.filter((r) => r.kind === k).length;
  console.log(`\n${chosen.length} harnesses: ${n('PASS')} passed, ${n('FAIL')} failed, ${n('SKIP')} skipped (a skip is not a pass)`);
  for (const r of results.filter((x) => x.kind !== 'PASS')) console.log(`  ${r.kind} ${r.file.replace(/\.js$/, '')}${r.note ? ': ' + r.note : ''}`);
  console.log(`logs in ${LOGS}; ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  process.exit(n('FAIL') ? 1 : 0);
})();
