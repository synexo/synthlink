'use strict';

// synthmodem's configuration tree, kept whole so the DSP's requires resolve. SynthLink
// reads modem.native, rtp.sampleRate and logging; vendor/synthlink-config.js sets what
// differs. sip, telnet, terminal, testClient and modem['slmodemd-pjsip'] are synthmodem's
// and nothing here reads them.

const HOST          = '0.0.0.0';
const PUBLIC_HOST   = '';
const SIP_PORT      = 5060;

const BACKEND       = 'auto';  // 'native' | 'slmodemd-pjsip' | 'auto'
const ROLE          = 'answer';          // 'answer' | 'originate'

const QEMU_PATH     = '.\\win\\qemu\\qemu-system-i386.exe';
const VM_ACCEL      = null;
const AT_INIT       = ['AT&E0'];
const AUDIO_PORT    = 25800;
const CONTROL_PORT  = 25801;

const LOG_LEVEL          = 'info';                              // 'error' | 'warn' | 'info' | 'debug' | 'trace'
const GUEST_LOG_LEVEL    = 'debug';
const CAPTURE_AUDIO      = false;
const BOOT_LOG_PATH      = '';

module.exports = {


  sip: {
    host: HOST,

    port: SIP_PORT,

    publicHost: PUBLIC_HOST,

    domain: 'synthmodem.local',

    userAgent: 'SynthModem/1.0',

    ackTimeoutMs: 5000,

    rtpTimeoutMs: 30000,

    acceptReInvite: true,

    respondToOptions: true,

    maxDialogs: 8,
  },

  rtp: {
    portMin: 10000,
    portMax: 10100,

    sampleRate: 8000,

    packetIntervalMs: 20,

    jitterBufferPackets: 4,

    jitterBufferMaxPackets: 16,

    jitterBufferInitDepth: 40,

    jitterBufferMaxDepth: 500,

    jitterBufferMissSkipTicks: 50,

    preferredCodecs: [
      { name: 'PCMU', payloadType: 0,  clockRate: 8000 }, // G.711 µ-law
      { name: 'PCMA', payloadType: 8,  clockRate: 8000 }, // G.711 a-law
      { name: 'L16',  payloadType: 11, clockRate: 8000 }, // Linear 16-bit (testing)
    ],

    maxSeqGap: 64,

    outboundSsrc: 0,

    playoutMode: 'fixed-buffered',
  },

  modem: {

    backend: BACKEND,

    role: ROLE,

    captureAudio: CAPTURE_AUDIO,
    captureDir:   './captures',

    traceTxTiming: false,

    native: {

      // Highest preference first; set per call before the DSP is built.
      protocolPreference: ['V22bis', 'V22', 'V23', 'V21', 'Bell103'],

      // What V.8's CM/JM advertises; a subset of protocolPreference.
      v8ModulationModes: ['V22bis', 'V22', 'V23', 'V21', 'Bell103'],

      // A protocol to start without negotiating (null: negotiate).
      forceProtocol: null,

      // V.42 once data mode begins, over the pumps that carry a synchronous stream;
      // a far end without it is found by the detection phase. compression: 'both'
      // (V.44 where the far end has it, else V.42bis), 'v44', 'v42bis' or 'none'.
      errorControl: {
        enabled:     true,
        compression: 'both',
      },

      // 2-wire mode (TwoWire.js): what the modems hear, never how they run. Off is a
      // 4-wire line. Losses in dB, delays in ms.
      twoWire: {
        enabled:     false,
        nearLossDb:  -12,     // trans-hybrid loss at this end (10–20 dB is real)
        nearDelayMs: 1,
        farLossDb:   -24,     // return loss off the far end's hybrid
        farDelayMs:  20,      // the round trip
        lineLossDb:  -10,     // what the line does to the far end's signal
      },

      // Originate side: advertise only this protocol in CM (null: the whole list).
      advertiseProtocol: null,

      answerToneDelayMs: 1000,

      // V.25: 2.6–4 s.
      answerToneDurationMs: 3300,

      useANSam: true,

      answerTonePhaseReversalMs: 450,

      // false: the protocol's own start-up, after V.25's plain ANS (V.32/V.32bis send
      // their own). Read at Handshake.start(), so both ends set it per call. V.34 and
      // V.90 keep V.8 either way: it is the first phase of their start-up.
      enableV8: true,

      postTrainIdleMs:       6000,
      postTrainQuiescenceMs: 500,
      postTrainAttachMaxMs:  15000,

      // Minimums, per protocol.
      trainingDurationMs: {
        V21:     0,    // FSK — no training needed
        Bell103: 0,    // FSK — no training needed
        V22:     600,
        V22bis:  600,
        V23:     0,
      },

      blockSizeSamples: 160,

      carrierToleranceHz: 10,

      // Below this RMS is silence.
      silenceThreshold: 0.001,

      // 750 × 20 ms = 15 s of silence ends the call.
      silenceHangupPackets: 750,

      // A modem's S10: in data mode, the far end's carrier gone this long ends
      // the call ("lost carrier"). Read from protocols that expose carrierOn.
      carrierLossMs: 1400,

      carriers: {
        V21: {
          ch1Mark:  1280,
          ch1Space: 1080,
          ch2Mark:  2100,
          ch2Space: 1750,
        },
        V22: {
          origCarrier:   1200,
          answerCarrier: 2400,
        },
        V22bis: {
          origCarrier:   1200,
          answerCarrier: 2400,
        },
        V23: {
          forwardMark:  1300,
          forwardSpace: 2100,
          backwardMark:  390,
          backwardSpace: 450,
        },
      },
    },

    'slmodemd-pjsip': {

      qemu: {
        qemuPath: QEMU_PATH,

        kernelPath: './vm/images/bzImage',

        initrdPath: './vm/images/rootfs-slmodemd-pjsip.cpio.gz',

        vmMemoryMb: 256,

        vmAccel: VM_ACCEL,

        vmAppendExtra: null,
      },

      transport: {
        audioPort:   AUDIO_PORT,
        controlPort: CONTROL_PORT,
        bindHost:    '127.0.0.1',
      },

      logLevel: GUEST_LOG_LEVEL,

      socketDir: null,

      bootLogPath: BOOT_LOG_PATH,

      crashDumpDir: null,

      traceWireFrames: false,

      atInit: AT_INIT,
    },

  },


  telnet: {
    connectTimeoutMs: 10000,

    idleTimeoutMs: 300000, // 5 minutes

    bufferSize: 4096,

    negotiateOptions: true,

    terminalType: 'VT100',

    terminalCols: 80,
    terminalRows: 24,

    allowedHosts: [],

    blockedHosts: ['169.254.169.254'],

    dnsTimeoutMs: 5000,

    menuIdleHeartbeatMs: 0,
  },

  terminal: {
    banner: [
      '',
      '+-----------------------------------+',
      '|        S Y N T H M O D E M        |',
      '|           Telnet Gateway          |',
      '+-----------------------------------+',
      '',
      'Connected using {{protocol}} @ {{bps}} bps.',
      '',
      'Type <host> or <host>:<port> to connect.',
      'Type QUIT to disconnect.',
      '',
      '',
    ].join('\r\n'),

    prompt: 'CONNECT> ',

    defaultPort: 23,

    localEcho: true,

    lineEnding: '\r\n',

    maxInputLength: 256,
  },

  logging: {
    level: LOG_LEVEL,

    logSipMessages: true,

    logRtpPackets: false,

    logDspState: true,

    // Raw modem data bytes, in hex.
    logModemData: false,

    timestampFormat: 'iso',

    colorize: true,
  },

  testClient: {
    serverHost: '127.0.0.1',
    serverPort: 5060,
    serverTransport: 'udp', // 'udp' or 'tcp'

    fromUser: 'testmodem',
    fromDomain: 'testclient.local',

    toUser: 'modem',
    toDomain: '127.0.0.1',

    localSipPort: 5061,

    localRtpPort: 20000,

    originateProtocol: 'auto',

    autoConnect: null,

    connectTimeoutMs: 60000,

    verbose: true,
  },
};
