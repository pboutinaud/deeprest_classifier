// See topics/481_SIGNAL_VIEWER/481_SPECS_SIGNAL_VIEWER.md (criteria 3.1–3.5, 4.1–4.3)
// and topics/482_SIGNAL_VIEWER_CONSENSUS/482_SPECS_SIGNAL_VIEWER_CONSENSUS.md (2.2–2.4, 2.7: the consensus view)
// What the page draws: the three lanes of a 473 report page (signal with the score as background, annotations,
// SQI with the score line and its threshold) on recording time, and the strip of the whole recording. Pure
// drawing: every function takes a 2D context, a rectangle and plain data; nothing here touches the page.

// ---- colours: those of the 473 pages (deeprest/utils/report_pages.py) ------------------------------------------
export const COLORS = {
  signal: "#2E86AB",
  grid: "rgba(0, 0, 0, 0.16)",
  axis: "#444444",
  text: "#222222",
  muted: "#6b6b6b",
  sqiGood: "#27AE60",
  sqiMiddle: "#F39C12",
  sqiPoor: "#E74C3C",
  sqiCurve: "#444444",
  score: "#7B2D8E",
  padding: "rgba(110, 110, 110, 0.20)",
  pointer: "rgba(0, 0, 0, 0.55)",
};
export const SQI_GOOD = 0.7;
export const SQI_POOR = 0.3;
export const SCORE_ALPHA = 0.30;       // of the score behind the signal
const LANE_ALPHA = 0.85;               // of the annotation runs

// The labels of the Drowsiness and Sigh lanes carry the colours of the 473 pages
// (deeprest/utils/annotation_definitions.py); any other label takes the next colour of a fixed list, in the order
// of the lane's own table.
const LABEL_COLORS = {
  "No annotation": "#f0ece0", "Don't know": "#666666", "Not quotable": "#d4a017",
  "Oscillating": "#f13636", "Regular": "#2271b2", "No score": "#f0ece0",
  "Other sigh": "#888888", "Sigh with apnea": "#e74c3c", "Sigh without apnea": "#27ae60",
  "Non-consensual sigh": "#f39c12",
};
export const NO_MARK = "No annotation";
export const markColor = (label) => LABEL_COLORS[label] || "#bbbbbb";
// the consensus view (482): the stretch the keys act on, and the stretches in the strip of the whole recording
export const CURRENT_TINT = "rgba(250, 204, 21, 0.16)";
export const STRETCH_OPEN = "#111111", STRETCH_ANSWERED = "#9a9a9a";
export const STRETCH_MIN_PX = 4;       // a stretch is drawn, and can be clicked, at least this wide
// the Annotate activity (483): the proposal is drawn faint and narrower than a confirmed mark
export const PROPOSAL_ALPHA = 0.32, PROPOSAL_INSET = 0.22;
export const SIGH_ALPHA = 0.7;         // of a sigh's line, as on the pages
export const SIGH_DASH = [5, 3];
const OTHER_COLORS = ["#00b894", "#6a4ce2", "#f47230", "#ee7fac", "#008a17", "#f2a600", "#257de0", "#ec4647"];

export function labelColors(labels) {
  // labels: {code: label}. Returns {code: colour}, the same for a given table whatever is on screen.
  const out = {};
  let next = 0;
  for (const code of Object.keys(labels).sort((a, b) => Number(a) - Number(b))) {
    const label = labels[code];
    out[code] = LABEL_COLORS[label] || OTHER_COLORS[next++ % OTHER_COLORS.length];
  }
  return out;
}

// matplotlib's RdBu_r: eleven anchors, linear in between (0 = regular, blue; 1 = oscillating, red)
const RDBU_R = ["#053061", "#2166ac", "#4393c3", "#92c5de", "#d1e5f0", "#f7f7f7", "#fddbc7", "#f4a582", "#d6604d",
                "#b2182b", "#67001f"].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

// Where a score falls on the colour scale when the scale's white is put on the threshold (Q19): 0 stays the blue
// end, 1 the red end, and each side of the threshold is spread over its own half. With a threshold of 0.5 this is
// the score itself, as on the 473 pages.
export function centredOn(score, threshold = 0.5) {
  const s = Math.min(1, Math.max(0, score));
  if (!(threshold > 0 && threshold < 1)) return s;
  return s <= threshold ? 0.5 * s / threshold : 0.5 + 0.5 * (s - threshold) / (1 - threshold);
}

export function scoreRgb(score, threshold = 0.5) {
  const x = centredOn(score, threshold) * (RDBU_R.length - 1);
  const i = Math.min(RDBU_R.length - 2, Math.floor(x));
  const f = x - i;
  return RDBU_R[i].map((c, k) => Math.round(c + (RDBU_R[i + 1][k] - c) * f));
}

export function scoreColor(score, alpha = SCORE_ALPHA, threshold = 0.5) {
  const [r, g, b] = scoreRgb(score, threshold);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ---- scales ---------------------------------------------------------------------------------------------------
const TIME_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

export function timeTicks(start, span, target) {
  const step = TIME_STEPS.find((s) => span / s <= target) || TIME_STEPS[TIME_STEPS.length - 1];
  const out = [];
  for (let k = Math.ceil(start / step - 1e-9); k * step <= start + span + 1e-9; k++) out.push(k * step);
  return { step, values: out };
}

export function formatSeconds(t, step = 1) {
  return step < 1 ? t.toFixed(1) : String(Math.round(t));
}

export function clock(t) {
  const s = Math.max(0, t);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s - h * 3600 - m * 60;
  const two = (v) => String(v).padStart(2, "0");
  return `${h}:${two(m)}:${two(Math.floor(sec))}`;
}

// ---- the signal by its minimum and maximum per pixel (4.2) ----------------------------------------------------
// series: {t0_s, dt_s, values, levels: [{bin, lo, hi}]} — levels from fine to coarse (deeprest.viewer.display).
// Draws the part of the series inside [start, start + span] over the rectangle; NaN (a removed stretch) is a gap.
export function drawSeries(ctx, series, start, span, rect, yOf, color, lineWidth) {
  const { x, w } = rect;
  const n = series.values.length, dt = series.dt_s, t0 = series.t0_s;
  const perPixel = span / dt / w;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = "round";
  let pen = false;
  if (perPixel <= 2) {                                           // few samples: the samples themselves
    const i0 = Math.max(0, Math.floor((start - t0) / dt) - 1);
    const i1 = Math.min(n - 1, Math.ceil((start + span - t0) / dt) + 1);
    for (let i = i0; i <= i1; i++) {
      const v = series.values[i];
      if (v !== v) { pen = false; continue; }
      const px = x + (t0 + i * dt - start) / span * w, py = yOf(v);
      if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      pen = true;
    }
  } else {                                                       // many: minimum and maximum of each pixel column
    let bin = 1, lo = series.values, hi = series.values;
    for (const level of series.levels) if (level.bin <= perPixel) { bin = level.bin; lo = level.lo; hi = level.hi; }
    const m = lo.length, binDt = dt * bin, columns = Math.ceil(w);
    let last = 0;
    for (let c = 0; c < columns; c++) {
      let j0 = Math.floor((start + c / w * span - t0) / binDt);
      let j1 = Math.ceil((start + (c + 1) / w * span - t0) / binDt);
      if (j1 <= 0 || j0 >= m) { pen = false; continue; }
      j0 = Math.max(0, j0);
      j1 = Math.min(m, Math.max(j1, j0 + 1));
      let a = Infinity, b = -Infinity;
      for (let j = j0; j < j1; j++) {
        const l = lo[j];
        if (l === l) { if (l < a) a = l; const h = hi[j]; if (h > b) b = h; }
      }
      if (a === Infinity) { pen = false; continue; }
      const px = x + c + 0.5, ya = yOf(a), yb = yOf(b);
      const first = pen && Math.abs(last - yb) < Math.abs(last - ya) ? yb : ya;
      const second = first === ya ? yb : ya;
      if (pen) ctx.lineTo(px, first); else ctx.moveTo(px, first);
      ctx.lineTo(px, second);
      last = second;
      pen = true;
    }
  }
  ctx.stroke();
  ctx.restore();
}

// Smallest and largest value of a series (from its coarsest level).
export function seriesRange(series) {
  const level = series.levels.length ? series.levels[series.levels.length - 1] : { lo: series.values, hi: series.values };
  let a = Infinity, b = -Infinity;
  for (let i = 0; i < level.lo.length; i++) {
    const l = level.lo[i];
    if (l === l) { if (l < a) a = l; if (level.hi[i] > b) b = level.hi[i]; }
  }
  return a === Infinity ? [-1, 1] : [a, b];
}

// ---- small helpers --------------------------------------------------------------------------------------------
function firstAtOrAfter(sorted, value) {          // index of the first element >= value
  let a = 0, b = sorted.length;
  while (a < b) { const m = (a + b) >> 1; if (sorted[m] < value) a = m + 1; else b = m; }
  return a;
}

export function indexAt(starts, ends, t) {         // index of the interval holding t, or -1
  const i = firstAtOrAfter(starts, t + 1e-12) - 1;
  return i >= 0 && t < ends[i] ? i : -1;
}

// The stretches of the recording a preprocessed signal does not cover (Q23): before its first sample, after its
// last, and wherever its samples are missing between two windows. `series`: {t0_s, dt_s, values} on recording
// time; less than `shortest` seconds is not worth a mark.
export const ABSENT_FILL = "rgba(110, 110, 110, 0.13)";
export const ABSENT_TEXT = "no preprocessed signal";
export function absentSpans(series, duration, shortest = 0.5) {
  const { t0_s: t0, dt_s: dt, values } = series;
  const n = values.length, out = [];
  const add = (a, b) => { if (b - a >= shortest) out.push([a, b]); };
  let last = -1;                                   // index of the last sample seen that holds a value
  for (let i = 0; i < n; i++) {
    if (values[i] !== values[i]) continue;         // NaN: no window lies here
    if (last < 0) add(0, t0 + i * dt);
    else if (i > last + 1) add(t0 + last * dt, t0 + i * dt);
    last = i;
  }
  if (last < 0) add(0, duration);
  else add(t0 + last * dt, duration);
  return out;
}

function hatch(ctx, rect) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.fillStyle = COLORS.padding;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.strokeStyle = "rgba(90, 90, 90, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let d = -rect.h; d < rect.w; d += 8) {
    ctx.moveTo(rect.x + d, rect.y + rect.h);
    ctx.lineTo(rect.x + d + rect.h, rect.y);
  }
  ctx.stroke();
  ctx.restore();
}

function frame(ctx, r) {
  ctx.strokeStyle = COLORS.axis;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w) - 1, Math.round(r.h) - 1);
}

// ---- the lanes ------------------------------------------------------------------------------------------------
// Layout of the canvas (CSS pixels) for a given size: the rectangles of the three lanes and of the two scales.
// `annotation`: the height of the annotation lane — 34 as on the report pages; taller in the consensus view, where
// its two halves are clicked, and for the three named lanes of the reveal.
export function layout(width, height, annotation = 34) {
  const left = 58, right = 14, top = 30, bottom = 34, gap = 8;
  const w = Math.max(50, width - left - right);
  const sqi = Math.max(70, Math.round((height - top - bottom) * 0.20));
  const signal = Math.max(80, height - top - bottom - annotation - sqi - 2 * gap);
  const ySignal = top, yAnnotation = ySignal + signal + gap, ySqi = yAnnotation + annotation + gap;
  return {
    width, height,
    plot: { x: left, w },
    topAxis: { x: left, y: 0, w, h: top },
    signal: { x: left, y: ySignal, w, h: signal },
    annotation: { x: left, y: yAnnotation, w, h: annotation },
    sqi: { x: left, y: ySqi, w, h: sqi },
    bottomAxis: { x: left, y: ySqi + sqi, w, h: bottom },
    all: { x: left, y: ySignal, w, h: ySqi + sqi - ySignal },
  };
}

// view: {start, span} in seconds of the recording. data: see app.js (`drawing()`).
export function drawLanes(ctx, L, view, data) {
  const { start, span } = view;
  const xOf = (t) => L.plot.x + (t - start) / span * L.plot.w;
  const clampX = (px) => Math.min(L.plot.x + L.plot.w, Math.max(L.plot.x, px));
  ctx.clearRect(0, 0, L.width, L.height);
  ctx.font = "11px system-ui, -apple-system, 'Segoe UI', sans-serif";
  ctx.textBaseline = "middle";

  // -- signal lane: white, the score behind, the grid, the signal
  const S = L.signal;
  const centre = data.threshold == null ? 0.5 : data.threshold;     // the colours' white is on the threshold (Q19)
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(S.x, S.y, S.w, S.h);
  if (data.bands) {
    const b = data.bands;
    for (let i = firstAtOrAfter(b.end, start); i < b.start.length && b.start[i] < start + span; i++) {
      const x0 = clampX(xOf(b.start[i])), x1 = clampX(xOf(b.end[i]));
      ctx.fillStyle = scoreColor(b.score[i], SCORE_ALPHA, centre);
      ctx.fillRect(x0, S.y, Math.max(0.5, x1 - x0), S.h);
    }
  }
  const R = data.review || null;                 // the consensus view: the stretch the keys act on is tinted
  let currentSpan = null;
  if (R && R.tint && R.current >= 0 && R.end[R.current] > start && R.start[R.current] < start + span) {
    currentSpan = [clampX(xOf(R.start[R.current])), clampX(xOf(R.end[R.current]))];
    ctx.fillStyle = CURRENT_TINT;
    ctx.fillRect(currentSpan[0], S.y, Math.max(STRETCH_MIN_PX, currentSpan[1] - currentSpan[0]), S.h);
  }
  if (data.absent) {                             // no preprocessed signal there: tinted, named when wide (Q23)
    ctx.textAlign = "center";
    for (const [a, b] of data.absent) {
      if (b <= start || a >= start + span) continue;
      const x0 = clampX(xOf(a)), x1 = clampX(xOf(b));
      ctx.fillStyle = ABSENT_FILL;
      ctx.fillRect(x0, S.y, x1 - x0, S.h);
      if (x1 - x0 >= ctx.measureText(ABSENT_TEXT).width + 16) {
        ctx.fillStyle = COLORS.text;
        ctx.fillText(ABSENT_TEXT, (x0 + x1) / 2, S.y + S.h - 12);
      }
    }
  }
  const [yMin, yMax] = data.yRange;
  const yOf = (v) => S.y + (yMax - v) / (yMax - yMin) * S.h;
  const ySteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
  const yStep = ySteps.find((s) => (yMax - yMin) / s <= 6) || 100;
  ctx.textAlign = "right";
  for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax + 1e-9; v += yStep) {
    const py = Math.round(yOf(v)) + 0.5;
    ctx.strokeStyle = COLORS.grid;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(S.x, py); ctx.lineTo(S.x + S.w, py); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = COLORS.text;
    ctx.fillText(Math.abs(v) < 1e-9 ? "0" : String(Math.round(v * 10) / 10), S.x - 6, py);
  }
  const ticks = timeTicks(start, span, Math.max(4, Math.floor(L.plot.w / 90)));
  ctx.strokeStyle = COLORS.grid;
  ctx.setLineDash([4, 3]);
  for (const t of ticks.values) {
    const px = Math.round(xOf(t)) + 0.5;
    if (px < S.x || px > S.x + S.w) continue;
    ctx.beginPath(); ctx.moveTo(px, S.y); ctx.lineTo(px, S.y + S.h); ctx.stroke();
  }
  ctx.setLineDash([]);
  if (data.series) drawSeries(ctx, data.series, start, span, S, yOf, COLORS.signal, 1);
  else if (data.seriesMessage) centred(ctx, S, data.seriesMessage);
  if (data.sighs) {                              // sighs: dashed lines over the signal, as on the pages (Q20)
    const g = data.sighs;
    ctx.save();
    ctx.globalAlpha = SIGH_ALPHA;
    ctx.lineWidth = 1;
    ctx.setLineDash(SIGH_DASH);
    for (let i = firstAtOrAfter(g.start_s, start); i < g.start_s.length && g.start_s[i] <= start + span; i++) {
      if (!g.code[i] || g.labels[g.code[i]] === NO_MARK) continue;
      const px = Math.round(xOf(g.start_s[i])) + 0.5;
      ctx.strokeStyle = g.colors[g.code[i]] || "#888888";
      ctx.beginPath(); ctx.moveTo(px, S.y); ctx.lineTo(px, S.y + S.h); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }
  if (currentSpan) {                             // the ends of the current stretch over the signal
    ctx.strokeStyle = "#555555";
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    for (const px of currentSpan) {
      ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, S.y); ctx.lineTo(Math.round(px) + 0.5, S.y + S.h); ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (data.signalNote) {                         // what the lanes around this signal belong to (Q18)
    ctx.save();
    ctx.font = "11.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
    ctx.textAlign = "left";
    const width = Math.min(S.w - 12, ctx.measureText(data.signalNote).width + 12);
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillRect(S.x + 4, S.y + 4, width, 18);
    ctx.fillStyle = COLORS.text;
    ctx.fillText(data.signalNote, S.x + 10, S.y + 13, S.w - 24);
    ctx.restore();
  }
  if (data.duration != null) {                                   // the end of the recording, as on the pages
    const px = xOf(data.duration);
    if (px > S.x && px < S.x + S.w) {
      ctx.strokeStyle = "#333333";
      ctx.setLineDash([1, 3]);
      ctx.beginPath(); ctx.moveTo(px, L.all.y); ctx.lineTo(px, L.all.y + L.all.h); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  frame(ctx, S);
  sideTitle(ctx, S, data.yTitle);

  // -- annotation lane: one lane; in the consensus view the consensus so far with its stretches (2.3, 2.4); after
  //    the reveal three named lanes (2.7)
  const A = L.annotation;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(A.x, A.y, A.w, A.h);
  const runsOf = (lane, rect) => {
    ctx.save();
    ctx.globalAlpha = LANE_ALPHA;
    for (let i = firstAtOrAfter(lane.end_s, start); i < lane.start_s.length && lane.start_s[i] < start + span; i++) {
      const x0 = clampX(xOf(lane.start_s[i])), x1 = clampX(xOf(lane.end_s[i]));
      const marked = lane.code[i] && lane.labels && lane.labels[lane.code[i]] !== NO_MARK;
      ctx.fillStyle = lane.colors[lane.code[i]] || "#bbbbbb";
      ctx.fillRect(x0, rect.y, Math.max(marked ? 2 : 0.5, x1 - x0), rect.h);  // a mark of one sample stays visible
    }
    ctx.restore();
  };
  if (data.named && data.named.length) {
    const h = A.h / data.named.length;
    ctx.save();
    ctx.font = "10.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
    data.named.forEach((entry, k) => {
      const rect = { x: A.x, y: A.y + k * h, w: A.w, h: h - (k < data.named.length - 1 ? 2 : 0) };
      runsOf(entry.lane, rect);
      if (entry.outlined && R) stretchOutlines(ctx, rect, R, xOf, clampX, start, span);
      ctx.textAlign = "left";
      ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
      ctx.fillRect(rect.x + 3, rect.y + 2, Math.min(rect.w - 6, ctx.measureText(entry.name).width + 10), rect.h - 4);
      ctx.fillStyle = COLORS.text;
      ctx.fillText(entry.name, rect.x + 8, rect.y + rect.h / 2, rect.w - 16);
    });
    ctx.restore();
  } else if (data.made) {
    madeRuns(ctx, A, data.made, xOf, clampX, start, span);
  } else if (data.lane) {
    runsOf(data.lane, A);
    if (R) stretchHalves(ctx, A, R, xOf, clampX, start, span);
  } else {
    centred(ctx, A, data.laneMessage || "no annotation file loaded");
  }
  frame(ctx, A);
  sideTitle(ctx, A, data.laneTitle || "Annot.");

  // -- SQI lane: bars of the quality index, its curve and limits, the score line and its threshold
  const Q = L.sqi;
  const qOf = (v) => Q.y + (1.05 - v) / 1.05 * Q.h;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(Q.x, Q.y, Q.w, Q.h);
  ctx.save();
  ctx.beginPath(); ctx.rect(Q.x, Q.y, Q.w, Q.h); ctx.clip();
  if (data.sqi && data.sqi.time_s.length > 1) {
    const t = data.sqi.time_s, v = data.sqi.value;
    const from = Math.max(0, firstAtOrAfter(t, start) - 1);
    ctx.globalAlpha = 0.35;
    for (let i = from; i < t.length - 1 && t[i] < start + span; i++) {
      const q = v[i];
      if (q !== q) continue;
      ctx.fillStyle = q >= SQI_GOOD ? COLORS.sqiGood : (q <= SQI_POOR ? COLORS.sqiPoor : COLORS.sqiMiddle);
      const x0 = xOf(t[i]), x1 = xOf(t[i + 1]), top = qOf(Math.min(q, 1));
      ctx.fillRect(x0, top, x1 - x0, Q.y + Q.h - top);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = COLORS.sqiCurve;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let pen = false;
    for (let i = from; i < t.length && t[i - 1 < 0 ? 0 : i - 1] < start + span; i++) {
      if (v[i] !== v[i]) { pen = false; continue; }
      if (pen) ctx.lineTo(xOf(t[i]), qOf(v[i])); else ctx.moveTo(xOf(t[i]), qOf(v[i]));
      pen = true;
    }
    ctx.stroke();
    for (const [limit, color] of [[SQI_GOOD, COLORS.sqiGood], [SQI_POOR, COLORS.sqiPoor]]) {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.7;
      ctx.setLineDash([1, 3]);
      ctx.beginPath(); ctx.moveTo(Q.x, qOf(limit)); ctx.lineTo(Q.x + Q.w, qOf(limit)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
  } else if (data.sqiMessage) {
    centred(ctx, Q, data.sqiMessage);
  }
  if (data.threshold != null) {
    ctx.strokeStyle = COLORS.score;
    ctx.globalAlpha = 0.9;
    ctx.setLineDash([5, 3]);
    ctx.beginPath(); ctx.moveTo(Q.x, qOf(data.threshold)); ctx.lineTo(Q.x + Q.w, qOf(data.threshold)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  if (data.line && data.line.time.length) {
    const t = data.line.time, v = data.line.value;
    const from = Math.max(0, firstAtOrAfter(t, start) - 1);
    ctx.strokeStyle = COLORS.score;
    ctx.fillStyle = COLORS.score;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let pen = false, i = from;
    for (; i < t.length; i++) {
      if (v[i] !== v[i]) { pen = false; continue; }
      if (pen) ctx.lineTo(xOf(t[i]), qOf(v[i])); else ctx.moveTo(xOf(t[i]), qOf(v[i]));
      pen = true;
      if (t[i] > start + span) break;
    }
    ctx.stroke();
    for (let k = from; k <= Math.min(i, t.length - 1); k++) {
      if (v[k] !== v[k]) continue;
      ctx.beginPath(); ctx.arc(xOf(t[k]), qOf(v[k]), 2.4, 0, 2 * Math.PI); ctx.fill();
    }
  }
  ctx.restore();
  ctx.textAlign = "right";
  ctx.fillStyle = COLORS.text;
  for (const v of [0, 0.25, 0.5, 0.75, 1]) ctx.fillText(v === 0 || v === 1 ? String(v) : v.toFixed(2), Q.x - 6, qOf(v));
  frame(ctx, Q);
  sideTitle(ctx, Q, data.sqiTitle || "SQI / score");

  // -- the padded start and end: shaded over the three lanes, no score there (3.5)
  if (data.padding) {
    const spans = [];
    if (data.padding.start_s > 0) spans.push([0, data.padding.start_s]);
    if (data.padding.valid_end_s != null && data.duration != null) spans.push([data.padding.valid_end_s, data.duration]);
    for (const [a, b] of spans) {
      const x0 = clampX(xOf(a)), x1 = clampX(xOf(b));
      if (x1 - x0 < 0.5) continue;
      for (const lane of [S, A, Q]) hatch(ctx, { x: x0, y: lane.y, w: x1 - x0, h: lane.h });
      if (x1 - x0 > 60) {
        ctx.fillStyle = "#333333";
        ctx.textAlign = "left";
        ctx.fillText("padding", x0 + 6, S.y + 12);
      }
    }
  }

  // -- bottom scale: recording time
  const B = L.bottomAxis;
  ctx.fillStyle = COLORS.text;
  ctx.strokeStyle = COLORS.axis;
  ctx.textAlign = "center";
  for (const t of ticks.values) {
    const px = Math.round(xOf(t)) + 0.5;
    if (px < B.x - 0.5 || px > B.x + B.w + 0.5) continue;
    ctx.beginPath(); ctx.moveTo(px, B.y); ctx.lineTo(px, B.y + 4); ctx.stroke();
    ctx.fillText(formatSeconds(t, ticks.step), px, B.y + 12);
  }
  ctx.fillText("Time of the recording (s)", B.x + B.w / 2, B.y + 26);

  // -- top scale: preprocessed seconds, where there is preprocessed signal (3.2)
  const T = L.topAxis;
  ctx.fillStyle = COLORS.muted;
  ctx.strokeStyle = COLORS.muted;
  if (data.runs && data.runs.length && data.factor) {
    const step = TIME_STEPS.find((s) => span * data.factor / s <= Math.max(4, Math.floor(L.plot.w / 90))) || 7200;
    for (const run of data.runs) {                  // run: recording [start_s, end_s] is preprocessed [pre_start_s, …]
      const a = Math.max(run.start_s, start), b = Math.min(run.end_s, start + span);
      if (b <= a) continue;
      const preOf = (t) => run.pre_start_s + (t - run.start_s) * data.factor;
      for (let k = Math.ceil(preOf(a) / step - 1e-9); k * step <= preOf(b) + 1e-9; k++) {
        const px = Math.round(xOf(run.start_s + (k * step - run.pre_start_s) / data.factor)) + 0.5;
        ctx.beginPath(); ctx.moveTo(px, T.y + T.h - 5); ctx.lineTo(px, T.y + T.h); ctx.stroke();
        ctx.fillText(formatSeconds(k * step, step), px, T.y + T.h - 12);
      }
    }
    ctx.textAlign = "left";
    ctx.fillText(`Preprocessed time (s) — recording time × ${data.factor.toFixed(3)}`, T.x, T.y + 6);
  }

  // -- the pointer
  if (data.pointer != null && data.pointer >= start && data.pointer <= start + span) {
    const px = Math.round(xOf(data.pointer)) + 0.5;
    ctx.strokeStyle = COLORS.pointer;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px, L.all.y); ctx.lineTo(px, L.all.y + L.all.h); ctx.stroke();
  }
}

// The stretches of the consensus view over the annotation lane (2.3, 2.4). R: `start`, `end` (s), per stretch
// `upper` and `lower` (the colours of the two marks, in the order drawn for it), `fill` (the colour of the mark
// chosen, null when not answered), `current`, `opened`. A stretch not answered, or opened again, is two halves; an
// answered one is one band, outlined.
export function stretchRect(R, i, rect, xOf, clampX) {
  const x0 = clampX(xOf(R.start[i])), x1 = clampX(xOf(R.end[i]));
  const w = Math.max(STRETCH_MIN_PX, x1 - x0);
  const x = Math.min(x0, rect.x + rect.w - w);
  return { x, y: rect.y, w, h: rect.h };
}

function stretchHalves(ctx, rect, R, xOf, clampX, start, span) {
  ctx.save();
  for (let i = 0; i < R.start.length; i++) {
    if (R.end[i] <= start || R.start[i] >= start + span) continue;
    const r = stretchRect(R, i, rect, xOf, clampX);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.globalAlpha = LANE_ALPHA;
    if (R.fill[i] && i !== R.opened) {
      ctx.fillStyle = R.fill[i];
      ctx.fillRect(r.x, r.y, r.w, r.h);
    } else {
      const half = Math.floor(r.h / 2);
      ctx.fillStyle = R.upper[i];
      ctx.fillRect(r.x, r.y, r.w, half - 1);
      ctx.fillStyle = R.lower[i];
      ctx.fillRect(r.x, r.y + half + 1, r.w, r.h - half - 1);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = i === R.current ? 2.5 : 1.2;
    ctx.setLineDash(i === R.opened ? [4, 2] : []);
    const inset = ctx.lineWidth / 2;
    ctx.strokeRect(r.x + inset, r.y + inset, Math.max(1, r.w - 2 * inset), r.h - 2 * inset);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

// The lane being made in the Annotate activity (483, criterion 1.2). M: `confirmed` and `proposal`, runs with
// `start_s`, `end_s`, `code` (0: nothing there); `colors` per code; `preview`, the stretch being dragged
// (`start_s`, `end_s`, `color`, null for erase), or null. The proposal is faint and narrower; a confirmed mark is
// solid over the whole height, so the two differ by more than their shade.
function madeRuns(ctx, rect, M, xOf, clampX, start, span) {
  ctx.save();
  const inset = Math.round(rect.h * PROPOSAL_INSET);
  const each = (runs, alpha, y, h) => {
    ctx.globalAlpha = alpha;
    for (let i = firstAtOrAfter(runs.end_s, start); i < runs.start_s.length && runs.start_s[i] < start + span; i++) {
      if (!runs.code[i]) continue;
      const x0 = clampX(xOf(runs.start_s[i])), x1 = clampX(xOf(runs.end_s[i]));
      ctx.fillStyle = M.colors[runs.code[i]] || "#bbbbbb";
      ctx.fillRect(x0, y, Math.max(1, x1 - x0), h);
    }
  };
  each(M.proposal, PROPOSAL_ALPHA, rect.y + inset, rect.h - 2 * inset);
  each(M.confirmed, LANE_ALPHA, rect.y, rect.h);
  ctx.globalAlpha = 1;
  if (M.preview && M.preview.end_s > start && M.preview.start_s < start + span) {
    const x0 = clampX(xOf(M.preview.start_s)), x1 = clampX(xOf(M.preview.end_s)), w = Math.max(1, x1 - x0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x0, rect.y, w, rect.h);
    if (M.preview.color) {
      ctx.globalAlpha = LANE_ALPHA;
      ctx.fillStyle = M.preview.color;
      ctx.fillRect(x0, rect.y, w, rect.h);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 1.5;
    ctx.setLineDash(M.preview.color ? [] : [4, 2]);
    ctx.strokeRect(x0 + 0.75, rect.y + 0.75, Math.max(1, w - 1.5), rect.h - 1.5);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function stretchOutlines(ctx, rect, R, xOf, clampX, start, span) {
  ctx.save();
  ctx.strokeStyle = "#111111";
  ctx.lineWidth = 1.2;
  for (let i = 0; i < R.start.length; i++) {
    if (R.end[i] <= start || R.start[i] >= start + span) continue;
    const r = stretchRect(R, i, rect, xOf, clampX);
    ctx.strokeRect(r.x + 0.6, r.y + 0.6, Math.max(1, r.w - 1.2), r.h - 1.2);
  }
  ctx.restore();
}

function centred(ctx, rect, text) {
  ctx.save();
  ctx.fillStyle = COLORS.muted;
  ctx.textAlign = "center";
  ctx.font = "12px system-ui, -apple-system, 'Segoe UI', sans-serif";
  ctx.fillText(text, rect.x + rect.w / 2, rect.y + rect.h / 2, rect.w - 12);
  ctx.restore();
}

function sideTitle(ctx, rect, text) {
  ctx.save();
  ctx.translate(12, rect.y + rect.h / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.text;
  ctx.fillText(text, 0, 0, rect.h + 30);
  ctx.restore();
}

// ---- the strip of the whole recording -------------------------------------------------------------------------
export function drawOverview(ctx, width, height, view, data) {
  ctx.clearRect(0, 0, width, height);
  if (!data.duration) return;
  const pad = 2, strip = 9;
  const rect = { x: pad, y: pad, w: width - 2 * pad, h: height - 2 * pad - strip };
  const xOf = (t) => rect.x + t / data.duration * rect.w;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h + strip);
  if (data.overviewSeries) {
    const [a, b] = data.overviewRange;
    const yOf = (v) => rect.y + (b - v) / (b - a || 1) * rect.h;
    drawSeries(ctx, data.overviewSeries, 0, data.duration, rect, yOf, "rgba(46, 134, 171, 0.75)", 1);
  }
  if (data.bands) {
    const b = data.bands;
    const centre = data.threshold == null ? 0.5 : data.threshold;
    for (let i = 0; i < b.start.length; i++) {
      ctx.fillStyle = scoreColor(b.score[i], 0.9, centre);
      ctx.fillRect(xOf(b.start[i]), rect.y + rect.h, Math.max(0.5, xOf(b.end[i]) - xOf(b.start[i])), strip);
    }
  }
  if (data.marks) {                              // the consensus view: where the stretches are, answered or not
    const m = data.marks;
    for (let i = 0; i < m.start.length; i++) {
      ctx.fillStyle = m.answered[i] ? STRETCH_ANSWERED : STRETCH_OPEN;
      ctx.fillRect(xOf(m.start[i]), rect.y + rect.h, Math.max(2, xOf(m.end[i]) - xOf(m.start[i])), strip);
    }
  }
  if (data.padding) {
    if (data.padding.start_s > 0) hatch(ctx, { x: rect.x, y: rect.y, w: xOf(data.padding.start_s) - rect.x, h: rect.h + strip });
    if (data.padding.valid_end_s != null) {
      const x0 = xOf(data.padding.valid_end_s);
      hatch(ctx, { x: x0, y: rect.y, w: rect.x + rect.w - x0, h: rect.h + strip });
    }
  }
  ctx.strokeStyle = "#999999";
  ctx.lineWidth = 1;
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h + strip - 1);
  const x0 = Math.max(rect.x, xOf(view.start)), x1 = Math.min(rect.x + rect.w, xOf(view.start + view.span));
  ctx.fillStyle = "rgba(0, 0, 0, 0.10)";
  ctx.fillRect(x0, rect.y, Math.max(2, x1 - x0), rect.h + strip);
  ctx.strokeStyle = "#111111";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x0 + 0.5, rect.y + 0.5, Math.max(2, x1 - x0) - 1, rect.h + strip - 1);
}
