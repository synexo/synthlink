'use strict';

/**
 * The one transmit level every protocol uses. Modems send −9 to −15 dBm0,
 * customarily −10 (−9 the usual regulatory ceiling); every transmitter derives its
 * gain from LINE_DBM0. μ-law scale: a full-scale sine is +3.17 dBm0, so RMS r is
 * 3.17 + 20·log10(r / 0.7071) dBm0.
 */

const FULL_SCALE_DBM0 = 3.17;
const LINE_DBM0 = -10;

/** RMS of a signal at `dbm0`, on this scale. */
const rmsAt = (dbm0) => Math.SQRT1_2 * Math.pow(10, (dbm0 - FULL_SCALE_DBM0) / 20);

/** RMS of any signal at the line level: 0.155. */
const LINE_RMS = rmsAt(LINE_DBM0);
/** Amplitude of a single tone at the line level: 0.2195. */
const TONE_AMP = LINE_RMS * Math.SQRT2;

module.exports = { FULL_SCALE_DBM0, LINE_DBM0, LINE_RMS, TONE_AMP, rmsAt };
