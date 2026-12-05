'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// Saved SIP accounts (config/site.json sipAccounts). One is used only for a board
// curated.txt lists with its name; its limits count per caller and per board over
// the last 24 hours (attempts per caller over the last hour), kept in the log
// directory so a restart does not reset them.

const fs = require('fs');
const path = require('path');
const site = require('../site');
const logger = require('../log');
const bbslist = require('../bbslist');
const sipdial = require('../../public/sipdial');

const DAY_MS = 24 * 3600 * 1000;
const LEDGER = 'sipAccounts.json';

let ledger = null;                    // [{ t, acct, src, board, ms, answered, live, reserve }]
const accounts = () => site.config().sipAccounts || {};
const file = () => path.join(logger.logDir(), LEDGER);

/** The sip: boards curated.txt lists, as dial strings in format()'s spelling. */
function listed() {
  let d; try { d = bbslist.directory(); } catch (_) { return new Set(); }
  const out = new Set();
  for (const e of d.curated) { const p = sipdial.isSipDial(e.host) && sipdial.parse(e.host); if (p) out.add(sipdial.format(p)); }
  return out;
}

/**
 * A parsed dial string → the call to place: { d, account, listed } with a saved
 * account's login and route filled in, or { why } when it may not be dialled.
 */
function resolve(d, userDials) {
  if (!d) return { why: 'malformed' };
  const isListed = listed().has(sipdial.format(d));
  if (!d.account) return userDials || isListed ? { d, account: '', listed: isListed } : { why: 'SIP dials are off' };
  const a = accounts()[d.account];
  if (!isListed) return { why: `account ${d.account} is for listed boards only` };
  if (!a) return { why: `no account ${d.account}` };
  const proxy = a.proxy ? sipdial.hostPort(a.proxy, 5060) : null;
  return {
    account: d.account, listed: true,
    d: { ...d, host: d.host || a.server.toLowerCase(), port: d.host ? d.port : (a.port || 5060),
         user: a.user || '', pass: a.pass || '', domain: a.domain || '', proxy, transport: a.tcp ? 'tcp' : 'udp' },
  };
}

function load() {
  if (ledger) return;
  ledger = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    for (const e of Array.isArray(raw) ? raw : []) {
      if (e && typeof e.acct === 'string' && Number.isFinite(e.t) && Number.isFinite(e.ms)) {
        ledger.push({ t: e.t, acct: e.acct, src: String(e.src), board: String(e.board), ms: e.ms, answered: e.answered !== false, live: false });
      }
    }
  } catch (_) {}
}

function save() {
  // A call still up is written answered, at its whole allowance: a crash must not refund it.
  const out = ledger.map((e) => ({ t: e.t, acct: e.acct, src: e.src, board: e.board,
                                   ms: e.live ? e.reserve || 0 : e.ms, answered: e.live || e.answered }));
  const f = file(), tmp = `${f}.${process.pid}.tmp`;
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, f); }
  catch (e) { logger.warn('sip', `cannot write ${LEDGER}: ${e.message}`); }
}

function prune() {
  const old = Date.now() - DAY_MS;
  ledger = ledger.filter((e) => e.live || e.t >= old);
}

/**
 * May `src` call `board` on account `name` now? → { why } or a ticket:
 * { capMs (Infinity = none), answered(), end() }. Daily calls count once answered,
 * hourly ones every attempt; minutes run from the answer, and a call up holds its
 * whole allowance.
 */
function admit(name, src, board) {
  const a = accounts()[name];
  if (!a) return { why: `no account ${name}` };
  load(); prune();
  const now = Date.now();
  const mine = ledger.filter((e) => e.acct === name);
  const live = mine.filter((e) => e.live);
  if (a.maxConcurrent && live.length >= a.maxConcurrent) return { why: 'all of this line\'s calls are in use; try again shortly' };
  if (a.perSourceConcurrent && live.filter((e) => e.src === src).length >= a.perSourceConcurrent) return { why: 'you already have a call on this line' };
  if (a.perSourceCallsPerHour && mine.filter((e) => e.src === src && e.t > now - 3600000).length >= a.perSourceCallsPerHour) {
    return { why: 'too many calls from you this hour; try again later' };
  }
  const used = (k, v) => {
    const es = k ? mine.filter((e) => e[k] === v) : mine;
    return { calls: es.filter((e) => e.live || e.answered).length,
             ms: es.reduce((n, e) => n + (e.live ? e.reserve || 0 : e.ms), 0) };
  };
  let cap = a.maxCallMinutes ? a.maxCallMinutes * 60000 : Infinity;
  for (const [k, v, calls, mins, who] of [['', null, a.callsPerDay, a.minutesPerDay, 'this line\'s'],
                                           ['src', src, a.perSourceCallsPerDay, a.perSourceMinutesPerDay, 'your'],
                                           ['board', board, a.perBoardCallsPerDay, a.perBoardMinutesPerDay, 'this board\'s']]) {
    const u = used(k, v);
    if (calls && u.calls >= calls) return { why: `${who} calls for today are used up` };
    if (mins) {
      const left = mins * 60000 - u.ms;
      if (left < 60000) return { why: `${who} minutes for today are used up` };
      cap = Math.min(cap, left);
    }
  }
  const e = { t: now, acct: name, src, board, ms: 0, answered: false, live: true, reserve: Number.isFinite(cap) ? cap : 0, at: 0 };
  ledger.push(e);
  return {
    capMs: cap, toll: !!a.toll,
    answered() { if (!e.at) { e.at = Date.now(); e.answered = true; save(); } },
    end() {
      if (!e.live) return;
      e.live = false;
      if (e.at) e.ms = Math.max(1, Date.now() - e.at);
      save();
    },
  };
}

module.exports = { resolve, admit, listed, _reset: () => { ledger = null; } };
