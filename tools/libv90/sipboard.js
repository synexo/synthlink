#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// tools/libv90/sipboard.js — DEVELOPMENT ONLY: a SIP board answered by
// libv90modem's digital modem (lvpeer), a local stand-in for Netstalgia. Its
// packets go out on this host's 20 ms timer, as a gateway's do, and lvpeer hears
// what arrived in between. No login is asked for.
//
//   node tools/libv90/sipboard.js [--port 5070] [--mods v90,v34,v32bis,v22,v21]
//
// Then, for example:  node tools/sip/dial.js "sip:bbs@127.0.0.1:5070" --proto V90

const path = require('path');
const { spawn } = require('child_process');
const { SipStack } = require('../../lib/sip/SipStack');
const { Rtp } = require('../../lib/sip/Rtp');
const sdp = require('../../lib/sip/sdp');

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const PEER = path.join(__dirname, 'lvpeer');

(async () => {
  const stack = new SipStack({ host: '0.0.0.0', port: +opt('--port', 5070), publicHost: () => opt('--public-host', '127.0.0.1') });
  await stack.start();
  console.log(`libv90modem SIP board on port ${stack.port} (${opt('--mods', 'v90,v34,v32bis,v22,v21')})`);
  stack.on('invite', async (sc) => {
    const p = sdp.pick(sc.offer);
    if (!p || p.codec !== 'PCMU') return sc.reject(488, 'Not Acceptable Here');
    const rtp = new Rtp({ codec: 'PCMU' });
    await rtp.open(31000, 31998);
    rtp.setRemote(p.addr, p.port);
    sc.answer(sdp.answer(opt('--public-host', '127.0.0.1'), rtp.port, 'PCMU'));
    const peer = spawn(PEER, ['-m', opt('--mods', 'v90,v34,v32bis,v22,v21')]);
    peer.stderr.on('data', (b) => process.stdout.write(`[lvpeer] ${b}`));
    let heard = Buffer.alloc(0), out = Buffer.alloc(0);
    rtp.on('audio', (f, oct) => { heard = Buffer.concat([heard, oct]); });
    peer.stdout.on('data', (b) => { out = Buffer.concat([out, b]); });
    const silence = Buffer.alloc(160, 0xff);
    const codec = require('../../lib/sip/G711').codec('PCMU');
    const t0 = Date.now(); let n = 0, timer = null;
    const tick = () => {
      const blk = heard.length >= 160 ? heard.subarray(0, 160) : silence;
      heard = heard.length >= 160 ? heard.subarray(160) : Buffer.alloc(0);
      peer.stdin.write(Buffer.from(blk));
      if (out.length >= 160) { rtp.send(codec.decode(out.subarray(0, 160))); out = out.subarray(160); }
      n++; timer = setTimeout(tick, Math.max(0, t0 + n * 20 - Date.now()));
    };
    sc.on('ack', () => { console.log(`call from ${sc.src.addr}`); tick(); });
    const end = (why) => { clearTimeout(timer); try { peer.kill(); } catch (_) {} rtp.close(); console.log(`call ended: ${why}`); };
    sc.on('ended', end);
    peer.on('exit', () => { if (sc.state !== 'ended') sc.hangup(); });
  });
})();
