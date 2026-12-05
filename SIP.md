# SynthLink — SIP calling

**Status: built, passing on loopback (`tools/tests/sip-server-check.js`).
Inbound works on a real modem (2026-12-02: Conexant through an SPA2102 on the LAN,
V.90 49 333, menu, telnet board). Outbound reaches Netstalgia (407 answered,
NAT, audio both ways, V.8 to V.90) and V.34 connects (31 200, LAPM/V.44,
Netstalgia's board directory on screen). V.90 failed at the start of Phase 3:
our analogue modem asked for a 3429 upstream nsdiald (libv90modem) had said it
cannot receive. Fixed and negotiated now; untried live. sip2sip's test number
answers 404 User not found.**
Two goals:

1. **Inbound SIP:** a caller with a real modem behind a SIP line (an ATA such as a
   Linksys SPA, or a SIP account) dials SynthLink, our modem answers, and the caller
   reaches listed boards through a menu.
2. **Outbound SIP:** SynthLink's own modem places a SIP call to a board — to a SIP
   address with the caller's own account (built), or through a paid trunk to a
   real dial-up BBS with credentials kept server-side (last).

When this ships, its content moves to PROTOCOLS.md / README.md / HANDOFF.md as
usual, and this file goes to DEVLOG_HISTORICAL.md.

---

## 1. Decisions

- **Inbound is unauthenticated and tolerant.** Any Request-URI user at any name
  or address that reaches us (`modem@`, `bbs@`, a number), any From; UDP and TCP;
  replies to where the request came from (NAT); audio sent to where the caller's
  audio comes from (symmetric RTP: an ATA behind NAT names a private address);
  PCMU or PCMA, other payload types ignored; re-INVITEs (fax detectors) answered.
  An SPA dial plan `(*xx|<:modem@sip.example.com>S0)` or any provider account that
  can dial a URI reaches it. Dialling a directory entry by user part: not now.
- **Limits, configurable:** 1 call per source and 5 in total by default; 10
  INVITEs a minute per source (constant); the known scanner user agents get no
  answer at all; no modem is built before the ACK, and a call with no audio 5 s
  after it is hung up.
- **SIP cannot pass Cloudflare or any HTTP proxy.** Callers need a DNS-only name
  (e.g. `sip.<domain>`) or the address; the operator opens the SIP port (UDP+TCP)
  and the RTP range (UDP).
- **No audio bridge**, and **one server-side modem per SIP leg** (an inbound caller
  to a SIP board is two of ours, unavoidably).
- **The caller enters server.js's own session handler.** An inbound caller, once
  it has picked a board, is a `VirtualSocket` handed to `wss`'s connection handler;
  a SIP board is a socket-shaped object handed to the code that opens the board.
  Every limit, policy, log line and counter a web call has applies unchanged. This
  replaced the earlier plan of refactoring into destination classes.
- **User dial strings** (the owner's syntax):
  `sip:<number>@<server>[:port][;user=<u>][;pass=<p>][;domain=<realm>][;proxy=<host[:port]>][;tcp]`.
  `public/sipdial.js` parses, formats and redacts them for page and server alike.
- **Saved accounts (the owner's decisions):** `sipAccounts` in site.json, by name,
  password included; `toll: true` marks one that costs. curated.txt lists a board
  as `sip:<number>[@<server>];account=<name>` (or a plain dial string for a direct
  board such as Netstalgia's), and an account is used only for a dial that is
  exactly a listed line: a saved account reaches listed boards only, and a
  caller's own account (the helper, ATDT) any endpoint. Every web visitor and
  inbound SIP caller may dial listed boards, toll ones included. Limits per
  account, each optional for a free one: against spam, calls at once (all, and
  per caller) and one caller's dials per hour, answered or not; against spend, one
  call's minutes (from the answer) and, for the account, per caller (address) and
  per board, answered calls and minutes over the last 24 h, kept in
  `<logDir>/sipAccounts.json` (a call up is written at its whole allowance). A toll
  account must set the call length and the three minute caps. site.json.example
  carries a free sip2sip.info account and a paid one. The refusal's reason is shown to the caller; a call at its
  limit is hung up (`sip-time-limit`). `lib/sip/accounts.js`.
  The password is never stored on the server or logged (logs name
  `sip:<number>@<server>:<port>` only); the page's last-destination memory drops
  it; favourites keep it (localStorage, and Drive if sync is on); share links are
  not offered for SIP destinations. `public/privacy.html` says so.
- **Abuse of user dials:** one SIP dial server-wide per interval (silent delay, as
  bypass), and after N refused logins to one server in an hour, dials to it with a
  password are refused. The address policy applies to the first hop, every
  in-dialog hop and every RTP destination.
- **A web caller to a SIP board** gets bytes, like bypass, with the server
  modem's progress as status lines, and hears the call: the dial asks for
  `audio: 'connect'` (to the board's CONNECT; the speaker on Auto) or `'call'`
  (Listen, the whole call). Binary frames then carry a tag byte (0 payload, 1 the
  far end's G.711, 2 our modem's), and `{type:'sipAudio', law}` names the law.

## 2. What exists

- `lib/sip/` — `SipStack.js` (UDP+TCP, many dialogs, answering and calling,
  digest on 401/407, CANCEL, BYE, route set), `digest.js`, `Rtp.js` (port range,
  symmetric latch, reorder window, losses as silence), `G711.js`, `sdp.js`,
  `ModemLeg.js` (a ModemDSP on an RTP leg, clocked by the far end's packets; this
  host's clock until the first one arrives), `inbound.js` (answer, menu,
  VirtualSocket), `menu.js` (pure; ≤40 columns), `outbound.js` (SipBoard),
  `host.js`, `index.js` (the service, limits, config).
- `server.js` hooks: start at boot when `sipEnabled`; a `sipCaller` session;
  `sip:` dials on a `link:'data'` byte link; `openSip()`; no telnet on a SIP board.
- `public/main.js`: the manual field and `ATDT` take a dial string; it dials on a
  byte link with no lookup; shown and remembered redacted. A tagged call's G.711
  goes to the scope and speaker bus. The directory panel's "SIP dial string…"
  (only when `sipEnabled` and `sipUserDials`) builds one from fields into the
  manual field; it never dials.
- `tools/sip/dial.js` — one call to a real provider from the owner's machine
  (password prompted, never an argument); `--trace` prints the SIP exchange.
- `tools/sip/answer.js` and `tools/sip/lib/` are unchanged (the bench tool).

## 3. Configuration (config/site.json; absent means off)

`sipEnabled` (false), `sipBind` ("0.0.0.0:5060"), `sipPublicHost` ("" = per
caller from this host's interfaces; set it behind NAT), `sipRtpPorts`
("10000-10199"), `sipAnswerCalls` (true), `sipMaxCalls` (5),
`sipMaxCallsPerSource` (1), `sipUserDials` (false), `sipMaxOutboundCalls` (5),
`sipDialMinIntervalSeconds` (10), `sipAuthFailuresPerHour` (5), `sipAccounts` ({}),
`sipRegister` ([]).
Documented in config/site.json.example.

## 4. Next, in order

| # | Phase | Size (sessions) |
|---|---|---|
| 1 | **Outbound V.90 to Netstalgia — tabled by the owner.** Works against libv90modem locally (`lv-v90`, `tools/libv90/sipboard.js`); live, nsdiald's JM has offered no PCM on every call since the fix (its choice: our CM checked identical, and libv90modem answers that CM with PCM). Revisit with the operator. `dial.js --proto V90` forces it | later |
| 2 | **Jitter buffer — built** (`lib/sip/JitterBuffer.js`, `sipJitterBufferMs`, default 60): nsdiald's shape as the upstream libv90modem's notes describe it (github.com/v9x-labs/libv90modem): fixed depth, no concealment, timing never moved, one tick for both directions slaved to the far clock (PI, ±500 ppm). `lv-v90` §6: over 40 ms + 40 ms jitter, 0.5 % loss and clocks 100 ppm apart, V.90 connects buffered and never unbuffered. Live across the internet outbound (Netstalgia). Next from the same notes: telling the modem where fill was played (their `v90m_line_gap`), and the calling V.90 echo search on a long round trip | done |
| 3 | **The no-V.8 answerer — built**: during the CM wait the answerer listens for AA and for bare V.21, Bell 103 and V.23 marks (`AutomodeListen`, role 'answer'); V.22/V.22bis callers, which are silent, still meet the probe chain | done |
| 4 | **Audio to a web caller on a SIP board — built, heard live and working**: G.711 forwarded, one-byte frame tag, into the existing bus, stopping at CONNECT unless the speaker is on Listen (`sip-server-check` 2c2, `bustest`, `uitest`) | done |
| 4a | **A simulated dial before a SIP board's audio — built** (`uitest`): dial tone, then the touch tones of the dial string's number, or where it has no digits the host's address (asked of the server with `resolve`), then the dial and the far end's own audio (no synthetic ringback). Still to hear live | done; listen |
| 5 | **REGISTER client — built** (`lib/sip/register.js`, `sipRegister`: names in `sipAccounts`; `sip-server-check` 1b against a registrar that checks the digest, with a wrong password as the control): digest on 401/407, refreshed at 80 % of the grant, backoff 30 s to 15 min, the `received`/`rport` address registered behind NAT unless `sipPublicHost` is set, a CRLF keepalive every 25 s on UDP, Expires 0 at shutdown. Callers through a registrar count against `sipMaxCallsPerSource` by their From. Still to try with a real account (sip2sip) | done; live test |
| 6 | **The dial-string helper — built** (the directory panel, `uitest`); `sip:` boards in curated.txt — **built**, with saved accounts (§1) | done |
| 6b | **Built** (`ModemLeg.callOffer`, the page's `AT+MS` parser, `AutomodeListen`). **The caller's chosen modulation on dial-out**, as a modem given `AT+MS=<carrier>,<automode>,<min>,<max>`. The menu's choice is the modem's highest: with V.8 (automode 1) it offers that and every modulation below it, and V.8 settles on the best both ends have (V.90 is a consumer 56k modem; V.34, a 33.6k one). V.8 and V.42 follow the site's `webSkip*` lists, as a web call's do (V.42 now on for V.32 and V.32bis by default); Bell 103 never has V.8. Typed `AT+MS` overrides them for the calls that follow: `AT+MS=V21,0` is V.21 alone without V.8, `AT+MS=V34,1,9600,33600` nothing below 9600, `<max>` caps V.34; automode 0 is an ERROR for V.34 and V.90. A far end without V.8 sends plain ANS: our caller tells it from ANSam by ANSam's 15 Hz modulation, sends no CM, and listens for what follows (AC: V.32bis, USB1: V.22bis, the V.21 or V.23 mark), as a real modem's automode does. "Telnet, max speed" offers everything. `dial.js --menu P[@max] [--min bps] [--v8 off] [--ec off]` is the test form | done |
| 7 | **The paid trunk**: listed boards only, per-caller and per-board limits, call length and daily minute caps — **built** (saved accounts, §1; `sip-server-check` 2i). Still to do: sysop visibility of the 24 h record; a provider's account tried live; then real phone-line boards | 1 |

## 4b. Testing a LAN ATA as if it were far away

`"sipSimulateInternet": "delay=60 jitter=40 loss=0.5"` in config/site.json puts a
simulated internet in every SIP call's RTP (lib/sip/netsim.js): each packet late
by `delay` plus a jitter of up to `jitter` ms that wanders from packet to packet,
packets kept in order (a late one holds back those behind it), and `loss` %
dropped. `reorder=1` gives each packet its own jitter instead, which with 20 ms
packets reorders about a third of them: real routes rarely do. Through the
SPA2102 that stream broke V.34 and V.90 calls while our receive side saw no gap
and no late packet, which points at the ATA's buffer (run 2026-12-02_17-00-10;
plans/internet-split.txt is the run that tells them apart). `dir=rx` or `dir=tx` simulates one direction
(rx: toward us). The ATA's own jitter buffer, both modems and the two independent
clocks stay real. Not modelled: NAT, route changes. Logged at startup and on
every call. `tools/tests/bm-wan.js` does the same between our SIP modem and
BinModem (V.34, V.32bis, V.22bis) or libv90modem (V.90).

Against the real modem, unattended: `tools/sip/test-internet.ps1 -Port COM10` runs
`tools/sip/plans/internet.txt` through runtests.ps1. answer.js takes the same
buffer and simulator (`--jitter 60 --sim delay=60,jitter=40,loss=0.5`), and the plan
climbs a ladder per protocol (auto, V34, V32bis, V22bis): plain, buffer only,
delay 30 and 60, jitter 20 and 40, jitter 40 behind a 100 ms buffer, then loss, so a
failure names the step that broke it. summary.txt gives each call's rate, how it
ended and the buffer's figures; the zip carries rx.wav, tx.wav and call.log.
`tools/sip/test-limits.ps1 -Port COM10 -Ata "<the ATA's settings>"` finds the
limits instead: per protocol, each impairment rises step by step to the first that
fails twice, then six typical lines are played; outcomes.csv and summary.txt.
`-Compare <run folder>,<run folder>` sets runs with different ATA settings or
`-Buffer` side by side. `burst=N` loses packets N at a time.

## 5. Known limits of what is built

- The jitter buffer adds its depth (60 ms) to every SIP call's one-way delay; on
  a LAN `sipJitterBufferMs: 0` restores arrival-clocked play, the bench's best.
  Its far-clock reading starts with a transient of a couple of hundred ppm on
  short loopback calls; it settles within about a minute and never slips.
- A board's modem cannot be paused: a fast board feeding a slow inbound caller
  through a SIP board queues in the caller's modem (a real pair would use V.42's
  flow control). Telnet boards are paused as before.
- Two network-clocked modems facing each other with no real clock between them
  free-run; any real gateway or ATA supplies the clock. Test peers run
  `ModemLeg(…, { clock: 'host' })` for that reason.
- TLS (`sips:`), IPv6, and SIP over a provider's SRV for TCP-only proxies are not
  done; DNS SRV for `_sip._udp`/`_sip._tcp` is.

## 6. Open questions

- Can inbound SIP callers reach paid-trunk boards at all, and behind what gate? Yes, listed ones, within the account's limits (§1).
- Which trunk, and its codec/T.38/VAD settings?
- How much of the far call's audio should web users hear by default? Until the board's CONNECT, as built; the whole call on Listen.
