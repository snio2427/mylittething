/* Web Worker executing PokerEngine.analyzeTable off the main UI thread. */
importScripts("engine.js");

self.onmessage = function (e) {
  const { seq, state, samples } = e.data;
  try {
    const report = self.PokerEngine.analyzeTable(state, samples || 7500);
    self.postMessage({ seq, report, error: null });
  } catch (err) {
    self.postMessage({ seq, report: null, error: String(err && err.message ? err.message : err) });
  }
};
