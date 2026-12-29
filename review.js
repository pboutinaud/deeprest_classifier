// See topics/482_SIGNAL_VIEWER_CONSENSUS/482_SPECS_SIGNAL_VIEWER_CONSENSUS.md (criteria 2.3–2.8, 2.11)
// The consensus review as the page holds it: the stretches where the lane compared and the classifier disagree,
// which side is drawn above in each, and the user's answers. Plain data and rules: nothing here touches the page
// or the engine, and nothing is kept between visits.
//
// A stretch has two sides, "lane" (the annotation lane compared) and "classifier". One says Oscillating and the
// other Regular. An answer names the side said right, or "unknown" (cannot tell); null is not answered.

export const OSCILLATING = "Oscillating", REGULAR = "Regular", UNKNOWN_LABEL = "Don't know";
export const ANSWERS = ["lane", "classifier", "unknown"];

// A review of the stretches the engine listed (`stretches`): `st.start_s`, `st.end_s`, `st.lane_oscillating`,
// `st.lane_above` (1: the lane's mark is drawn in the upper half). `what`: lane, channel, threshold, thresholdName.
// `st.settled`: the short stretches at a change the engine settled by rule (criterion 1.6) — they are not among
// the stretches of the review, take no answer, and the page only says how many they are.
export function newReview(st, what) {
  const n = st.n;
  return {
    lane: what.lane, channel: what.channel, threshold: what.threshold, thresholdName: what.thresholdName,
    n, start_s: Array.from(st.start_s), end_s: Array.from(st.end_s),
    laneOscillating: Array.from(st.lane_oscillating, Boolean), laneAbove: Array.from(st.lane_above, Boolean),
    answers: new Array(n).fill(null),
    settled: { n: st.settled ? Number(st.settled.n) || 0 : 0, limit_s: st.settled ? Number(st.settled.limit_s) : null },
    current: n ? 0 : -1,      // the stretch the keys and the buttons act on
    opened: -1,               // an answered stretch shown as two halves again, to change or withdraw its answer
    revealed: false, blindAtReveal: null, reveal: null,
    name: "", dirty: false, restored: null, notRestored: [],
    version: 0,               // counts the changes: a save clears `dirty` only if nothing changed while it wrote
  };
}

// The answers and the order of a review saved earlier (the engine's `saved`), put back (4.1).
export function restore(review, saved) {
  review.answers = Array.from(saved.answers, (a) => (ANSWERS.includes(a) ? a : null));
  review.laneAbove = Array.from(saved.lane_above, Boolean);
  review.name = saved.name || "";
  review.revealed = Boolean(saved.revealed);
  review.blindAtReveal = review.revealed ? Boolean(saved.blind) : null;
  review.restored = { name: saved.name || "", savedAt: saved.saved_at || "", lane: saved.consensus_lane };
  review.current = nextUnanswered(review, 0);
  if (review.current < 0 && review.n) review.current = 0;
  review.dirty = false;
  return review;
}

// Something of the review changed that a file saved earlier does not hold.
export function touch(review) {
  review.dirty = true;
  review.version++;
}

export const answered = (review) => review.answers.filter((a) => a !== null).length;
export const hasAnswers = (review) => Boolean(review) && (review.revealed || review.answers.some((a) => a !== null));
export const complete = (review) => review.n > 0 && review.answers.every((a) => a !== null);
export const locked = (review) => hasAnswers(review);

export function counts(review) {
  const out = { lane: 0, classifier: 0, unknown: 0, unanswered: 0 };
  for (const a of review.answers) out[a === null ? "unanswered" : a]++;
  return out;
}

// What a side says in stretch i.
export function markOf(review, i, side) {
  const laneSaysOscillating = review.laneOscillating[i];
  return (side === "lane") === laneSaysOscillating ? OSCILLATING : REGULAR;
}

// The side drawn in the upper (or lower) half of stretch i, and the two marks as drawn.
export const sideOfHalf = (review, i, upper) => (upper === review.laneAbove[i] ? "lane" : "classifier");
export function halves(review, i) {
  return { upper: markOf(review, i, sideOfHalf(review, i, true)), lower: markOf(review, i, sideOfHalf(review, i, false)) };
}

// The mark an answered stretch carries in the consensus: the mark of the side said right, "Don't know" for
// cannot tell, null when not answered.
export function answerLabel(review, i) {
  const a = review.answers[i];
  if (a === null) return null;
  return a === "unknown" ? UNKNOWN_LABEL : markOf(review, i, a);
}

// The stretch at time t, with a tolerance in seconds (a stretch is drawn at least a few pixels wide); -1: none.
export function stretchAt(review, t, tolerance = 0) {
  let best = -1, gap = Infinity;
  for (let i = 0; i < review.n; i++) {
    const d = t < review.start_s[i] ? review.start_s[i] - t : (t > review.end_s[i] ? t - review.end_s[i] : 0);
    if (d <= tolerance && d < gap) { best = i; gap = d; }
  }
  return best;
}

// Can stretch i take an answer now: not after the reveal; an answered stretch only once opened again.
export function canAnswer(review, i) {
  return i >= 0 && i < review.n && !review.revealed && (review.answers[i] === null || review.opened === i);
}

// Gives stretch i its answer (a side, "unknown", or null to withdraw it). Returns true when something changed.
export function answer(review, i, value) {
  if (!canAnswer(review, i) || (value !== null && !ANSWERS.includes(value))) return false;
  const changed = review.answers[i] !== value;
  review.answers[i] = value;
  review.opened = -1;
  review.current = i;
  if (changed) touch(review);
  return changed;
}

// A click in the upper or the lower half of the lane at stretch i: answers it, or opens an answered one again.
export function clickHalf(review, i, upper) {
  if (i < 0 || i >= review.n || review.revealed) return "nothing";
  if (canAnswer(review, i)) {
    answer(review, i, sideOfHalf(review, i, upper));
    return "answered";
  }
  review.opened = i;
  review.current = i;
  return "opened";
}

// The next stretch without an answer from `from` on, going round; -1 when all are answered.
export function nextUnanswered(review, from = 0) {
  for (let k = 0; k < review.n; k++) {
    const i = (from + k) % review.n;
    if (review.answers[i] === null) return i;
  }
  return -1;
}

// The view that shows stretch i with at least `side` seconds of signal on each side, or the end of the recording
// (2.5). The present length of the view is kept when it is enough.
export function viewFor(review, i, duration, span, side = 30) {
  const a = review.start_s[i], b = review.end_s[i];
  const needed = b - a + 2 * side;
  const length = Math.max(2, span >= needed ? span : needed);
  const start = Math.max(0, (a + b) / 2 - length / 2);
  return { start: Math.max(0, Math.min(start, Math.max(0, duration - length))), span: length };
}

// What the review gives the engine to save (`engine.Session.export`): null when no stretch is answered.
export function toSave(review, blind) {
  if (!review || !review.answers.some((a) => a !== null)) return null;
  return { lane: review.lane, name: review.name, answers: review.answers.slice(),
           lane_above: review.laneAbove.map((v) => (v ? 1 : 0)),
           blind: review.revealed ? Boolean(review.blindAtReveal) : Boolean(blind), revealed: review.revealed };
}

// The name rule of the engine (`deeprest.viewer.consensus.name_problem`), said before a save is asked.
export function nameProblem(name) {
  if (!name) return "Give your name: it is the last part of the consensus lane's name.";
  if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) {
    return "A name is 1 to 32 letters (without accents), digits or hyphens: no space, no underscore.";
  }
  return null;
}
