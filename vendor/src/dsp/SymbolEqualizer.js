'use strict';

/**
 * A fractionally spaced (T/2) complex adaptive equaliser: an FIR over the matched
 * filter's outputs from L symbols before to L after, at the instant and half a
 * symbol on, learning the line's inverse by NLMS (a line's loss and group delay
 * smear each symbol). T/2 makes it indifferent to where timing puts the instant.
 * The caller supplies inputs by get(m, half) and the target by update(target)
 * after run(). It starts as the identity, right for a flat line. As V34.js's,
 * but reading inputs afresh each symbol since V.32's timing moves every symbol.
 */
class SymbolEqualizer {
  /** @param {number} L  symbols either side; 4L + 1 taps */
  constructor(L = 8) {
    this.L = L;
    this.N = 4 * L + 1;
    this.w = new Float64Array(2 * this.N);
    this.x = new Float64Array(2 * this.N);
    this.w[2 * 2 * L] = 1;                     // the centre tap: the identity
    this.y = [0, 0];
  }

  /** The equalised symbol, from inputs `get(m, half)` → [i, q]. */
  run(get) {
    const x = this.x, w = this.w, L = this.L;
    let j = 0;
    for (let m = -L; m <= L; m++) {
      const a = get(m, false); x[j++] = a[0]; x[j++] = a[1];
      if (m < L) { const b = get(m, true); x[j++] = b[0]; x[j++] = b[1]; }
    }
    let yi = 0, yq = 0;
    for (let k = 0; k < 2 * this.N; k += 2) {
      yi += w[k] * x[k] - w[k + 1] * x[k + 1];
      yq += w[k] * x[k + 1] + w[k + 1] * x[k];
    }
    this.y[0] = yi; this.y[1] = yq;
    return this.y;
  }

  /** One normalised-LMS step toward (ti, tq) for the symbol run() last produced. */
  update(ti, tq, mu) {
    const x = this.x, w = this.w;
    const ei = ti - this.y[0], eq = tq - this.y[1];
    let p = 1e-12;
    for (let k = 0; k < 2 * this.N; k++) p += x[k] * x[k];
    const g = mu / p;
    for (let k = 0; k < 2 * this.N; k += 2) {
      // w += mu · e · conj(x) / |x|²
      w[k] += g * (ei * x[k] + eq * x[k + 1]);
      w[k + 1] += g * (eq * x[k] - ei * x[k + 1]);
    }
  }
}

module.exports = { SymbolEqualizer };
