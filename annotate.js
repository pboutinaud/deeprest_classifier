// See topics/483_SIGNAL_VIEWER_ANNOTATION/483_SPECS_SIGNAL_VIEWER_ANNOTATION.md (criteria 2.1–2.5, 3.2, 4.1, 4.2)
// The lane being made in the Annotate activity, as the page holds it: the operations of this session in order, the
// mark in hand, and the lane saved earlier that they continue. Plain data and rules: nothing here touches the page
// or the engine, and nothing is kept between visits. The lane itself — what is confirmed, what is still proposed —
// is computed by the engine from these operations (deeprest/viewer/annotate.py); the page draws what it returns.
//
// An operation is in samples of the scored channel, `end` not included:
//   paint  { kind: "paint", start, end, mark }          the mark in hand put on a stretch (mark 0: erase)
//   accept { kind: "accept", start, end, threshold }    the classifier's proposal at that threshold confirmed where
//                                                       nothing is confirmed yet

export const ERASE = 0;
// The marks a user can give, in the order of the buttons: the code of the delivery's Drowsiness table, the label,
// the key (2.1).
export const MARKS = [
  { code: 3, label: "Oscillating", key: "o" },
  { code: 4, label: "Regular", key: "r" },
  { code: 1, label: "Don't know", key: "d" },
  { code: 2, label: "Not quotable", key: "n" },
  { code: ERASE, label: "Erase", key: "e" },
];
// The names the engine refuses, whatever the case (`deeprest.viewer.rules.RESERVED_NAMES`): the annotators the
// pipeline reads, and the classifier's own lane.
export const RESERVED_NAMES = ["Expert", "etard", "Elpidio", "clement971", "60s"];

// `channel`: the scored channel the lane is made for; `start`: the name of the lane saved earlier that the
// operations continue, or null for an empty lane (4.1).
export function newAnnotation(channel, start = null, name = "") {
  return {
    channel, start, name,
    operations: [],           // those of this session, in order: Undo reaches these only (4.2)
    mark: 3,                  // the mark in hand
    lane: null,               // the engine's last answer for these operations
    dirty: false,
    inFile: false,            // the last file saved holds operations of this session: taking them back is a change
    version: 0,               // counts the changes: a save clears `dirty` only if nothing changed while it wrote
  };
}

export const markOf = (code) => MARKS.find((m) => m.code === code) || null;
export const markOfKey = (key) => MARKS.find((m) => m.key === String(key).toLowerCase()) || null;
export const hasOperations = (a) => Boolean(a) && a.operations.length > 0;

export function touch(a) {
  a.dirty = true;
  a.version++;
}

// The samples of a stretch given by two times in either order, inside the recording; null when it holds no sample.
export function samples(t0, t1, fs, n) {
  if (t0 == null || t1 == null || !(fs > 0)) return null;
  const clip = (t) => Math.min(n, Math.max(0, Math.round(t * fs)));
  const start = clip(Math.min(t0, t1)), end = clip(Math.max(t0, t1));
  return end > start ? [start, end] : null;
}

function push(a, op) {
  a.operations.push(op);
  touch(a);
  return op;
}

// The mark in hand put from t0 to t1 (2.2). Returns the operation, or null when the stretch holds no sample.
export function paint(a, t0, t1, fs, n) {
  const span = samples(t0, t1, fs, n);
  return span ? push(a, { kind: "paint", start: span[0], end: span[1], mark: a.mark }) : null;
}

// The proposal at `threshold` confirmed from t0 to t1, where nothing is confirmed yet (2.3).
export function accept(a, t0, t1, threshold, fs, n) {
  const span = samples(t0, t1, fs, n);
  return span ? push(a, { kind: "accept", start: span[0], end: span[1], threshold }) : null;
}

// Takes one operation out, wherever it is: one the engine refused, or one that changed nothing.
export function drop(a, op) {
  const i = a.operations.indexOf(op);
  if (i < 0) return false;
  a.operations.splice(i, 1);
  touch(a);
  return true;
}

// Takes back the last operation of the session (2.4); null when there is none.
export function undo(a) {
  if (!a.operations.length) return null;
  const op = a.operations.pop();
  touch(a);
  return op;
}

// What the page gives the engine to save (`engine.Session.export`): null when the session holds no operation.
export function toSave(a) {
  if (!hasOperations(a)) return null;
  return { name: a.name, operations: a.operations.map((op) => ({ ...op })), start: a.start || null };
}

// The name rule of the engine (`deeprest.viewer.annotate.name_problem`), said before a save is asked (3.2).
export function nameProblem(name) {
  if (!name) return "Give your name: it is the last part of the name of the lane you make.";
  if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) {
    return "A name is 1 to 32 letters (without accents), digits or hyphens: no space, no underscore.";
  }
  if (RESERVED_NAMES.some((reserved) => reserved.toLowerCase() === name.toLowerCase())) {
    return `The name ${name} is one the pipeline reads as its own annotator or lane: a lane made here must not ` +
           "pass for it. Choose another name.";
  }
  return null;
}

// The run that holds time t in runs given by `start_s` and `end_s` (sorted, touching); -1: none.
export function runAt(runs, t) {
  if (!runs || t == null) return -1;
  let a = 0, b = runs.start_s.length - 1;
  while (a <= b) {
    const m = (a + b) >> 1;
    if (t < runs.start_s[m]) b = m - 1;
    else if (t >= runs.end_s[m]) a = m + 1;
    else return m;
  }
  return -1;
}

// The first proposed run (a mark of the classifier not yet confirmed) that reaches beyond `after` seconds, else the
// first of the recording; -1 when nothing is proposed any more (2.5).
export function nextProposed(proposal, after = 0) {
  if (!proposal) return -1;
  let first = -1;
  for (let i = 0; i < proposal.code.length; i++) {
    if (!proposal.code[i]) continue;
    if (first < 0) first = i;
    if (proposal.end_s[i] > after) return i;
  }
  return first;
}

// How many seconds are still proposed (not confirmed) in runs, between two times.
export function proposedSeconds(proposal, from, to) {
  if (!proposal) return 0;
  let total = 0;
  for (let i = 0; i < proposal.code.length; i++) {
    if (!proposal.code[i]) continue;
    total += Math.max(0, Math.min(to, proposal.end_s[i]) - Math.max(from, proposal.start_s[i]));
  }
  return total;
}
