#!/usr/bin/env node
// Unit tests for SynthLink's typed AT command line (public/main.js): the
// no-op/`+MS`/`ATZ`/`ATDT` grammar and the modulation table it resolves against.
//
// Same extraction trick as tools/tests/sharelinktest.js — main.js runs top-to-bottom
// against a live DOM and an AudioContext, so it can't be required. The pure
// pieces (MS_COMMANDS and parseATCommand with its closed-over helpers) are
// pulled out of the source by name and driven here, so the test tracks the real
// implementation rather than a copy that drifts. Rename one and the extraction
// throws instead of quietly testing nothing.
//
// The negative cases are the point: the brief for this feature is that only the
// exact strings (and comma-boundary prefixes of them) are honoured and that
// EVERYTHING else answers ERROR. A parser that "helpfully" accepted
// AT+MS=V32,0,4800 would pass a positive-only test.
//
//   node tools/tests/attest.js

const fs = require('fs');
const path = require('path');

const MAIN = path.join(__dirname, '..', '..', 'public', 'main.js');
const SRC = fs.readFileSync(MAIN, 'utf8');

// Handles a single-line `const NAME = ...;`, a multi-line `const NAME = {...};`
// or `[...]`, and `function NAME(...) {...}`.
function extract(name) {
  const one = SRC.match(new RegExp(`^const ${name} = .*?;$`, 'm'));
  if (one) return one[0];
  const cd = SRC.indexOf(`const ${name} = `);
  if (cd >= 0) {
    const open = SRC.slice(cd).search(/[{[]/) + cd;
    const oc = SRC[open], cc = oc === '{' ? '}' : ']';
    let depth = 0;
    for (let j = open; j < SRC.length; j++) {
      if (SRC[j] === oc) depth++;
      else if (SRC[j] === cc && --depth === 0) return SRC.slice(cd, j + 1) + ';';
    }
    throw new Error(`attest: unbalanced ${oc} reading ${name}`);
  }
  const start = SRC.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`attest: ${name} not found in public/main.js`);
  let i = SRC.indexOf('(', start), pd = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '(') pd++;
    else if (SRC[i] === ')' && --pd === 0) break;
  }
  let depth = 0;
  for (let j = SRC.indexOf('{', i); j < SRC.length; j++) {
    if (SRC[j] === '{') depth++;
    else if (SRC[j] === '}' && --depth === 0) return SRC.slice(start, j + 1);
  }
  throw new Error(`attest: unbalanced braces reading ${name}`);
}

// AT_NOOP_TOKENS, MS_RATES, MS_LADDER and msFromFields are pulled in because parseATCommand
// closes over them, not to be asserted against.
const NAMES = ['MS_COMMANDS', 'V8_REQUIRED', 'msCommandsFor', 'ES_V42', 'ES_NO_V42', 'esFieldsFor',
               'AT_NOOP_TOKENS', 'MS_RATES', 'MS_LADDER', 'msFromFields', 'parseATCommand', 'connectReports'];
const { MS_COMMANDS, msCommandsFor, esFieldsFor, parseATCommand, connectReports } =
  new Function([...NAMES.map(extract), `return { ${NAMES.join(', ')} };`].join('\n'))();

// The lists a site ships with: the page is served them, and the table the typed
// line resolves against is built from them.
const SHIPPED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config', 'site.json.example'), 'utf8'));
const TABLE = msCommandsFor(SHIPPED.webSkipV8Protocols);

let pass = 0, fail = 0;
function eq(actual, expected, what) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fail++;
  console.log(`  FAIL ${what}\n       expected ${e}\n       actual   ${a}`);
}
const P = (line) => parseATCommand(line, TABLE);
const err   = (line) => eq(P(line).k, 'error', `ERROR: ${JSON.stringify(line)}`);
const dial  = (line, h, p) => eq(P(line), { k: 'dial', host: h, port: p },
                                 `${line} → ${h}:${p}`);

console.log('attest — typed AT commands\n');

// ── No-ops and the variants we deliberately do NOT emulate ──────────────────
eq(P('').k, 'none', 'a blank line is not a command and answers nothing');
eq(P('   ').k, 'none', 'whitespace only answers nothing');

// Variants we deliberately do NOT emulate.
err('ATM0'); err('ATQ1'); err('ATE0'); err('ATX3'); err('AT&C0');
err('ATM');  err('ATS0=1'); err('ATH'); err('ATA'); err('ATI'); err('AT&F');
err('M1');            // no AT prefix
err('ATM1 ATQ0');     // one AT per line

// ── +MS: <carrier>,<automode>,<min>,<max>; what is omitted is the site's ─────
// Rates a carrier does not have, <min> above <max>, a modulation we don't implement.
err('AT+MS=V32,0,9600,14400');
err('AT+MS=V34,1,33600,28800');
err('AT+MS=V32,1,9600,14400');
err('AT+MS=V32,0,2400');                        // without V.8, V.32's own rates only
err('AT+MS=V22B,1,300,2400,2400');              // V.22bis has no rx pair
err('AT+MS=V34,1,300,30000');                   // not a V.34 rate
// The site's own strings select the menu entry and change nothing else.
const speed = (line, want) => eq(P(line), { k: 'speed', speed: want }, `${line} → ${want}`);
speed('AT+MS=V22B,0,1200,2400', 'V22bis');      // shipped: V.22bis starts without V.8
speed('AT+MS=V22B', 'V22bis');
speed('AT+MS=V21,0', 'V21');
speed('AT+MS=V32,1,300,9600', 'V32');           // shipped: V.32 negotiates through V.8
speed('AT+MS=V34', 'V34');
speed('AT+MS=V90,1,300,33600,56000,56000', 'V90');
speed('AT+MS=V23C,0,75,75,1200,1200', 'V23');
speed('AT+MS=B103,0,300,300', 'Bell103');
// Anything else is the caller's own choice for the calls that follow: V.8 on or
// off, the lowest rate it may settle at, V.34's ceiling.
const ms = (line, want, ms_) => eq(P(line), { k: 'speed', speed: want, ms: ms_ }, `${line} → ${want} ${JSON.stringify(ms_)}`);
ms('AT+MS=V22B,1', 'V22bis', { v8: true, minBps: 300, maxBps: 2400 });
ms('AT+MS=V32,0', 'V32', { v8: false, minBps: 4800, maxBps: 9600 });
ms('AT+MS=V32,1,4800', 'V32', { v8: true, minBps: 4800, maxBps: 9600 });
ms('AT+MS=V34,1,9600,33600', 'V34', { v8: true, minBps: 9600, maxBps: 33600 });
ms('AT+MS=V34,1,14400,14400', 'V34', { v8: true, minBps: 14400, maxBps: 14400 });
ms('AT+MS=V21,1', 'V21', { v8: true, minBps: 300, maxBps: 300 });
err('AT+MS=V34,0,33600,28800');
err('AT+MS=V34,0');                             // V.34's start-up begins with V.8
err('AT+MS=V90,0');                             // and V.90's
err('AT+MS=V90,1,33600,56000');                 // tx pair, not up/down
err('AT+MS=B103,1');                            // V.8 has no bit for Bell 103
// With no list at all, every protocol that has V.8 negotiates through it.
const all = msCommandsFor([]);
eq(parseATCommand('AT+MS=V22B,1', all), { k: 'speed', speed: 'V22bis' }, 'no list: V.22bis with V.8');
eq(parseATCommand('AT+MS=B103,1', all).k, 'error', 'no list: Bell 103 still has no V.8');
// A list can never take V.8 from V.34 or V.90.
const forced = msCommandsFor(['V34', 'V90', 'V22']);
eq([forced.V34, forced.V90, forced.V22], ['AT+MS=V34,1,300,33600', 'AT+MS=V90,1,300,33600,56000,56000', 'AT+MS=V22,0,1200,1200'],
   'V.34 and V.90 keep automode 1 whatever the list says');
eq(Object.keys(TABLE), Object.keys(MS_COMMANDS), 'the site table names exactly the menu');
err('AT+MS=V22BIS');            // the menu's word, not the +MS token
err('AT+MS=V92');
err('AT+MS=');
err('AT+MS=V34,');              // trailing comma is malformed, not shorter
err('AT+MS=V34,,33600');
err('AT+MS=,0');
err('AT+MS');                   // no '=' at all
err('AT+MS=DIRECT');
err('AT+MS=TELNET');

// ── ATZ ─────────────────────────────────────────────────────────────────────
eq(P('ATZ').k, 'direct', 'ATZ selects modem bypass');
eq(P('atz').k, 'direct', 'atz — casing is free');
eq(P(' ATZ ').k, 'direct', 'ATZ — surrounding whitespace');
err('ATZ0');                    // a real reset variant, not one we emulate
err('ATZZ');
err('ATM1Z');

// ── ATDT ────────────────────────────────────────────────────────────────────
dial('ATDT host.com', 'host.com', '23');            // port defaults to 23
dial('ATDT host.com:23', 'host.com', '23');
dial('ATDT bbs.birdenuf.com:2003', 'bbs.birdenuf.com', '2003');
dial('ATDT 1.2.3.4', '1.2.3.4', '23');
dial('ATDT 1.2.3.4:2003', '1.2.3.4', '2003');
dial('ATDT1.2.3.4:2003', '1.2.3.4', '2003');        // no space, as a real modem
dial('atdt host.com', 'host.com', '23');
dial('ATDT  host.com  ', 'host.com', '23');
dial('ATDT host.com;', 'host.com', '23');           // ';' = return to command mode
dial('ATDT a-b_c.example.org:65535', 'a-b_c.example.org', '65535');

// A crafted line must not be able to put junk in #host — the same guard the
// shared-link parser applies, for the same reason.
err('ATDT');
err('ATDT ');
err('ATDT http://host.com');
err('ATDT host.com/path');
err('ATDT user@host.com');
err('ATDT host com');
err('ATDT host.com:');
err('ATDT host.com:0');
err('ATDT host.com:65536');
err('ATDT host.com:23:23');
err('ATDT host.com:2a');
err('ATDT <script>');
err('ATDT ' + 'a'.repeat(254));
eq(P('ATDT ' + 'a'.repeat(253)).k, 'dial', 'a 253-character host is still legal');
err('ATDP host.com');            // pulse dialling is not emulated
err('ATD host.com');

// ── ATDT RANDOM ─────────────────────────────────────────────────────────────
// The typed form of the directory's Random entry. The parser is pure and owns
// no directory, so all it may report is that a draw was asked for — the caller
// makes it. Asserted as the WHOLE result, so a `host:'random'` leaking through
// alongside the flag fails here rather than silently dialling a board that does
// not exist.
const rnd = (line) => eq(P(line), { k: 'dial', random: true }, `${line} asks for a draw`);
rnd('ATDT RANDOM');
rnd('atdt random');
rnd('ATDT Random');
rnd('ATDTRANDOM');                // no space, as a real modem
rnd('ATDT  random  ');
rnd('ATDT random;');              // ';' is swallowed before the word is read
// Only the bare word is the sentinel, so a board whose name merely contains it
// stays reachable, and a port makes the intent explicit either way.
dial('ATDT random.example.org', 'random.example.org', '23');
dial('ATDT random:2003', 'random', '2003');
dial('ATDT notrandom', 'notrandom', '23');

// ── AT+ER / AT+DR (V.250 6.5.5, 6.5.6) ─────────────────────────────────────
eq(P('AT+ER=1'), { k: 'report', set: [['ER', true]], queries: [] }, 'AT+ER=1 turns the error-control report on');
eq(P('AT+DR=0'), { k: 'report', set: [['DR', false]], queries: [] }, 'AT+DR=0 turns the compression report off');
eq(P('at + er = 1 ; + dr = 1'), { k: 'report', set: [['ER', true], ['DR', true]], queries: [] }, 'two extended commands on one line, separated by ;');
eq(P('AT+ER?'), { k: 'report', set: [], queries: [{ read: 'ER' }] }, 'AT+ER? reads the setting');
eq(P('AT+DR=?'), { k: 'report', set: [], queries: ['+DR: (0,1)'] }, 'AT+DR=? lists the values');
err('AT+ER=2');
err('AT+ER');
err('AT+DR=1;+MS=V34');

// ── AT+ES (V.250 6.5.1) ─────────────────────────────────────────────────────
eq(P('AT+ES=1,0,1'), { k: 'es', fields: ['1', '0', '1'] }, 'AT+ES=1,0,1 parses');
eq(P('at+es = 3 , 0 , 2'), { k: 'es', fields: ['3', '0', '2'] }, 'spaces and casing are free');
eq(P('AT+ES?'), { k: 'es', read: true }, 'AT+ES? reads');
err('AT+ES='); err('AT+ES=1,0,1,0'); err('AT+ES=x'); err('AT+ES=10'); err('AT+ES');
// What each protocol runs, from the shipped list.
eq(esFieldsFor('V21', SHIPPED.webSkipV42Protocols), '1,0,1', 'shipped: V.21 without V.42');
eq(esFieldsFor('V22bis', SHIPPED.webSkipV42Protocols), '3,0,2', 'shipped: V.22bis with V.42');
eq(esFieldsFor('V32bis', SHIPPED.webSkipV42Protocols), '3,0,2', 'shipped: V.32bis with V.42');
eq(esFieldsFor('V34', SHIPPED.webSkipV42Protocols), '3,0,2', 'shipped: V.34 with V.42');
eq(esFieldsFor('V90', SHIPPED.webSkipV42Protocols), '3,0,2', 'shipped: V.90 with V.42');
eq(esFieldsFor('V22bis', []), '3,0,2', 'no list: V.22bis with V.42');

// What the reports say, before CONNECT, as a modem sends result codes.
eq(connectReports({ errorControl: 'LAPM', compression: 'V.44' }, true, true), '\r\n+ER: LAPM\r\n\r\n+DR: V44\r\n', 'LAPM with V.44 reports both');
eq(connectReports({ errorControl: 'LAPM', compression: 'V.42bis' }, false, true), '\r\n+DR: V42B\r\n', 'V.42bis is V42B, and only what was asked for is reported');
eq(connectReports({ errorControl: 'LAPM', compression: null }, true, true), '\r\n+ER: LAPM\r\n\r\n+DR: NONE\r\n', 'LAPM without compression');
eq(connectReports({ errorControl: 'NONE', compression: null }, true, true), '\r\n+ER: NONE\r\n\r\n+DR: NONE\r\n', 'no error control, so no compression');
eq(connectReports({ errorControl: 'LAPM', compression: 'V.44' }, false, false), '', 'nothing when neither is on, as V.250 defaults them');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
