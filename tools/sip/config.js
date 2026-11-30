'use strict';
// tools/sip — DEVELOPMENT ONLY. Settings for the copied SIP stack (lib/), in
// synthmodem's config shape so those files read it unchanged. The values are
// synthmodem's working defaults; answer.js overrides from its command line.

module.exports = {
  sip: {
    host: '0.0.0.0',          // every interface, as synthmodem binds
    port: 5060,
    publicHost: '',           // '' = the local address on the caller's subnet, per call
    domain: 'synthlink.local',
    userAgent: 'SynthLink-SIPTest/1.0',
    ackTimeoutMs: 5000,
    acceptReInvite: true,     // an ATA's fax-tone detector re-INVITEs on 2100 Hz
    respondToOptions: true,
    maxDialogs: 8,
  },
  rtp: {
    portMin: 10000,
    portMax: 10100,
    sampleRate: 8000,
    packetIntervalMs: 20,
    // Offered in this order; the first the caller also offers is used.
    preferredCodecs: [
      { name: 'PCMU', payloadType: 0, clockRate: 8000 },
      { name: 'PCMA', payloadType: 8, clockRate: 8000 },
    ],
  },
  logging: {
    level: 'info',
    logSipMessages: true,
    logRtpPackets: false,
    timestampFormat: 'iso',
    colorize: true,
  },
};
