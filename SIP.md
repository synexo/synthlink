# SynthLink — SIP calling (plan)

**Status: a plan, nothing built.** Two goals:

1. **Inbound SIP:** a caller with a real modem behind a SIP line (an ATA such as a
   Linksys SPA, or a SIP provider account such as sip2sip) dials SynthLink, our
   modem answers, and the caller reaches listed boards through a menu — boards
   reached by telnet, or boards reached by phone (goal 2).
2. **Outbound SIP:** SynthLink's own modem places a SIP call to a board — to a SIP
   address (for example a sip2sip user), or through a paid trunk to a real
   dial-up BBS on a phone line, with the trunk's credentials kept server-side.

Both web users and inbound SIP callers can reach either kind of board.

When this ships, its content moves to PROTOCOLS.md / README.md / HANDOFF.md as
usual, and this file goes to DEVLOG_HISTORICAL.md.

---

## 1. What exists today

- **`tools/sip/answer.js`** (development only, ~485 lines) answers a SIP call
  with SynthLink's ModemDSP exactly as `server.js` runs it, clocked by the
  gateway's packets (`start({ txClock: 'external' })` + `clockTx`), and already
  bridges to a BBS with `--telnet host:port`. Every protocol has connected
  through it to a real Conexant modem behind a Linksys SPA2102 (PROTOCOLS.md
  §0.1).
- **`tools/sip/lib/`** — synthmodem's SIP layer (SipServer, SipParser, SipDialog,
  PublicHostResolver, logger), GPL-2.0-or-later, same author, compatible with
  the repo's GPL-3.0-or-later. It is a **UAS only**: it answers calls; `REGISTER`
  is accepted as a no-op; it cannot place an INVITE; it has **no digest
  authentication** in either direction.
- **`lib/Rtp.js` has no jitter buffer.** Packets go to the modem as they arrive,
  with a short reorder window and a loss filled as silence. Correct on a LAN
  (the owner's bench); not on the internet.
- `server.js` loads none of it. The telnet proxy, the directory
  (`lib/bbslist.js`), the dial policy (`lib/netguard.js`), the pacer, session
  limits, logging and the sysop page all exist for web calls.

## 2. Decisions taken

- **No audio bridge.** Relaying RTP between an inbound caller and a phone-line
  board (so the two real modems train end to end, with no modem on our side)
  would need callers to dial a particular number per destination, with a dial
  plan that sends those digits to us. Not offered.
- **Inbound callers dial one address** — `modem@<our host>`, e.g. an SPA dial plan
  `(*xx|<:modem@bbsdial>S0)` with our domain or IP, or the equivalent SIP URI
  from a provider account. Our modem always answers; the caller chooses a board
  from our menu.
- **A board reached by SIP is a destination type**, alongside a board reached by
  telnet. Web users and inbound SIP callers reach it the same way.
- **One server-side modem per SIP leg, never a browser modem in tandem.** A web
  user calling a phone-line board does NOT run browser modem → server modem →
  server modem → board. The web link carries data (as bypass and high-traffic
  mode already do) and the real call's audio is copied to the browser for
  listening only.
- **An inbound SIP caller reaching a SIP board is double termination**, and that
  is unavoidable: their modem trains with our answering modem (to see the menu),
  our calling modem trains with the board, and we relay bytes.

## 3. Architecture

### 3.1 Call shapes

| Caller | Board | Server modems | Audio to the caller |
|---|---|---|---|
| Web user | telnet | 1 answering (today), or none (bypass / high-traffic) | browser's own modem pair, as today |
| Web user | SIP / phone line | 1 calling | the real call's audio, copied to the browser, listen only |
| Inbound SIP | telnet | 1 answering | their own modem's speaker |
| Inbound SIP | SIP / phone line | 1 answering + 1 calling | their own modem's speaker (they hear our handshake, not the board's) |

### 3.2 One relay, two destination types

The server's session code gains a destination abstraction with two
implementations, shared by web calls and inbound SIP calls:

- **TelnetDestination** — today's path: `lib/telnet.js`, the board dialled when
  the link comes up, `escapeIAC()` on payload only.
- **SipDestination** — a calling ModemDSP on an outbound SIP leg; `connected` is
  the far modem's CONNECT; bytes in and out as a socket's would be.

Each has the same contract: open, write, data, backpressure (pause/resume),
close, and a failure reason. The caller side is likewise one of: a browser modem
(audio over the WebSocket), a browser in bypass/high-traffic (bytes), or an
inbound SIP leg (our answering modem).

### 3.3 Flow control between two modem links

A 2400 bit/s caller relayed to a 14 400 board (or the reverse) needs
backpressure both ways. Apply the `modemFlow()` rule at each modem: depth
MEASURED in `txPending`, pause the source at ten seconds of carrier, resume at
five. Never a rate cap (see the backpressure watch-out in PROTOCOLS.md §9).

### 3.4 Audio to a web user on a SIP board

- **The stream:** the RTP payload is already G.711; forward the octets unchanged
  (8 KB/s per direction) and decode in the browser, rather than 16-bit PCM.
- **Two streams on one WebSocket.** Bypass frames are not self-describing (the
  mode disambiguates), so payload and audio need a one-byte type tag (or
  similar). A flag in the dial message keeps old cached pages working.
- **Into the existing bus, listen only:** our calling modem's transmit and the
  board's audio are the bus's two panned directions, so the scope, spectrum and
  speaker work unchanged; late audio is dropped as the bus already does and never
  touches the data path.
- **Stop at CONNECT** by default, as a real modem's `ATM1` speaker does —
  almost no bandwidth for the rest of the call.
- **Call progress is real:** the provider's ringback or busy arrives as early
  media (183). The browser may still play its local dial tone and DTMF first,
  then hand over once the call is ringing.
- **Status line:** the server modem's `describe()` signal names, sent to the
  browser as messages; the labels already exist.

### 3.5 The inbound caller's menu

- Plain ASCII to start: the caller's terminal is unknown (SyncTERM, Telix, a C64
  program). Terse pages — a 300 bit/s caller sees about 30 characters a second.
  PETSCII/ATASCII callers are a later question.
- Paginated listed boards (both destination types), pick by number; optionally a
  typed `host:port` under the same rules as the web's manual destination
  (address policy, `blockedPorts`, listed-only if the operator requires it).
- Then the relay; hang-up or the board closing ends the call with the modem's
  normal cleardown.

### 3.6 Placing calls (UAC)

New in the SIP layer: INVITE out, provisional and final responses, early media,
CANCEL, BYE, re-INVITE handling, **digest authentication (401/407)**, and
**REGISTER as a client** (to a trunk provider, and optionally to a sip2sip-style
account so that callers can reach us through it).

### 3.7 Internet paths

- **A jitter buffer** in front of the modem: playout depth, losses as silence,
  drift handled while keeping the modem clocked by the network (the external
  clock stays; the buffer only absorbs arrival variation).
- **Realistic speeds:** over consumer VoIP, V.22bis and V.32bis are the practical
  ceiling for most callers; V.34 is hit or miss. V.90 needs an unbroken G.711
  digital path (no transcoding) and a digital modem at one end — only inbound
  callers to our own modem can get it, and only on clean paths.
- **A phone-line board through a trunk** is the hardest line this modem will have
  met: provider transcoding, comfort noise, jitter, and real line echo (the echo
  canceller finally matters). The trunk must be G.711 only, with VAD/comfort
  noise and T.38 off.

### 3.8 Answering callers that send no V.8

Pre-1996 modems, or modems forced to V.32/V.32bis/V.23 with automode off, send
no CM. Handshake's V.25 probe chain tries only V.22bis, V.21 and Bell 103, so
those callers fail today (HANDOFF.md item 3). For public dial-in this becomes
required: a real automode answerer listens for every caller's signal at once
(V.32's AA at 1800 Hz, V.22bis's USB1, V.21's and Bell 103's marks, V.23's
390 Hz back channel).

## 4. Security, fraud and privacy

- **A public SIP port attracts scanners** (SIPVicious and similar). Answer only
  the configured user; rate-limit INVITEs per source; cap concurrent SIP calls;
  every inbound call costs a full server-side modem.
- **CPU:** an inbound SIP caller reaching a SIP board costs two server modems.
  These calls cannot be offloaded to the browser as high-traffic mode does; they
  need their own concurrency cap.
- **Toll fraud on a paid trunk is the main risk.** Mandatory:
  - destinations only from the configured whitelist — never a typed number on the
    paid trunk;
  - per-number and global rate limits, maximum call length, a daily spend cap;
  - visibility on the sysop page;
  - **inbound SIP callers are effectively anonymous**, unlike web users behind the
    site: per-source limits (SIP source address and From), and optionally a PIN
    or allowlist before the menu offers paid-trunk boards. A policy choice for the
    operator; the code supplies the hooks.
- **Credentials:** trunk credentials live in server config only and never reach a
  browser. User-entered SIP credentials (e.g. a visitor's own sip2sip account)
  transit the server: TLS required, never stored, and **`public/privacy.html`
  changes before that code ships** (HANDOFF.md watch-out). Logs must not record
  them.
- **Provider terms and regulation:** check the trunk provider's terms on modem and
  data calls, and whether offering outbound phone calls has regulatory
  implications where the service operates.

## 5. Configuration (proposed, not final)

All under the strict loader (`lib/configload.js`): unknown keys fatal, absent
means off, so existing deployments upgrade without edits.

- `sipEnabled` (bool), `sipBind` (address:port), `sipPublicHost`, `sipRtpPorts`
  (range), `sipUser` (the user inbound callers dial, default `modem`).
- `sipMaxCalls`, `sipMaxRelayCalls` (two-modem calls), per-source INVITE limits.
- `sipTrunks`: name → registrar/proxy, username, password (secret; the file's
  permissions matter), codec forced to G.711, caller ID.
- SIP boards in the directory: a destination type for `config/curated.txt` (or a
  sibling file) naming a trunk and a number, or a SIP URI; included in the
  directory for both web and inbound callers.
- `sipUserAddresses`: whether users may enter SIP addresses (and credentials),
  with an address/port policy mirroring the telnet one.
- Fraud limits: per-number and global calls per hour, maximum minutes per call,
  daily minutes cap.

## 6. Plan

Order chosen so each phase is useful on its own and the riskiest (paid trunk)
comes last.

| # | Phase | Size (sessions) |
|---|---|---|
| 0 | Prerequisite hygiene: the `npm test` runner and the `tools/tests` consolidation (HANDOFF.md items 1–2), since all of this adds harnesses | separate |
| 1 | **Inbound, LAN:** move the SIP answer path into the server (config, limits, logs, sysop, dial counts), the destination abstraction with TelnetDestination, the ASCII menu. Test with the owner's SPA on the LAN | 3–4 |
| 2 | **Jitter buffer** and a remote test (the SPA over the internet; a sip2sip account calling in) | 1–2, plus tuning |
| 3 | **The no-V.8 answerer** (§3.8) | 1–3 |
| 4 | **Public-port hardening** (scanner limits, CPU caps) | ~1 |
| 5 | **UAC:** INVITE out, digest auth, REGISTER client | 2–3 |
| 6 | **SipDestination:** the calling modem as a destination, two-sided flow control, audio to web users (§3.4), inbound-SIP-to-SIP-board relay | 2–3 |
| 7 | **SIP addresses entered by users** (whitelist policy; credentials only after privacy.html changes) | ~1 |
| 8 | **The paid trunk** with every fraud control in §4, then real phone-line boards | 1–2, plus real-line tuning |

Rough totals: an inbound minimum (phase 1, V.8 callers, ASCII menu) in about 4–6
sessions; robust inbound over the internet 7–10; outbound 5–8 on top, toward the
low end because phases 1–2 build the shared relay and jitter buffer.

## 7. Testing

- **`sip-loop-check` extended:** today it plays an ATA and its modem against
  `answer.js` on localhost. It grows a mode against the server's own SIP path, a
  menu walk, and a UAC side (our server calling a local stub SIP "board" that
  answers with a SynthLink modem).
- **Two-modem relays** without hardware: a stub caller modem → server → stub board
  modem, at mismatched rates, asserting byte-exact delivery and that backpressure
  holds both directions.
- **Jitter buffer** on a harness-owned clock with recorded packet traces (as
  `rxjittertest` does), not real time.
- **Fraud limits** asserted as behaviour (calls refused at the limit), on a fake
  clock.
- **Real hardware:** the owner's SPA and Conexant calling in (LAN, then over the
  internet via `runtests.ps1` plans); then outbound to a known phone-line BBS
  through the trunk, with captures.

## 8. Open questions

- Can inbound SIP callers reach paid-trunk boards at all, and if so behind what
  gate (PIN, allowlist, per-source limits only)?
- Should the menu accept typed `host:port` destinations, or listed boards only?
- Which SIP provider and trunk, and their codec/T.38/VAD settings?
- Should SynthLink register to a sip2sip-style account so callers can reach it by
  that account's address, in addition to direct IP/domain?
- How much of the far call's audio should web users hear by default (to CONNECT,
  or optionally the whole call)?
