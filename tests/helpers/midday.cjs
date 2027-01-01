// Moves the clock to noon in India, where the test salon is, so that a test of "today" passes at any hour.
const Real = Date;
const noon = new Real().setUTCHours(6, 30, 0, 0);
const shift = noon - Real.now();
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
  static now() { return Real.now() + shift; }
};
