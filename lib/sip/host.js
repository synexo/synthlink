'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// The address a peer can reach this host at, when none is configured (behind a
// NAT none of these is right, which is what sipPublicHost is for).

const os = require('os');

function inSubnet(ip, addr, mask) {
  const n = (s) => s.split('.').reduce((a, o) => ((a << 8) | +o) >>> 0, 0);
  const m = n(mask);
  return ((n(ip) & m) >>> 0) === ((n(addr) & m) >>> 0);
}

function localAddressFor(peer) {
  if (/^127\./.test(peer || '')) return '127.0.0.1';
  const v4 = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
  const hit = /^\d+\.\d+\.\d+\.\d+$/.test(peer || '') && v4.find((i) => inSubnet(peer, i.address, i.netmask));
  return (hit || v4[0] || { address: '127.0.0.1' }).address;
}

module.exports = { localAddressFor };
