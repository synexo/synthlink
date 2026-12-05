'use strict';
/*
 * Per-board dial counters in cache/bbsStats.json:
 *   { "total": 1482,
 *     "boards": { "bbs.example.org:23": { "count": 91, "last": "2026-08-21T18:03:11.412Z" } } }
 * `total` is every connect ever (the ready line's figure), stored so pruning a
 * board does not rewrite it. Counted on a successful connect, so a dead board
 * does not look popular. Writes debounced, temp-then-rename.
 */

const fs   = require('fs');
const path = require('path');

const ROOT      = path.join(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'cache');
const STATS     = path.join(CACHE_DIR, 'bbsStats.json');

const FLUSH_MS = 5000;

let _data = null;
let _dirty = false;
let _timer = null;

function key(host, port) { return `${String(host).toLowerCase()}:${parseInt(port, 10) || 23}`; }

function load() {
  if (_data) return _data;
  try {
    const raw = JSON.parse(fs.readFileSync(STATS, 'utf8'));
    _data = {
      total: parseInt(raw.total, 10) || 0,
      boards: (raw.boards && typeof raw.boards === 'object') ? raw.boards : {},
    };
  } catch (_) {
    _data = { total: 0, boards: {} };
  }
  return _data;
}

function flush() {
  if (!_dirty) return;
  _dirty = false;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = STATS + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(load()));
    fs.renameSync(tmp, STATS);
  } catch (_) { /* a stats file is not worth taking the server down for */ }
}

function schedule() {
  if (_timer) return;
  _timer = setTimeout(() => { _timer = null; flush(); }, FLUSH_MS);
  if (_timer.unref) _timer.unref();   // never hold the process open
}

/**
 * Record one successful connect. perBoard is false for boards the directory does
 * not offer: their keys are never shown, and minting them made this file, served
 * in /bbs.json, a record of every address anyone dialled. `total` counts either
 * way.
 */
function record(host, port, { perBoard = true } = {}) {
  const d = load();
  d.total++;
  _dirty = true;
  schedule();
  if (!perBoard) return 0;
  const k = key(host, port);
  const e = d.boards[k] || (d.boards[k] = { count: 0, last: null });
  e.count++;
  e.last = new Date().toISOString();
  return e.count;
}

/** Grand total of connects across all boards and users. */
function total() { return load().total; }

/**
 * Flat `{ 'host:port': count }` for the /bbs.json payload. Counts only — the
 * timestamps are for the operator, not the browser, and shipping them would
 * roughly double the size of this block for no visible gain.
 */
function counts(isOffered = null) {
  const out = {};
  const { boards } = load();
  for (const k of Object.keys(boards)) {
    const n = boards[k] && boards[k].count;
    if (!n) continue;
    // Belt and braces beside record()'s `perBoard` gate. record() stops NEW keys
    // being minted for destinations the directory does not offer; this stops the
    // ones already in an existing bbsStats.json from being served, so an
    // upgrade needs no migration and nothing has to be edited by hand. A count
    // for a board nobody is offered is not displayable anyway.
    if (isOffered && !isOffered(k)) continue;
    out[k] = n;
  }
  return out;
}

/** A cheap stamp for the /bbs.json cache: changes iff the numbers changed. */
function stamp() {
  const d = load();
  return `${d.total}:${Object.keys(d.boards).length}`;
}

function reset() { _data = { total: 0, boards: {} }; _dirty = true; }

module.exports = { record, total, counts, stamp, flush, load, reset, key, STATS };
