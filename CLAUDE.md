# CLAUDE.md — working guide for AI assistants on SynthLink

Read this first. How to test, build, debug, and where everything else is.

## Standing rules

**0. HARD RULE — the only git command you may run is the initial clone.** No
`log`, `show`, `diff`, `blame`, `checkout`, `stash`, `revert`, `reset`, `add`,
`commit` or `push`. Not to inspect, not to "just read" an old version, not to
recover something. The working tree you were given is the entire world; if
something is missing from it, re-implement it from the documents and the code in
front of you. Committing and pushing are the user's, always. Reaching into
history to answer a question is how you end up reasoning about code that is not
running, and asking "when did this break?" is nearly always the wrong question —
see rule 3.

**1. A failing test after an intentional change means fix the code or delete the
test.** Never rewrite an assertion to accommodate the change. If the assertion
was wrong, say so out loud and explain why — do not quietly soften it.

**2. Do not remove or change working behaviour you were not asked to touch.**
Not while refactoring, not while restructuring a file, not because a new control
seems to supersede an old one. If you believe something should go, say so and
ask. `ATDT RANDOM` was parsed and dialled correctly until a UI refactor deleted
it, unasked; its six tests went red immediately and were explained away for
several sessions.

**3. A red test means something is broken RIGHT NOW — either the code or the
test.** Decide which by reading the code and running it, not by asking how long
it has been failing. "It was already failing" is not a finding. Two real
examples, and note that they resolved opposite ways: `ATDT RANDOM` was a deleted
feature, and Bell 103's `dsptest2` failure was a broken harness testing a
protocol that had always worked in the browser. Never record an expected-failure
count; every suite is expected to be green.

**4. Where the code and a document disagree, the code is what actually runs —
and neither is automatically right.** The document may record intent the code
lost, which is a bug in the code; or it may be stale, which is a bug in the
document. You usually cannot tell alone. Say plainly which two things disagree
and ask, rather than picking the one that lets you continue.

**5. Tests assert behaviour.** Not wording, labels, tooltips, toast strings,
comments or documentation references. If the only way it can break is someone
editing prose, it is not a test.

**6. Code comments state *why*, in one or two lines, and never cite a section of
one of this repo's own documents.** If a rule needs a document, the document is
the only place it lives. ITU spec citations in `vendor/src/dsp/` are the
exception and are kept: they cite Recommendations, which do not get renumbered,
and they are what makes a clean-room implementation auditable.

**7. A licence header is a notice, not a comment, and rule 6 does not reach it.**
The SPDX and attribution blocks on the spandsp- and synthdoor-derived files, and
on `fonts/vga-9x14.js`, stay where they are through any refactor. They cite
upstream projects rather than this repo's documents, and they reach the browser
through the bundle. PROVENANCE.md §6 says which file carries what.

**8. The modem is agnostic to the transport and to the far end.** Handshake and
the protocols behave as a real modem would whether the audio crosses the
WebSocket, 2-wire mode's line, the bridge, or a phone line, and whether the far
end is SynthLink, BinModem or real hardware. Nothing in them may branch on which.
They react only to what the line carries, as a real modem does. A line model
(TwoWire.js) or a test peer (tools/bridge) sits outside the modem and is never
handed to it; `setEchoCanceller(false)` and similar switches exist for negative
controls only. A test that passes only because the modem is told what it is
talking to proves nothing about real calls.

## Documentation map (don't duplicate — cross-reference by name, not section)

- **HANDOFF.md** — current status and next steps. Start there.
- **GOOGLE-SYNC-SETUP.txt** — the operator's guide to the optional Drive sync:
  the Google Cloud steps, what it does and does not oblige them to, and draft
  privacy-policy wording. Plain text because an operator reads it outside a
  repo.
- **PROTOCOLS.md** — per-protocol scope: what's genuine vs simplified, the
  handshakes, the real-modem gap. The authority on any modem question.
- **PROTOIMPROVE.md** — the real-modem interop queue; deleted when empty.
  Its "Reading a spec table or figure" section is the authority on getting values
  out of a Recommendation — read it before fetching any ITU table or figure.
- **FONTS.md** — how a glyph gets to the screen. The authority on any font or
  terminal-rendering question.
- **PROVENANCE.md** — where code and specs came from.
- **DEVLOG.md** — current session narrative; rolled into DEVLOG_HISTORICAL.md
  when it gets long.
- **README.md** — human-facing front page.
- **2WIRE.md / V92NOTES.md** — pending future work.

## What this is

A web BBS terminal that talks to a Node server over a **real software-modem
link**: the browser modulates keystrokes to PCM audio, ships it over a
WebSocket, the server demodulates and proxies to a telnet BBS, and back. Nothing
but modulated audio crosses the socket during a call — except in `link:'direct'`
modem-bypass mode, where the DSP is skipped and payload rides the socket raw.
Telnet terminates on the server either way.

## Repo layout

```
server.js                     WS + telnet proxy + answer-side modem; static server; /bbs.json
                              modemFlow() is the MODEM path's backpressure: the
                              board's socket is paused at ten seconds of carrier
                              (dsp.txPending) and resumed at five. Called after
                              every write AND on every audio block — the fill and
                              the drain. Not a rate cap; see lib/throttle.js
                              `link:'direct'` bypasses the modem; BBS is dialled on
                              carrier, not at dial (openSocket). Bypass is gated:
                              listed boards only, and one dial SERVER-WIDE per
                              interval (a silent delay — never told to the user)
                              simulateModemAtSessions is HIGH-TRAFFIC MODE: over the
                              threshold a modem dial builds no DSP, the browser runs
                              the pair, and payload is paced at the protocol's bps.
                              A simulated caller is a MODEM caller (no bypass gate);
                              what it pays instead is SIM_FLOOR_MS per announced
                              step, and the board is dialled on the `carrier` step
build.js                      esbuild bundler → public/dsp-bundle.js
src/browser-dsp-entry.js      browser bundle entry
public/index.html, main.js    UI: scope, BBS dropdown, terminal, keyboard, share
                              panel, `?host=&port=&speed=&connect=`, the typed
                              AT command line (MS_COMMANDS is its table), the
                              local audio bus, and the desktop mouse path
                              (terminalPressActions, select/copy, URL and
                              menu-key clicks, the right-click paste box)
public/xfer.js                XMODEM / YMODEM / YMODEM-G / ZMODEM as pure state
                              machines. No DOM, no timers, no transport: bytes in
                              through feed(), out through opts.send(), every
                              timeout against the `now` passed to tick(). Classic
                              script like rxjitter.js, so the harness requires the
                              same file the browser is served. FLOW CONTROL IS THE
                              HOST'S — the engine asks ready() before every write.
                              Sniffer is the passive observer over the terminal
                              stream: `**\x18B00` starts a ZMODEM download by
                              itself, a run of C/NAK/G pre-selects the protocol
public/gdrive.js              optional sync through the USER'S OWN Google Drive.
                              The server stores nothing — no account, no cookie,
                              no database; the only server-side trace is
                              config/site.json's googleClientId, a public value.
                              One scope, drive.appdata, and no email/profile/
                              openid: the page never learns who the visitor is.
                              The GIS script is fetched on a GESTURE, so a
                              visitor who does not opt in is never contacted by
                              Google — and every token request is a popup, so
                              authorize() only ever runs inside one. The token
                              sits in this tab's sessionStorage until expiry. mergePrefs() is pure and three-way; its base
                              is prefs' `syncedKeys`
public/embed.js               <synthlink-terminal>: the app in an iframe, for a
                              third party's page. Served RAW — no bundle, no
                              {{TOKEN}} substitution, so nothing brand-shaped in
                              it. Attribute VALUES are the query values main.js
                              already parses, copied verbatim — no second
                              vocabulary, so a wizard mode name must be mapped
                              (embedConnectValue) and never passed through. Its
                              header block is the reference; README.md is the
                              embedder-facing half
public/about.html             ⓘ panel text — names the SERVED fonts, so it is
                              licence-bearing
public/privacy.html           the privacy policy. A STANDALONE page, not a
                              fragment like about.html: it needs a real URL to
                              paste into Google's OAuth consent screen. Accurate
                              for the code as shipped and written to stay that
                              way — if anything is ever stored SERVER-side, this
                              file changes first, before the code ships
public/terms.html             terms of service, a STANDALONE page for the same
                              reason as privacy.html
public/welcome.html           welcome panel text
public/splash/                pre-roll splash video (ansirain.mp4 / ansirain.webm),
                              served with byte ranges (Safari) and NO
                              Cache-Control — see the header block in
                              server.js before adding one back. The still
                              frame, the reveal and the layer rules are in
                              index.html; only the fade-out is scripted
public/atasciiterm.js         the ATASCII dialect (petsciiterm.js's pattern): parser,
                              key encoder, the two-blue palette. Named keys are TEXT
                              and go through the encoder like typing
public/{terminal,renderer,music}.js   render stack
public/fonts/                 fonts + registry. Read the header block in
                              index.js before touching an entry. charsets.js is
                              what a byte MEANS per font (cp437.js / latin1.js);
                              a font with no `charset` is CP437, which is all
                              but one. FONTS.md §11 to add another.
public/fontmask.js            per-font sharpening strengths. HAND-EDITED, served
                              raw — edit and reload, no rebuild. FONTS.md §5.6
public/fontscale.js           hybrid layout + the edge-contact classifier
public/dsp-bundle.js          BUILT artifact — regenerate with `npm run build`
lib/site.js                   config/site.json: brand, favicon, port, the dial
                              limits; {{TOKEN}} substitution into every served
                              .html. portRules() is the parsed blockedPorts
lib/netguard.js               what may be dialled: the address policy (a
                              constant, no config key — see --allow-private-ips)
                              and the port policy (entirely config/site.json's
                              blockedPorts; this module holds no list). Also the
                              IP/CIDR primitives lib/log.js uses
lib/configload.js             reads + validates both config files. Anything
                              missing, unparseable, unknown or the wrong type is
                              FATAL and server.js exits before it listens
lib/bbslist.js                BBS directory; config/blacklist.txt filters both
                              tiers. The guide tier is APPEND-ONLY (mergeEntries)
                              and every entry carries its first-seen date
lib/altfonts.js               config/altfonts.txt: each board's DEFAULT font,
                              served at /altfonts.json. ONE font id per
                              board — the registry entry carries the face, the
                              encoding and the columns. Applied at carrier, not
                              at dial; the font button is a picker for the call.
                              FONTS.md §11
lib/sysop.js                  the read-only status page at /sysop + /sysop.json:
                              the Basic gate, the snapshot builder, scrypt.
                              OFF unless config/site.json says otherwise, and
                              404 rather than 401 when off. Nothing here writes
lib/sysop.html                that page. In lib/ and NOT public/ on purpose —
                              everything under public/ is served to anyone
lib/log.js                    access / telnetFail / summary logs.
                              NEVER console.log from server.js — use this
lib/bbsstats.js               per-board dial counts
lib/telnet.js                 TelnetFilter — telnet terminates HERE, not the browser.
                              escapeIAC() is the OUTBOUND mirror of what process()
                              does inbound and is PAYLOAD ONLY: server.js applies
                              it at toBBSPayload(), never to filter.onSend, whose
                              IACs are meant to be read as commands
lib/throttle.js               Pacer: the bypass rate cap. NOT the modem path,
                              which is paced by its carrier and held back by
                              server.js's modemFlow() instead. Token bucket + queue,
                              one per direction, built only in direct mode. Never
                              drops — it pauses the SOURCE (the board's socket
                              downstream, the WebSocket upstream) when its queue
                              is deep. Silent, like the dial interval
vendor/synthlink-config.js    config overrides; used by BOTH server & bundle
vendor/src/dsp/               DSP core: ModemDSP, Handshake, V8, V8Sequencer, Primitives
                              `describe()` is the status line's seam: each layer
                              names the signal it is transmitting, ModemDSP POLLS
                              it once per block and emits `phase` on change. A
                              poll and not a hook on purpose — Phase 2's timing is
                              load-sensitive and this reads state without setting
                              any. `data` mode is the HANDSHAKE's answer, never a
                              protocol's: a live QAM burst in Phase 3's tail is
                              indistinguishable from one carrying payload
vendor/src/dsp/protocols/     V21, V22, V23, V29, V32, V32bis, V34, V90, Bell103, ...
                              BitFrame.js is the bit-level machinery every parameter
                              sequence shares — the CRC, and `findSequence`, which is
                              how one is HUNTED. Use it: a training signal descrambles
                              to constant ones, so every position in it opens a
                              valid-looking frame sync, and a hunt that slices and
                              parses each candidate is quadratic. CRC in place, reject
                              on the start bit after the sync, carry a forward cursor
                              SymbolEqualizer.js (in dsp/) is the T/2 receive
                              equaliser V.32 and V.32bis share; V.34 keeps its own,
                              banked per polyphase phase
                              LineLevel.js (in dsp/) is the one transmit level,
                              −10 dBm0 on G.711's scale (full scale +3.17). A
                              transmitter takes its gain from it, never from a
                              bare amplitude: they had drifted from −7.6 to −14.8
                              ClockPair.js (in dsp/) pairs this end's two sample
                              clocks, as a modem's are, in Handshake on EVERY call:
                              receive held until its transmit instant exists, and
                              re-based to ONE origin both ways when a protocol
                              takes the line
                              TwoWire.js (in dsp/) is 2-wire mode and ONLY the line:
                              the end's own echo and the line's loss, when
                              config.modem.native.twoWire.enabled. Applied by
                              ModemDSP at the modem's edge, outside Handshake; the
                              modem never knows which line it is on (rule 8)
                              EchoCanceller.js (in dsp/, beside the classes)
                              is the canceller V.32, V.32bis and V.34 share. ON on
                              every call, as a real modem's (on no echo it is
                              undone); setEchoCanceller(false) is for controls.
                              It pairs transmit sample n with receive sample n,
                              which a lockstep line gives, and ClockPair.js in the pump
                              V32Startup.js is §§5.2–5.3's signals — S, S̄, TRN,
                              Table 1's differential coding and the 16-bit rate
                              sequences — and serves BOTH V.32 and V.32bis, whose
                              §5.2 and §5.2.3 are word for word the same clauses.
                              §5.4's / §6's PROCEDURE stays in each class
                              V32Preface.js is §5.4's half-duplex opening — AA/CC,
                              AC/CA, the reversals, NT/MT — for BOTH V.32 classes.
                              A reply is armed from when our turn is GENERATED,
                              never by a window on either sample clock: the
                              real-time pump lets TX and RX drift ±48 T
                              V34.js's front end (filters, carrier, gains) is a
                              set of module bindings an instance INSTALLS at every
                              public entry and after every emit — per call because
                              JS runs one method at a time. A new public method
                              gets it for free; an internal one V.90 calls
                              directly must be added to the wrap list
                              V34Phase2.js is §10.1.2's Phase 2 signals: tones A
                              and B, the 600 bit/s DPSK, Tables 14/15/16 (INFO0,
                              INFO1c, INFO1a) and Table 17's L1/L2 probe. §11.2's
                              procedure is in V34.js. V.90's Phase 2 is §9.2 and
                              is NOT this — its V.34 instance runs
                              setPhase2Enabled(false)
                              V90Phase2.js is Tables 7 and 10 — INFO0d and the
                              INFO1a that selects V.90 — and nothing else: §9.2 is
                              §11.2/V.34 with the two modems renamed, so it RUNS on
                              V34.js's step machine through setPhase2Profile, and
                              Tables 8 and 9 are Tables 14 and 15/V.34 themselves
                              V34Phase3.js is §10.1.3's segments (S, S̄, MD, PP,
                              TRN, J/J′, SCR) and serves BOTH V.34 and V.90's
                              analogue modem — §8.3/V.90 defers to V.34 for all
                              of them. V.32/V.32bis do NOT share it: their
                              Recommendation has no PP and no MD
vendor/src/ec/                V.42 error control and V.42bis/V.44 compression, a
                              port of BinModem's crates/ec (each file names its
                              source): Hdlc, Frame, Lapm, Xid, Detect, Stack and the
                              codecs. ErrorControl.js is ours: it runs the Stack
                              INSIDE the modem over a protocol's bit stream
                              (setBitLink), holds `connected` until V.42 has
                              settled, and frames start-stop characters itself
                              when the far end does none. A protocol joins by
                              taking a bit link in its _txBit and its UART
tools/tests/                  every test harness
tools/bridge/                 DEVELOPMENT ONLY: bmpeer, a Rust shim running BinModem's
                              datapump behind a pipe (BinModem pinned by commit in
                              Cargo.toml); peer.js drives one call against it, call.js
                              prints one. Nothing shipped or built by default uses it
tools/sip/                    DEVELOPMENT ONLY: answer.js, SynthLink's modem answering a
                              REAL modem over SIP through an ATA (synthmodem's SIP layer
                              copied in lib/). The modem's sample clock is the gateway's
                              (ModemDSP start({ txClock: 'external' }) + clockTx). Each
                              call captures rx/tx G.711 WAVs and a call log under
                              tools/sip/captures/. Proven without hardware by
                              tools/tests/sip-loop-check.js. replay.js runs a capture
                              back through the modem EXACTLY (network clock: what it
                              sends is a function of what it heard) and checks itself
                              against tx.wav; --watch/--trace instrument the protocol
                              instance. --tx-gain dB (answer.js; replay.js reads it from
                              call.log) is diagnostic extra line loss. rtptap2wav.js
                              turns a synthmodem RtpBridge tap of a slmodemd call
                              into the same capture layout. By default answer.js
                              sends from the modem's thread, 20 ms packets, no lead:
                              every ms of round trip a sender adds counts against
                              V.34 at 3429 through the owner's ATA (a Conexant read
                              us at 33 600 at 113 ms and at 4800 from 173 ms).
                              --tx-lead N (lib/RtpThread.js) puts the socket and an
                              N ms send queue on a worker thread instead, so a slow
                              block never makes a reply late. runtests.ps1 (Windows
                              PowerShell 5.1, on the owner's PC) runs a plan of calls
                              unattended: a fresh answer.js --once each, the modem on
                              its COM port driven through dial, /flood and /bye, its
                              AT#UD after, one zip per run. test-all.ps1 runs every
                              protocol with V.8 and without (plans/all-protocols.txt;
                              answer.js --v8 off) and writes a pass table. Nothing
                              shipped loads it
tools/                        build and asset tooling (see below)
```

`vendor/` mirrors synthmodem's tree depth so the DSP's relative requires resolve
unchanged.

## Testing: put the config in place first

`config/` ships only `*.example` files — the operator's real ones are not in the
repo. A fresh clone therefore has no `config/site.json`, and `configload.js` is
strict, so anything that starts the server refuses to run. **Copy every example
into place before running any suite**, explicitly and as the first step:

```bash
cd config && for f in *.example; do cp "$f" "${f%.example}"; done
```

The examples are complete and valid, `httptest` and `altfonttest` need them, and
without a real file the harnesses that swap in a scratch config have nothing to
restore — `logtest` leaves `config/logging.json` pointing at its own `/tmp`
directory, which is then the config every later suite reads.

This is the setup step, not a licence to edit. Once the files are in place they
are the operator's: a harness that needs different settings writes its own
scratch copy and restores it, and reaching into `site.json` or `curated.txt` to
get a test through is still the trap named below.

## Testing: the sandbox hangs on long-lived WS listeners

**Do NOT** start `server.js`'s WebSocket listener from a test harness — `node
server.js &`, `setsid`/`nohup`, and `require('./server.js')` in-process **all
hang the sandbox**. (A plain listener that exits cleanly, or `require` +
`process.exit(0)`, are fine — the trigger is a persistent `ws` server in the
process tree.) `tools/tests/directtest.js` stubs `ws` and is the way to test
anything inside `wss.on('connection')`.

Note "appears to hang" is not always this — a quadratic acquisition loop in a new
protocol looks identical. Check the algorithm before blaming the sandbox.

Every harness lives in `tools/tests/` and states its own purpose in its header.
The ones with traps worth knowing before you touch them:

- **`dsptest2.js`** — full-stack, two `ModemDSP`s wired audio↔audio with jitter.
  `ONLY=<proto[,proto]> SECS=<n> node tools/tests/dsptest2.js`. `ONLY` is an
  ENVIRONMENT variable, not an argv token — a bare `ONLY=V34` after the filename
  is ignored and the default (V.29) runs instead, which looks like the wrong
  protocol passing.
- **`v32-startup-check.js`, `v32-map-check.js`, `v34-phase2-check.js`** — the
  transcription harnesses for this cycle's work, and all three are written to fail
  on a mis-transcription rather than on a broken round trip. `v32-map-check` is the
  one to read first if you are about to trust a constellation: it holds Table 1 and
  Table 3/V.32 against the map `V32.js` transmits, and it is deliberately NOT a
  round-trip test, because a round trip passes on a shuffled map — which is how the
  same class of error survived in Figure 2-1, Figure 5 and V.32's data path.
  `v34-phase2-check` also reads the probe's spectrum back out of the samples, since
  a correct Table 17 synthesised wrongly looks identical to a wrong one.
- **`v34-phase2-recovery.js`** — does Phase 2 complete without falling back on a
  §11.2.2 bound? `RUNS=<n> SECS=<n> [PROTO=V90] node tools/tests/v34-phase2-recovery.js`.
  Two things about it are load-bearing and both were found by a harness that was
  green beside a failing `bundle-smoke`: the pump must be REAL TIME, and each call
  must run in a COLD CHILD PROCESS. Twelve calls in one process are twelve clean
  connects, because by the second one V8 has optimised the receiver — which is
  exactly the condition the failure does not happen under. `PROTO=V90` runs the
  same assertions over §9.2, which is the same procedure on the same machine.
  Needs `npm run build` first: the originate end is the bundle.
- **`v34-phase4-signal-check.js`, `v90-phase4-signal-check.js`** — Phase 4's
  PROCEDURE on the wire, as distinct from the `*-phase4-check` pair which hold the
  tables. Both assert against the clauses' own digits rather than against the
  constants the transmitters read, and both read the stage machine directly because
  §10.1.3.2's E is ten symbols and a per-block sample steps over it. Note which side
  of a stage transition each machine is read on: V.90's tests its end BEFORE
  emitting, so the stage is read AFTER the call; V.34's tail sets its bits and the
  next stage's name in one step, so the stage is read on ENTRY. Get it backwards and
  every signal is attributed to its neighbour.
- **`v34-phase3-check.js`** — §10.1.3's segments before any of them is on a wire.
  Asserts equation (10-1) both branches, PP's 48-periodicity, S's end rule and S̄'s
  begin rule, Tables 18/19 at their literal digits, and that `POINT0` equals what
  `V34Mapper`'s own §9.1 generator produces — the last is the only thing that can
  catch the two drifting apart.
- **`ec-check.js`** — every layer of `vendor/src/ec/` alone, as BinModem's own
  unit tests for the same layers, plus real-call vectors: two real V.42bis
  streams (one in `tools/tests/vectors/dialup-world.*`), two real XIDs, a real
  Agere's ODP. Under a second, no Rust. A failure here is the port, never a
  modem.
- **`fsk-timing-check.js`** — the FSK receivers' bit timing alone: characters
  back to back after a long idle, at every phase, and a real call's audio that
  lost V.21's first character one call in four (the vector). The synthetic half
  never reproduced it — a written byte starts on the modulator's own grid, so
  only three phases exist — which is why the vector is there: a real-time
  harness meets a timing fault by chance and a recorded one meets it every run.
- **`bm-*.js` — the BinModem bridge. DEVELOPMENT ONLY.** A SynthLink protocol
  class against BinModem's datapump, a Rust softmodem that has connected to real
  modems, run in lockstep 20 ms blocks over a pipe. It is the only far end here
  that is not ours, so it is the only harness that can fail on a transcription
  error both of our ends share. Build the peer once with `cargo build --release
  --manifest-path tools/bridge/Cargo.toml`; without it every `bm-*` SKIPs and
  exits 0, and the skip is not a pass. Nothing else in the repo needs Rust, and
  nothing in it may start to. `node tools/bridge/call.js <V34|V90|...>
  <originate|answer> [secs]` prints one call as a merged timeline, and is where
  to start when a `bm-*` goes red. Three things about it:
  - **BinModem is pinned by commit** in `tools/bridge/Cargo.toml`. Moving the rev
    is deliberate: rerun every `bm-*`, regenerate any vectors and READ their
    diffs, update PROVENANCE.md.
  - **Each asserts a FLOOR** — how far a call gets against an independent peer —
    and a floor is only raised. Each was checked against a SILENT stub in
    SynthLink's place, under which BinModem never leaves INFO0, so none of them
    passes on BinModem's own timers.
  - **BinModem is a second reading of the Recommendations, not an authority.**
    When it and we disagree, read the clause before changing either. Where its
    reading itself is in doubt, libv90modem (github.com/synexo/libv90modem) is a
    third to check against.
  - **`bm-v22` and `bm-fsk` are WHOLE calls** — `peer.js`'s `wholeModem()` steps
    a ModemDSP's handshake in lockstep, V.8 and all, on `vendor/synthlink-config`
    (what ships, relaxations included), and bmpeer runs BinModem's V.8 into its
    pump. `call.js V22bis originate` prints one.
  - **`bm-whole` is the WHOLE call for V.32, V.32bis and V.34**: bmpeer's `--v8`
    puts BinModem's V.8 in front of those pumps, as its own modem does, and our
    side is `wholeModem()`. bmpeer's `--v42 both|v44|v42bis|none` puts BinModem's
    own V.42 stack over its pump once it connects, so both ends do error control
    as two real modems would; without it BinModem is a modem with none, and
    calling it puts our ODP on its terminal, as it would on a real one. bmpeer
    keeps its pump fed a whole block ahead: run dry, a pump idles in mid-frame,
    which reads as an abort. It is also where line LEVELS are held: bmpeer emits
    BinModem at its internal scale, about +3 dBm0, so `call()`'s `bmOutDb: −13`
    puts it at a modem's −10 without touching our level, where `bmLevelDb` moves
    both (it exists for 2-wire echo ratios). Test a level threshold with
    `bmOutDb`, never with BinModem's raw level: at +3 dBm0 it is 13 dB louder than
    any real far end, which is how four fixed thresholds of ours went unseen.
  - **`bm-v32` is the class, not a whole call** — bmpeer's V.32 has no V.8 — run
    with `setV8Complete(true)` and, for V.32, once without. Its negative control
    is the pre-preface `V32.js`/`V32bis.js`, which fail 42 of 48. Its lesson for
    every coded mode: a receiver that slices and ignores redundant bits (ours did)
    round-trips a wrong trellis ENCODER perfectly. Only a far end that runs Viterbi
    can see it — that is how V.32bis's invented encoder was found.
  - **`bm-fsk` runs in REAL TIME** (`call({ realtime: true })`, about a minute):
    Handshake.js ends FSK training on a setTimeout, which a faster-than-real-time
    lockstep outruns — the call is over before the timer fires, and SynthLink
    simply never connects. Anything else timed by a timer needs the same.
  - **Compare components, not just calls.** When a call goes wrong past the
    start-up, drive the same input through BinModem's piece and ours and diff the
    output — `tools/bridge/examples/` does that for the V.34 encoder. It found
    Figure 9's swapped labels in one run, where the call only said "garbage".
  - **V.34's rate is per call, both halves.** INFO1 picks the symbol rate and the
    receiver picks the data rate from its own training error, so lower rates must
    be exercised too. `bm-v34` §3 runs the 3429 ladder in ONE process, descending,
    because per-rate state that leaks between calls only shows in that order; §4
    runs 3200 and 2400.
- **`block-budget-check.js` — no block may take longer than a block.** One whole
  SynthLink-to-SynthLink call per protocol (V.32, V.32bis, V.34, V.90), real-time
  20 ms blocks, our echo back at 105 ms as a real ATA's, each call in a COLD child
  process and run three times. Each end's slowest block, at best of three, must be
  under `BUDGET_MS` (20). Best of three because a collector's pause lands on a
  different block each run, where work that is slow by nature is slow every time.
  `BLOCK_TRACE=1 BLOCK_BUDGET_CHILD=<proto>` prints, for each block over the budget,
  the methods it spent its time in. Keep anything long out of a single block: make
  it a job counted in WORK, never in time, so a replay runs the same call on any
  host (V34's `_p3SolveSteps`, EchoCanceller's `_run`/`_step`). And keep a job's
  hot loop in an ordinary method, not inside the generator: V8 left those loops
  unoptimised.
- **`sip-loop-check.js` — the real-modem test tool (tools/sip) without hardware.**
  G.711 exact to the codeword, then whole calls over real SIP and RTP on localhost:
  this script plays an ATA (PCMU/PCMA/telephone-event offer, a foreign payload
  type, a re-INVITE during the answer tone) and its modem (our originate
  ModemDSP); answer.js answers as its own process. Banner, echo, `/flood 1` whole
  and in order, `/bye`, the captures. Args name protocols (default V22bis V34 V32bis:nov8;
  `auto` offers everything both sides and settles on V.90; `P:nov8`, as in the
  default one, runs both ends without V.8, answer.js with `--v8 off`). A result from a REAL
  modem is the tool's captures: tools/sip/captures/<time>_<proto>/{rx,tx}.wav,
  call.log — rx is what the modem sent, exactly as the ATA carried it.
- **`tools/bridge/bmbm.js` — BinModem against BinModem** through the same line
  model (`CONDS='[{...}]' PROTO=v34 node tools/bridge/bmbm.js`). The control for
  any new line condition: if two BinModems cross a line ours cannot, the line is
  fair and the gap is ours. Both run at BinModem's own +3 dBm0, 13 dB hotter than
  a modem. So for a RATE comparison against a call run with `bmOutDb: −13`,
  give bmbm a `noiseDb` 13 dB lower. Without that, BinModem's "33 600 on 12/2"
  was 24 000 at an equal SNR. And compare the same FILTER: any `disperse`, even
  `{ tiltDb: 0 }`, applies the 150–3800 Hz band, which alone costs V.34 a rung. A condition's `echo` (linear) and `echoDelay`
  (samples) give each BinModem its own hybrid, for a 2-wire line. `PROTO=v32bis` needs `SECS=16` (BinModem's answerer
  sends V.25's full tone), and `MAX_RATE=<bps>` caps both ends' offer through
  bmpeer's `--max-rate`. Our side forces a rate with `setMaxRate()`; V.32's
  trellis mode needs `setTrellis(true)` here and `--v32-trellis` on bmpeer.
- **`bridge-line-check.js` and `echo-check.js`** — the bridge's line model and the
  echo canceller, each on its own with nothing built. A 2-wire call that fails is
  then never a line that is not what its options say, or a canceller that cannot
  learn the echo it was given. `peer.js`'s line options are `lossDb`, `noiseDb`,
  `line: '2wire'` with `echo`/`echoDelay`/`bmEcho`, `ppm`, `bmLevelDb`, and
  `disperse: { tiltDb, edgeDelayMs, lowHz, highHz }`. The band defaults to
  150–3800 Hz on purpose: 300–3400 makes V.34's S at 3429 baud invisible. Use
  `bmLevelDb: -13` on any 2-wire line: bmpeer puts BinModem out at about +3 dBm0
  and every transmitter of ours is at −10 (`LineLevel.js`).
- **`v34-encoder-vector-check.js`** — `V34Coder` against BinModem's V.34 encoder,
  point for point, from a committed vector (`tools/tests/vectors/
  bm-v34-encoder.json`), so it needs no Rust and runs everywhere. A second vector
  (`bm-v34-encoder-features.json`, from `examples/v34_encoder_features.rs`) holds
  what a far end's MP may select for our transmitter: 32/64-state trellis, Θ,
  expanded shaping and precoding, to six decimals. EXACT: lattice
  points, at every rate on V34Mapper's ladder. Regenerate with
  `tools/bridge/examples/v34_encoder_vectors.rs` only when the pinned rev moves or
  the ladder grows, and read the diff: cases already there must come back
  byte-identical. CLAUDE.md rule 1 applies to a vector.
  `examples/v34_bm_selfloop.rs` (BinModem's encoder into its own decoder) and
  `v34_energies.rs` are the component checks to reach for when BinModem rejects
  a rate.
- **`v32bis-viterbi-check.js`** — `V32bisViterbi` against V32bis.js's own
  transmit chain (Table 1, Figure 1, each coded rate's figure) through Gaussian
  noise, held against the slicer at noise where the slicer errs. Its negative
  control is another 8-state code, which must err even at low noise. It also
  holds Figures 2-1 to 2-4 against BinModem's `trellis.rs` tables, read from
  cargo's checkout of the pinned rev, and says SKIP when that is not fetched.
- **`twowire-check.js`** — 2-wire mode and the clocks under it: TwoWire's line
  and ClockPair's hold each on their own (an impulse back at its delays and
  losses, a sample held until its transmit instant), then whole calls over the REAL-TIME pump with
  dsptest2's jitter, every protocol's canceller figures asserted, and V.32bis
  with its canceller held off as the negative control. No Rust; about four
  minutes.
- **`v32-retrain-check.js`** — §5.5/§7 retrain, SynthLink against SynthLink, no
  Rust: `RetrainWatch` on synthetic AC and AA (fires past 128 T, never on its own
  role's signal), then calls through a noise burst. It uses `peer.js`'s
  `lineDirection`, which is plain JS. bm-v32 holds the same against BinModem,
  through `call()`'s `worse: { at, until, noiseDb, only }`, a line that degrades
  mid-call (`only: 'bm'` degrades just BinModem's side, so it is BinModem that
  retrains).
- **`v34-retrain-check.js`** — §11.5 and §11.6, SynthLink against SynthLink, no Rust: the
  far-tone watch alone (more than 50 ms, never its own role's tone, never tone A's
  1800 Hz guard alone, which §10.1.2.1 sends louder than tone A), then calls with
  either end asking and through a noise burst, then renegotiations begun by either
  end. bm-v34 [9] and [10] hold the same against
  BinModem: bmpeer's `--retrain-at` / `--renegotiate-at` ask BinModem's API, as it
  never retrains by itself, and `call()`'s `at: [[secs, fn(synth)], ...]` asks
  ours.
- **`v90-encoder-vector-check.js`** — `V90Coder` against BinModem's V.90 encoder
  (§5.4), codeword and sign, from `tools/tests/vectors/bm-v90-encoder.json`, at
  Sr 0 to 3 and lₐ 0 to 3, plus BinModem's frames through our decoder. No Rust.
  Regenerate with `tools/bridge/examples/v90_encoder_frames.rs`, fed the CP bit
  strings our analogue modem builds, only when the pinned rev moves.
- **`v90-retrain-check.js`** — §9.5, two whole modems with LAPM through Handshake,
  each end asking: both retrain on fresh instances and the text after crosses over
  the same V.42 link. bm-v90 [3] holds it against BinModem with an adapter that
  swaps instances as Handshake does (bmpeer's V.90 has no V.8).
- **`v90-reneg-check.js`** — §9.6, two whole modems with LAPM: the analogue
  modem asks for a lower downstream, the digital modem for a lower upstream, both
  in place with no retrain, text exact after; and a digital modem whose Rd goes
  unanswered retrains (§9.6.1's 5 s). bm-v90 [4] holds the digital modem's half
  against BinModem's analogue modem, either end asking (bmpeer `--renegotiate-at`
  now reaches its V.90 analogue modem, in bit/s).
- **`v90-route-check.js`** — V.90 over a digital route that alters codewords
  (`tools/bridge/v90net.js`: law, robbed bit, pad), two whole SynthLinks with
  LAPM: the analogue modem learns the route from its DIL (`V90Dil.js`) and holds
  each route, and V90Dil's choice on its own. bm-v90 [5] holds it against
  BinModem's DIGITAL modem (bmpeer `--proto v90 --role answer`, with `--rbs N`,
  `--pad DB`, `--alaw`), [6] our digital modem on an A-law network.
- **`v34-mean-energy-check.js`** — V34Mapper's MEAN_E_TABLE equal to the
  computation it replaced (meanEnergyComputed), every configuration. The table
  exists for CPU: ~90 ms a configuration, paid per rung of every rate estimate.
- **`v8-check.js`** — V.8's LAPM octet (Table 6) at its literal value, through
  the parser, and two V8Sequencers settling it only when CM and JM both say it
  (§7.4). It sets `protocolPreference` first: the originator picks from the
  shared config. It also holds the CJ rules: read the moment it lands after a CM
  cut short after its sync (a 4-byte wait in the parser delayed it 200 ms), sent
  after a whole CM octet (§8.2), and replaced by 200 ms without CM (§8) when the
  line loses it. And two JMs that differ only in the LAPM octet do not count as
  identical (it fell outside the compared bytes, behind three modulation octets).
- **`v8-skip-check.js`** — a call with V.8 off (`enableV8: false`) and/or V.42 off,
  as config/site.json's `webSkipV8Protocols` / `webSkipV42Protocols` make a browser
  call. Both ends set it, as main.js and server.js do per call: the setting is not
  negotiated. No V.8 signal from either end, the answerer opening on plain ANS (V.32
  and V.32bis on their own tone), both ends up within a second, and V.34/V.90
  keeping V.8 whatever the setting. Cold children, four at a time; `ONLY=`.
- **`bm-nov8.js`** — the same no-V.8 calls against BinModem, both roles, V.42 on
  and off. BinModem KEEPS its V.8 (bmpeer's V.21/V.22 peers always run it; V.32's
  takes `--v8`), and must report "V.8: no negotiation": an automode modem meeting
  an old one. V.32/V.32bis also run against bmpeer with no V.8. `wholeModem(role,
  proto, { v8, v42 })` is how a `bm-*` harness sets the per-call switches. With
  our V.42 off and BinModem calling, its ODP arrives as DC1s, the last possibly
  cut at T400; the harness allows exactly that and nothing else ahead of the text.
- **`v22-level-check.js`** — V.22 and V.22bis between two whole SynthLinks at
  −42 dBm0 each way, 1 dB inside §4.4's floor: both rates, both roles, LAPM, text
  exact; and nothing connects at −50. SynthLink is the far end because
  BinModem's V.8 signals are 9 dB under its data, under −48 at that level.
- **`v34-viterbi-check.js`** — `V34Viterbi` against `V34Coder` with Gaussian
  noise of a known σ. The NOISE is the point: with none, a decoder that ignored
  the code would also be exact. Its negative control puts V0 one 4D symbol out,
  and that decoder must err.
- **`v34-superframe-check.js`** — Table 12 at its printed digits, and the
  inversions read back off TRANSMITTED points with an independent Figure 10
  encoder. Not a round trip: both our ends use the same superframeV0, and the
  Viterbi decoder reads U0 through it, so a loopback passes with any V0 they share.
- **`uitest.js`'s `boot()` takes `clientId` and `session`** to exercise Drive
  sync: it substitutes the meta tag and plays GIS and Drive itself, counting
  token requests in `window.__gis`. Nothing reaches Google.
- **`uitest.js`, `boxjointest.js`, `urltest.js`** — need Playwright
  (`npm install --no-save playwright-core`, `PW_CHROMIUM=` to point at a
  binary). They serve `public/` from memory, so no WS-listener hang.
- **A browser harness that intersects samples across the cursor blink must time
  the gaps INSIDE the page.** Driving them from Node adds CDP serialisation cost
  to every interval, which turned a correct 350 ms rule into a 600 ms one and
  produced a flake blamed on the re-flow code for several sessions. The span
  must exceed the 500 ms ON time, not the 1000 ms period.
- **`clicktest.js`** — the mouse path without a browser: `cellAt` on a synthetic
  `this` (both the constant-pitch and the edge-table paths), and the menu-key,
  URL, blank-cell and text-entry predicates extracted from `public/main.js` by
  name. Rename one and it throws rather than testing a stale copy.
- **`embedtest.js`** — the embed builders and the share panel's embed view, no
  browser. Extracts `buildEmbedURL`, `embedConnectValue`, the two snippet
  builders and `fillSpeeds` from `public/main.js` by name, and reads the header's
  speed menu out of `index.html` rather than restating it, so a protocol added
  there is exercised without touching the harness. It asserts the snippets as
  STRINGS, which is why the next one exists.
- **`embedhosttest.js`** — the snippet as MARKUP, needs Playwright. It reads the
  snippet out of the running wizard rather than restating it, pastes it into a
  stub third-party page and checks a terminal boots in the frame at the right
  destination and speed. A snippet can pass every string assertion and still
  render nothing; only a browser parses entities. It also pins the default box,
  including that the on-screen keyboard shrinks the terminal rather than giving
  the frame a scrollbar — see the watch-out in HANDOFF.md.
- **`xfertest.js`** — the transfer engines. Reads in three parts and the ORDER is
  the point: the CRCs and the block/ZDLE framing are asserted against their
  published check values and at literal bytes FIRST, then the state machines
  round-trip, then `lrzsz` is driven as a real peer in both directions. Only that
  last part can fail on a misread of a protocol rather than on a disagreement
  with ourselves, which is the `bell103capturetest` role. Needs `lrzsz`
  (`apt-get install lrzsz`) and SKIPs cleanly without it — it is not counted as a
  pass when it skips. XMODEM's CRC-16 is MSB-first 0x1021 and is NOT
  `BitFrame.crc16`; §1 keeps the reflected form as a negative control.
  Its clock-driven section is the one to read before changing a receiver: the
  offer has to stop on the FIRST BYTE of a block, and a harness that feeds a
  whole block at once cannot see that it does not.
  `tools/datasource/ymodemg-birdenuf-*.txt` are real-board captures replayed
  line by line; a board that is not lrzsz is the only peer that has found the
  G bugs. `TailDrain` is asserted there too.
- **`?xferdebug=1`** records a live transfer both directions and downloads it as
  a text dump. Off by default. It is how a real board's misbehaviour gets into a
  harness, which is the only way the YMODEM-G re-offer bug was ever going to be
  found.
- **`gdrivetest.js`** — the Drive sync, with no browser and no network. `GDrive`
  takes its script loader, fetch, clock and the Google identity object as
  options, which is the seam. What is asserted is the three properties the design
  rests on: an add is never lost, a MISSING merge base degrades to additive-only
  (so the safe behaviour is the failure mode), and a 412 comes back as a conflict
  to re-merge rather than a force.
- **`txflowtest.js`** — `txPending` on every protocol, and the pause/resume rule
  extracted from `server.js` by name. Deliberately NOT a round trip: whether two
  ends agree says nothing about whether the depth is in the unit the transport
  compares against a threshold, which is the only thing here that can be wrong.
  Note the three framing divisors it pins — 10, 11 and 1 — and that V.90 is
  asserted per ROLE, because the analogue modem's queue lives in its V.34
  instance.
- **`throttletest.js`** — `lib/throttle.js` on a clock the harness owns. A
  real-clock test of a rate limiter is a flake generator and takes as long as the
  traffic it paces; the `clock` option is the seam and exists for this. The
  WIRING is asserted in `directtest.js` instead — a pacer proved in isolation
  says nothing about which sockets it was attached to.
- **`sysoptest.js`** — the sysop page's gate and routes, plus scrypt round-trip.
  Writes a scratch `config/site.json` and restores it. It cannot put a call on
  the wire, so the REGISTRY is asserted in `directtest.js` instead — a suite with
  no sessions can only check that the list is empty.
- **`bustest.js`** — the audio bus in Node, no browser, on a clock it controls.
  Extracts `monitor` and `tones` from `public/main.js` by name, so renaming
  either throws rather than testing a stale copy. Its stub sinks take `(l, r)`
  and must SUM them: a double that kept only the left channel reads a tx carrier
  14 dB down and looks like the pump dropping samples. Its last section drives
  the real `_makeSink` at 48 kHz — the only thing that exercises the resampler —
  with a ramp on one channel and its negative on the other, so any per-channel
  drift shows up as `l + r` departing from zero.
- **`phasetest.js`** — the `phase` event and the status-line labels. Drives a real
  connect per protocol and asserts the SEQUENCE of reported signals, then holds
  `HANDSHAKE_LABELS` (extracted from `public/main.js` by name) against what the
  DSP actually emits, in both directions: a reported signal with no label is a
  status line that goes quiet mid-handshake, a label for nothing is a dead entry.
  It also asserts that no protocol delivers bytes before data mode and that both
  ends come up together. Expect V.90's calling side to report INFO0a, not INFO0c —
  the analogue modem plays the ANSWER modem's part in §9.2.
- **`sessionresettest.js`** — `resetEmulation()` extracted from `public/main.js`
  by name and run against the real Terminal and all three parsers, each left
  dirty the way a board leaves it. The WIRING (hang-up, redial) is `uitest`'s,
  through pixels: an inherited reverse paints the next board's clear-screen.
- **`atasciitest.js`** — the ATASCII tables, the face read cell by cell (the
  high half must invert the low), every control code, ESC mode and the keys,
  then `nebbs-atascii.bin`'s screens. Named keys are asserted as WIRE bytes,
  through the encoder, which is how `main.js` sends them.
- **`directtest.js`'s simulated sections** — the server half of high-traffic
  mode: no DSP, no early dial, the floors paid even when a client announces every
  step in one tick, the pacer built at the protocol's rate, and the modem path
  unchanged with the key at 0. `/status.json` is asserted over real HTTP, because
  `uitest` has to stub it and stubbing it is how its one shipped bug got out.
- **`bell103capturetest.js`** — our Bell 103 demodulator against a real recording
  carrying a known sentence. The only thing here that can fail on a wrong FSK
  constant: with mark and space swapped the loopback still connects and still
  passes data, and only this goes red.
- **`sinktest.js`** — the sink in a real browser, needs Playwright. It loads the
  page from BOTH a loopback and a non-loopback address of the machine, because
  browsers treat those as secure and insecure origins and audio APIs differ
  across that line. A harness that only loads 127.0.0.1 cannot see a failure
  every phone on the LAN would hit. No non-loopback address → it reports SKIP.
- **`logtest.js`, `sitetest.js` and `idletest.js` write a scratch `config/*.json`
  and restore the real one on exit.** If one dies mid-run — or if it ran before
  the examples were copied into place, so there was nothing to restore — check
  that file before wondering why the server logs somewhere odd.
- **A harness that dials ANY loopback address needs
  `--allow-private-ips=127.0.0.0/8`.** Non-public destinations are refused as a
  constant in `lib/netguard.js`; there is no config key, and the flag is the only
  way past it. `directtest.js` pushes it onto `process.argv` before requiring
  `server.js` (netguard reads argv once, at load); `idletest.js` passes it to the
  child it spawns; `tools/echo-bbs.js` prints the invocation it needs. Moving a
  mock BBS elsewhere cannot substitute — every address on this machine is
  loopback or RFC1918.
- **A scratch config a harness writes must be COMPLETE and valid.** An unknown
  key, a missing file, a boolean written as a string: all fatal, both files. A
  harness that writes a partial `logging.json` gets a server that will not start
  rather than one running on defaults.
- **A harness that dials loopback through telnet bypass hits the gates.** Bypass
  only dials boards the directory offers, and only once server-wide per interval
  (config/site.json) — so back-to-back bypass dials in a harness are SLOW, not
  broken, however many fake clients they come from. `directtest.js` wraps `lib/bbslist` and `lib/site` at
  `Module._load` to supply both; `idletest.js` turns the gate off in the scratch
  config it already writes. Never reach for the operator's real config or
  `curated.txt` to get a test through. Note `directtest.js` DOES read the real
  `config/site.json` for the port policy, so emptying `blockedPorts` fails it.
- Several harnesses **extract functions from `public/main.js` by name** — it
  can't be required, it runs against a live DOM. Rename one of those functions
  and the extraction throws rather than testing a stale copy.
- **A real browser↔`server.js` WS check must run from a genuine shell outside
  the sandbox**, then point `tools/jitter-repro.js PROTO=<name>` at it.

### Time budget

`dsptest2` sizes its own budget per protocol, so all ten pass in one batch with
no `SECS` — 300 bps genuinely needs ~13 s for banner+echo and that is not a
flake. Set `SECS` only to squeeze deliberately. Sandbox wall-clock is still tens
of seconds, so **split the ten across a few calls**.

## Tooling outside tools/tests/

`fontaspect.py` mints an aspect-scaled `.ttf` into `tools/datasource`;
`shadefix.py` re-pitches ░▒▓ in a nine-wide font so a run of them tiles;
`atasciisubset.py` mints the ATASCII face and its inverse half (needs
`skia-pathops` too; `--check` compares it to SyncTERM's `allfonts.c`);
`topazsubset.py` cuts the Amiga face down to its 256 codepoints and stretches Y
to the aspect an Amiga displayed; `mkwoff2.py` makes the shipped `.woff2`. All run BY HAND, none on any test path,
and all need `pip install fonttools brotli`. **If you edit a glyph, move its
`hmtx` lsb with it** — a mismatch against `glyf`'s `xMin` silently shifts the
glyph in its cell, and it cost a round of work.

`sysoppass.js` mints the `sysopPasswordHash` line, prompting with the echo off —
it takes no argument, because an argument is in `ps` and in the shell history.

`probe.html` is the device probe. `v29-proto.js` / `v29-stream.js` are the
scaffolds a next protocol starts from. `echo-bbs.js` is an offline telnet peer;
`update-bbslist.js` and `blacklist-probe.js` maintain the directory.

## Building the browser bundle

`npm run build` (esbuild) needs the **native binary for this OS**. The repo's
`node_modules` may ship a win32 esbuild. Fix without touching `package.json`:

```bash
npm install --no-save @esbuild/linux-x64@0.23.1   # match the installed version
npm run build
```

Output: `public/dsp-bundle.js`, IIFE global `SynthModemDSP = { ModemDSP, Buffer,
config }`. **Rebuild after ANY change under `vendor/src/dsp/` or the browser
gets stale DSP.** The bundle is NOT minified — comments and names survive — but
esbuild rewrites `class Foo extends Bar` into `var Foo = class extends Bar`, so
confirm a class is present by driving it, not by grepping for its declaration.

## Browser-path safety: NO Node-only refs in the DSP

Anything reachable from the browser (originate side) must have **no**
`process.*`, `fs`, `os`, `path`. Such a ref works in Node and silently crashes
the browser bundle — looks like "server connects, browser doesn't". After any
`vendor/` change, rebuild, then run:

```bash
node -e "const fs=require('fs');const B=new Function('process',fs.readFileSync('public/dsp-bundle.js','utf8')+'\nreturn SynthModemDSP;')(undefined);const {ModemDSP,config}=B;config.modem.native.protocolPreference=['V32bis'];config.modem.native.v8ModulationModes=['V32bis'];const o=new ModemDSP('originate');o.start();for(let i=0;i<200;i++)o.receiveAudio(new Float32Array(160).fill(0.05));o.stop();console.log('browser path OK');"
```

## Config is a shared singleton

`vendor/synthlink-config.js` (and the bundle's `config`) is mutated per-call
(`config.modem.native.protocolPreference = ['V32bis']`) just before DSP
construction. Both ends in an in-process test share it — set once per test, in
the same tick you construct the DSP.

## Local audio: one bus, one sink

Everything the page can make a sound with — carrier both directions, dial tone,
DTMF, ringback, the handset clip — is PCM at `SR`, mixed into `monitor`
(`public/main.js`). The oscilloscope and spectrum read it; so does the speaker.
There is no second path and no AnalyserNode.

- **The bus is a PAIR of rings, `busL`/`busR`, and it is still one bus**: every
  writer writes both and every reader reads both. The two directions are panned
  apart because the transport is a 4-wire equivalent, so which modem is
  transmitting is real information. `BUS_PAN` holds the gains.
- **Panning is CONSTANT GAIN — gL + gR = 1 — not constant power.** That is what
  makes `busL[i] + busR[i]` identical to what the single ring held, so the scope,
  the spectrum and any mono output device are unchanged to the sample. Constant
  power would sum a centred clip 3 dB hot and move the trace. `dropClip` must
  un-mix with the clip's OWN pan or it leaves equal and opposite residue the sum
  hides.
- **The sink is 1-in, 2-out, with ONE queue and ONE cursor carrying both
  channels.** Two resamplers stepping independently would accumulate different
  rounding and walk apart — the same class of fault as the re-anchoring that used
  to click. A device that grants only one output channel gets the sum, never one
  direction.

- Positions are ABSOLUTE sample indices from the start of the call, `% BUS_LEN`
  to index the ring. `playPos()` is the sample being heard, run off the wall
  clock, so it advances whether or not the AudioContext does — which is why the
  scope works with the speaker muted, suspended, or never started.
- The sink is a **ScriptProcessor** pulling one continuous stream, resampling
  `SR` into the context's rate. Do not go back to scheduling buffer sources:
  boundaries between them slip a sample, and a cursor that re-anchors when a
  refill runs late steps the waveform mid-carrier. That was the Chrome crackle.
  AudioWorklet was tried and dropped — it is secure-context only, so it does not
  exist on a plain-http origin, and its position reports lagged the trace behind
  the audio.
- Nothing may be written at or below the post frontier: those samples are gone.
  A writer that falls behind resumes ahead of it, dropping frames **for
  listening only** — the demodulator is on the other side of the bus and gets
  every sample. The speaker can never affect the link.
- Nothing is handed to the sink while the context is not running, so no backlog
  can accumulate to be dumped on the visitor's first touch.

## Debugging DSP: instrument the bit chain, not the audio

Isolate layers rather than staring at samples:

1. Pure scrambler+framing+descrambler+UART chain, no DSP — verifies bit logic.
2. TX-scrambled vs RX-recovered bits, aligned by best-offset, with **per-symbol
   (mod N) error rate** — a periodic error points at a bit position; a broadband
   error means the receiver is decoding noise or silence.

Add temporary `this._dbg`-gated hooks, then remove them (`grep _dbg`).

Known symptom→cause: a repeating single-byte flood = receiver decoding trailing
silence as data. **A perfectly clean all-ones descrambled stream** usually means
the receiver is frame-misaligned, not that the peer is idle — descrambling
constant-1 input yields constant 1. Dump transmitted vs received symbol vectors
for one frame; a half-preamble/half-data vector names the bug immediately.

Golden test for scramblers: V.32bis §5.2.3 — scrambling ones with GPC from the
zero state must yield `11 11 11 11 11 11 11 11 11 00 00 01 …`.

## Adding a protocol (checklist)

1. **Read the spec properly first.** PROTOIMPROVE.md — asked normally, the
   retrieval *reconstructs* tables and returns confident wrong values. Demand a
   literal transcription or an explicit refusal, one table per call, and
   cross-check against the spec's own formulas.
2. Build the spec-defined blocks as **standalone, round-trip-verified
   components** before wiring anything (`v34-*-check`, `v90-*-check` are the
   pattern).
3. Get it working originate↔answer in a protocol-unit loopback. Watch for
   answer-side-only assumptions (guard tone, detection heuristics, wall-clock
   gates).
4. Wire it — **five** places: the class, `Handshake.js` (require + `PROTOCOLS` +
   V.8 wiring + `ready` branch), `server.js` `PROTOS` (miss this → silent V.21
   fallback; lib/site.js's `WEB_PROTOCOLS`, the names its V.8/V.42 lists take, too), `index.html` `<select>`, and **`MS_COMMANDS` in `public/main.js`**
   (automode 1 if it runs V.8, else 0; a menu entry with no row there makes `AT+MS=<yours>` answer `ERROR`; a row
   with no menu entry is worse — it resolves and blanks the `<select>`, so the
   two move together in both directions, including when one is REMOVED). **Prefer real V.8 to a `want<X>`
   bypass** — map the name in `V8.selectProtocol`, advertise its bit in
   `V8Sequencer._buildModes`, and add `setV8Complete()` if the class emits its
   own answer tone, or the second tone trips the peer's acquisition. Only V.29
   and Bell 103 bypass, each for a stated reason — and Bell 103's is that V.8
   has no bit for it to advertise, which is not a reason any new protocol has.
   A bypass takes V.29's shape (both roles straight to the protocol), never the
   forced-protocol path, which paces the answer side and not the caller.
5. `npm run build`; run the browser-path safety check; `node
   tools/tests/attest.js`; full-stack with `ONLY=<X>`; regression the others;
   confirm through the bundle (`PROTO=<X> node tools/tests/bundle-smoke.js`, and
   with `TWOWIRE=1` for 2-wire mode's line and `CONTEND=1` for a busy main thread).
6. Update HANDOFF.md and PROTOCOLS.md; move history to DEVLOG.md; add anything
   left unverified to PROTOIMPROVE.md rather than leaving it in a code comment.

## Adding a board-specific font (checklist)

For a board not drawn against CP437 — an Amiga board, say. **FONTS.md §11 is the
authority**; this is the shape of it.

1. **Capture the wire bytes** (SyncTERM `Alt-C`, ANSI/raw). A screenshot cannot
   tell you the encoding and a guess at it is silently wrong.
2. Identify the charset and the FACE from that capture — the face by diffing
   against the bitmaps in SyncTERM's `src/conio/allfonts.c`, not by filename.
3. Derive the ASPECT from the machine, correct it offline in the asset, and
   prefer scaling Y (X-only `hmtx` cannot then desynchronise from `glyf`).
4. Subset, `tools/mkwoff2.py`, registry entry with `charset` and `hidden: true`.
5. `node tools/tests/ttftest.js` and `altfonttest.js`; `boxjointest` for the
   fonts already there. A new font must move NOTHING for the existing ones.
6. Credit it in `public/about.html` — served is served, `hidden` or not — and
   PROVENANCE.md. Then HANDOFF.md and FONTS.md.
