// See topics/481_SIGNAL_VIEWER/481_SPECS_SIGNAL_VIEWER.md (criterion 2.8)
// The pair count of the multiscale sample entropy as a plain loop. The stored Python function builds every pair
// of positions at once, which costs about 1.4 s per 60-s window under WebAssembly; this loop counts the same pairs
// in about 0.01 s. It returns [pairs of 2 successive values within r, pairs of 3 successive values within r] for
// the coarse-grained series cg; Python turns the two counts into the entropy
// (deeprest/feature_model/measures.py: sampen_inputs, sampen_from_counts). The value must equal the stored
// function's exactly: probes/check_browser_engine.mjs compares them on every window of the reference recordings.
export function sampenCount(cg, r) {
  const n = cg.length;
  let b = 0, a = 0;
  for (let i = 0; i <= n - 3; i++) {
    const x0 = cg[i], x1 = cg[i + 1], x2 = cg[i + 2];
    for (let j = i + 1; j <= n - 3; j++) {
      if (Math.abs(x0 - cg[j]) <= r && Math.abs(x1 - cg[j + 1]) <= r) {
        b++;
        if (j <= n - 4 && Math.abs(x2 - cg[j + 2]) <= r) a++;
      }
    }
  }
  return [b, a];
}
