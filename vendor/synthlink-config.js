'use strict';
// Config applied by both the server and the browser bundle before any ModemDSP.
const config = require('./config');

// The default protocol; each call sets its own from the user's choice.
config.modem.native.protocolPreference = ['V21'];
config.modem.native.v8ModulationModes  = ['V21'];

// The calling modem's wait for the far carrier: room for a whole V.25 answer tone
// (up to 4 s) before it, which a far end may send even after V.8 (BinModem's V.21
// does). A real modem's S7 allows 30 s or more. cdStableMs stays at 500 ms, inside
// V.21 Table 2's 300-700 ms, counted in received samples.
config.modem.native.listenWindowMs = 12000;

config.logging = config.logging || {};
config.logging.level = 'warn';

module.exports = config;

// Bell 103's mark idle between carrier and data, 1.00 s in
// tools/datasource/bell103-capture.wav. The upstream 0 is falsy and fell through
// to a 600 ms default.
config.modem.native.trainingDurationMs.Bell103 = 1000;
