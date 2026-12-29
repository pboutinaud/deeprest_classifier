// See topics/481_SIGNAL_VIEWER/481_SPECS_SIGNAL_VIEWER.md
// The page: it gives the files the user chooses to the worker (which runs the project's Python), keeps what the
// engine returns, and draws it (draw.js). Nothing is computed here but the picture; no file content leaves the
// browser.
// The consensus activity (topics/482_SIGNAL_VIEWER_CONSENSUS/482_SPECS_SIGNAL_VIEWER_CONSENSUS.md): where an
// annotation lane and the classifier disagree, the user says which is right without being told which is which
// (review.js); "Save results" hands the browser one h5 file with the classifier's results and that consensus.
// The Annotate activity (topics/483_SIGNAL_VIEWER_ANNOTATION/483_SPECS_SIGNAL_VIEWER_ANNOTATION.md): the user makes
// an annotation lane by painting over the classifier's proposal or accepting it (annotate.js); the engine gives
// the lane from the operations, and "Save results" writes it with the rest.
// The list of recordings (topics/484_SIGNAL_VIEWER_FILES/484_SPECS_SIGNAL_VIEWER_FILES.md): where the address serves
// one, the user chooses the recording in a table that can be filtered and ordered (catalogue.js).
import { ABSENT_FILL, COLORS, NO_MARK, SCORE_ALPHA, SQI_GOOD, SQI_POOR, STRETCH_ANSWERED, STRETCH_OPEN,
         absentSpans, clock, drawLanes, drawOverview, indexAt, labelColors, layout, markColor, scoreColor,
         seriesRange, stretchRect } from "./draw.js";
import * as R from "./review.js";
import * as AN from "./annotate.js";
import * as C from "./catalogue.js";
import * as LAB from "./lab.js";

const $ = (id) => document.getElementById(id);
const PAGE_S = 300;                    // a view of the paged mode, as a page of the reports
const THRESHOLD_NAMES = {
  "pooled": "all cohorts (as the reports)",
  "MRI": "scanner cohorts",
  "EEG-belt": "belt cohorts",
};
const REASONS = {
  start_padding: "in the padding at the start", end_padding: "in the padding at the end",
  size: "not a whole window", nan: "holds missing samples",
};

// ---- the engine -----------------------------------------------------------------------------------------------
const worker = new Worker("worker.js", { type: "module" });
const waiting = new Map();
let nextId = 0;
const bootStarted = performance.now();

worker.onmessage = (message) => {
  const data = message.data;
  if (data.event === "boot") {
    const what = { runtime: "the runtime is loaded", packages: "numpy, scipy and h5py are loaded",
                   engine: "the engine is loaded" }[data.stage] || data.stage;
    $("engine-status").textContent = `Starting the engine… ${what} (${data.seconds.toFixed(0)} s)`;
    return;
  }
  const entry = waiting.get(data.id);
  if (!entry) return;
  waiting.delete(data.id);
  if (data.ok) entry.resolve(data.result); else entry.reject(new Error(data.error));
};
worker.onerror = (event) => {
  showMessage("The engine could not start: " + (event.message || "the worker failed to load."));
  $("engine-status").textContent = "The engine did not start.";
};

function call(cmd, args = {}, file = undefined) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, args, file });
  });
}

// ---- what the page knows --------------------------------------------------------------------------------------
const state = {
  ready: false, about: null,
  facts: null,              // what the signal file holds
  channel: null,            // what select_channel returned for the scored channel: the scores, the quality index
                            // and the annotations shown are this channel's
  shown: null,              // another channel drawn in the signal lane, read by show_channel (Q18); null: the scored one
  showRequest: 0,           // counts the channels asked to be shown: a late answer is dropped
  sighsOn: true,            // the sighs of the annotation file as lines over the signal (Q20)
  runs: [],                 // stretches of recording that carry preprocessed signal: {start_s, end_s, pre_start_s}
  annotation: null,         // the engine's annotation state
  lanes: {},                // lane name -> {start_s, end_s, code, labels, colors}
  laneName: "",
  viewMode: "raw", amplitude: "report", thresholdName: "pooled",
  nav: { start: 0, span: PAGE_S },
  points: null, scores: null, done: 0, total: 0, scoring: false, stopped: false, modelUsed: "",
  summary: null, pointer: null,
  generation: 0,            // changes with the recording or the channel: late answers of the engine are dropped
  timings: {},
  // -- the consensus (482)
  activity: { "#consensus": "consensus", "#annotate": "annotate" }[globalThis.location && globalThis.location.hash] || "view",
  blind: false,             // the review of this recording can still be recorded as blind: the consensus view was
                            // on from the loading of the signal file, and nothing of the classifier was shown (2.11)
  review: null,             // the review under way (review.js); null: none
  reviewLanes: null,        // the engine's answer: the lanes that can be compared, or why there is none
  reviewNote: "",           // what was restored from a saved file, or why a saved review was not
  noRestore: false,         // the user started over: the review saved in the annotation file is not put back
  reviewerName: "",         // typed once, kept for the next recording of this visit (nothing is stored)
  saving: false, lastSave: null, build: "",
  revealing: false,         // the reveal is being computed: no answer and no second reveal meanwhile
  opening: 0,               // files being opened or removed: the review is about to go, it takes no answer
  // -- the Annotate activity (483)
  made: null,               // the lane being made for the scored channel (annotate.js); null: none yet
  madeState: null,          // the engine's answer: whether a lane can be made, the lanes made earlier in the file
  madeRequest: 0,           // counts the lanes asked for: a late answer is dropped
  // -- the list of recordings (484)
  list: null,               // the list the address serves, its filters, order and position; null: none
};
const viewer = { state, call, ready: false, busy: 0 };
window.viewer = viewer;       // for the checks run in a browser (topics/481_SIGNAL_VIEWER/probes)

// ---- small helpers --------------------------------------------------------------------------------------------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

function rows(dl, list) {
  dl.replaceChildren();
  for (const [name, value, kind] of list) {
    if (kind === "sub") dl.append(el("dd", { class: "sub", text: `${name}: ${value}` }));
    else dl.append(el("dt", { text: name }), el("dd", { text: value }));
  }
}

const fixed = (v, digits) => (v == null || v !== v ? "—" : Number(v).toFixed(digits));
const seconds = (v) => (v == null ? "—" : v >= 100 ? `${v.toFixed(0)} s` : `${v.toFixed(1)} s`);
const percent = (v) => (v == null || v !== v ? "—" : `${(100 * v).toFixed(0)} %`);

function showMessage(text, kind = "error") {
  const box = $("message");
  box.textContent = text;
  box.className = "message" + (kind === "info" ? " info" : "");
  box.hidden = !text;
}

function threshold() {
  return state.about ? state.about.thresholds[state.thresholdName] : null;
}

async function tracked(work) {            // counts what is under way, so a check can wait for the page to settle
  viewer.busy++;
  try { return await work(); } finally { viewer.busy--; }
}

// ---- the consensus: what the page is in ------------------------------------------------------------------------
const inConsensus = () => state.activity === "consensus";
const inAnnotate = () => state.activity === "annotate";
// Nothing of the classifier is on the page: in the consensus view, until the reveal (2.2).
const blindView = () => inConsensus() && !(state.review && state.review.revealed);
// Answers fix the threshold, the lane compared and the scored channel (2.8).
const reviewLocked = () => R.locked(state.review);
const unsavedReview = () => Boolean(state.review) && state.review.dirty && R.hasAnswers(state.review);
// The Annotate activity (483): operations fix the scored channel and the cohort — both change the scores, and an
// accept replayed on other scores would confirm other marks; the threshold stays free (1.4).
const madeLocked = () => AN.hasOperations(state.made);
// Not saved: operations held since the last save, or operations of the file saved that were taken back since.
const unsavedMade = () => Boolean(state.made) && state.made.dirty && (madeLocked() || state.made.inFile);
const unsaved = () => unsavedReview() || unsavedMade();
const allComputed = () => Boolean(state.channel) && state.total > 0 && state.done === state.total;
const unsavedSays = () => {
  if (unsavedReview()) return "The review has answers that are not saved: save the results, or start over, before ";
  if (madeLocked()) return "The lane being made has operations that are not saved: save the results, or start over, before ";
  return "The operations of the file saved were taken back since, and that is not saved: save the results again before ";
};
// No answer is taken while the reveal is computed or a file is opened or removed.
const frozen = () => state.revealing || state.opening > 0;
async function whileOpening(work) {
  state.opening++;
  try { return await work(); } finally { state.opening--; }
}
// What the stretches were listed for is changing (threshold, lane, cohort): they take no answer meanwhile, and are
// listed again by `refreshReview`.
function dropReview() {
  if (!state.review) return;
  state.review = null;
  state.reviewNote = "";
  if (inConsensus()) afterReview();
}
viewer.blindView = blindView;

// ---- loading --------------------------------------------------------------------------------------------------
// `started`: when the user chose the recording; `ask`: the row of the list this file was fetched for (see
// `openListed`) — a recording loaded any other way supersedes a row whose files are still on their way.
async function openSignal(file, { started = performance.now(), ask = null } = {}) {
  return tracked(() => whileOpening(async () => {
    if (unsaved()) {
      showMessage(unsavedSays() + "loading another recording.");
      $("signal-file").value = "";
      return false;
    }
    showMessage("");
    await booted;                              // a file chosen while the engine starts waits for it
    if (!state.ready) return false;
    $("engine-status").textContent = `Reading ${file.name}…`;
    let facts;
    try {
      facts = await call("open_signal", {}, file);
    } catch (error) {
      showMessage(`${file.name} could not be read: ${error.message}`);
      $("engine-status").textContent = state.facts ? `${state.facts.file} is still shown.` : "No file loaded.";
      return false;
    }
    if (facts.error) {
      showMessage(`${file.name}: ${facts.error}`);
      $("engine-status").textContent = state.facts ? `${state.facts.file} is still shown.` : "No file loaded.";
      return false;
    }
    if (ask === null) { listAsk++; listBusy = null; }
    state.generation++;
    state.showRequest++;
    Object.assign(state, { facts, channel: null, shown: null, runs: [], annotation: null, lanes: {}, laneName: "", points: null,
                           scores: null, done: 0, total: 0, summary: null, pointer: null, stopped: false,
                           modelUsed: "", timings: { file_chosen: started, engine_start_s: state.timings.engine_start_s },
                           review: null, reviewLanes: null, reviewNote: "", noRestore: false,
                           made: null, madeState: null,
                           fromLab: null,                // set after the load, for a recording of the lab server
                           blind: inConsensus() });      // blind only if the consensus view is on from the start
    $("welcome").hidden = true;
    $("workspace").hidden = false;
    hideList();                                // the list, if it is shown, gives way to the recording
    $("choose-annotation").disabled = false;
    $("annotation-file").value = "";           // or choosing the same annotation file again would tell the page nothing
    fillChannels();
    renderChannelNote();
    fillCohort();
    fillLanes();
    resize();
    renderPanel();
    if (facts.channels_without_rate && facts.channels_without_rate.length) {
      showMessage(`Not listed, for want of a sampling rate: ${facts.channels_without_rate.join(", ")}.`, "info");
    }
    if (facts.default_channel) await selectChannel(facts.default_channel);
    else {
      showMessage("This file holds none of the respiration channels the pipeline reads. Choose a channel in the " +
                  "list, then “Score this channel”.", "info");
      $("engine-status").textContent = `${facts.file}: choose a channel.`;
      draw();
    }
    return true;
  }));
}

// A recording the lab server sent reduced holds the breathing channel alone (485 criterion 3.6).
function renderChannelNote() {
  const reduced = Boolean(state.fromLab && state.fromLab.reduced);
  $("channel-note").hidden = !reduced;
  $("channel-note").textContent = reduced
    ? "From the lab server, reduced to the breathing channel: the other channels are in the whole file." : "";
}

function fillChannels() {
  const select = $("channel");
  select.replaceChildren();
  if (!state.facts.default_channel) select.append(el("option", { value: "", text: "choose a channel…" }));
  const scored = state.channel ? state.channel.name : null;
  for (const c of state.facts.channels) {
    select.append(el("option", { value: c.name,
                                 text: `${c.name} — ${fixed(c.sampling_rate, 0)} Hz, ${clock(c.duration_s)}` +
                                       (c.name === scored ? " · scored" : "") }));
  }
  const now = shownChannel();
  select.value = now ? now.name : (state.facts.default_channel || "");
}

// The channel drawn in the signal lane: the scored one, unless another was chosen in the list (Q18).
function shownChannel() {
  return state.shown || state.channel;
}

// What follows the channel shown and the channel scored: the list, the button that scores, the line at the top.
function renderChannelControls() {
  if (!state.facts) return;
  fillChannels();
  $("score-channel").hidden = !state.shown;
  const now = shownChannel();
  if (!now) return;
  let text = `${state.facts.file} — ${now.name}`;
  if (state.shown) text += state.channel ? ` shown · scores of ${state.channel.name}` : " shown, not scored";
  $("engine-status").textContent = text;
}

// Another channel chosen in the list (Q18): it replaces the signal in the signal lane and nothing else. The
// scores, the quality index, the annotations and the place in the recording stay; "Score this channel" runs the
// preprocessing and the classifier on it when the user wants that.
async function chooseChannel(name) {
  showMessage("");
  if (state.channel && name === state.channel.name) {
    state.showRequest++;
    state.shown = null;
    afterShown();
    return;
  }
  await tracked(async () => {
    const generation = state.generation, request = ++state.showRequest;
    $("engine-status").textContent = `Reading the channel ${name}…`;
    let shown;
    try {
      shown = await call("show_channel", { name });
    } catch (error) {
      shown = { error: `The channel ${name} could not be read: ${error.message}` };
    }
    if (generation !== state.generation || request !== state.showRequest) return;
    if (shown.error) {
      showMessage(shown.error);
      renderChannelControls();
      return;
    }
    state.shown = shown;
    afterShown();
  });
}

function afterShown() {
  const now = shownChannel();
  if (now) state.overviewRange = seriesRange(now.raw);
  renderChannelControls();
  renderLegend();
  renderPanel();
  resize();
}

function fillCohort() {
  const known = state.facts.cohort_known;
  $("cohort-box").hidden = known;
  const select = $("cohort");
  select.replaceChildren(el("option", { value: "", text: "not known" }));
  for (const name of state.facts.cohorts) select.append(el("option", { value: name, text: name }));
}

// Reads a channel, preprocesses it and has it scored: everything shown becomes this channel's. `keepView`: the
// place in the recording stays (a channel scored on demand); a new recording starts at its beginning.
async function selectChannel(name, { keepView = false } = {}) {
  if (reviewLocked()) {
    showMessage("The scored channel is fixed while the review has answers: start over to change it.", "info");
    return undefined;
  }
  if (madeLocked()) {
    showMessage("The scored channel is fixed while the lane being made has operations of this session: undo them, " +
                "or start over, to change it.", "info");
    return undefined;
  }
  return tracked(async () => {
    const generation = ++state.generation;
    state.showRequest++;
    Object.assign(state, { channel: null, shown: null, runs: [], lanes: {}, laneName: "", points: null, scores: null,
                           done: 0, total: 0, summary: null, stopped: false, scoring: false, pointer: null,
                           review: null, reviewLanes: null, reviewNote: "", made: null, madeState: null });
    $("score-channel").hidden = true;
    refreshReadout();
    $("engine-status").textContent = `Reading the channel ${name} and preprocessing it…`;
    draw();
    renderPanel();
    let channel;
    try {
      channel = await call("select_channel", { name });
    } catch (error) {
      if (generation === state.generation) showMessage(`The channel ${name} could not be read: ${error.message}`);
      return;
    }
    if (generation !== state.generation) return;
    if (channel.error) { showMessage(channel.error); return; }
    state.channel = channel;
    state.annotation = channel.annotation;
    if (state.annotation.loaded && state.annotation.mismatch) {
      showMessage(`The annotations of ${state.annotation.file} are not shown. ${state.annotation.mismatch}`, "info");
    }
    state.total = channel.windows ? channel.windows.start_s.length : 0;
    state.modelUsed = channel.model_used;
    state.runs = runsOf(channel);
    state.overviewRange = seriesRange(channel.raw);
    channel.absent = channel.preprocessed ? absentSpans(channel.preprocessed, channel.duration_s) : [];
    if (!keepView) {
      state.nav.start = 0;
      state.nav.span = PAGE_S;
    }
    fillLanes();
    resize();
    if (state.timings.first_display_s == null && state.timings.file_chosen != null) {
      state.timings.first_display_s = (performance.now() - state.timings.file_chosen) / 1000;
    }
    state.timings.channel_chosen = performance.now();
    state.timings.engine = channel.seconds;
    state.timings.scores_s = null;               // the time of the scores is that of the channel scored now
    state.timings.windows = null;
    state.timings.stopped = false;
    renderChannelControls();
    if (channel.preprocess_error) {
      showMessage(`The preprocessing could not handle this channel, so it has no window and no score ` +
                  `(${channel.preprocess_error}). The channel as stored is shown.`, "info");
    }
    renderLegend();
    draw();
    if (state.annotation.default_lane) await showLane(state.annotation.default_lane, generation);
    await refreshSummary(generation);
    loadOtherLanes(generation);
    scoreLoop(generation);                     // not awaited: the page is usable while the scores come in (5.3)
    refreshReview(generation);                 // the consensus view says what it waits for
    refreshMade(generation);                   // the Annotate activity draws the proposal as the scores come in
  });
}

// The stretches of the recording that carry preprocessed signal: successive windows whose preprocessed start
// follows their recording start by the applied factor belong to the same stretch.
// The stretches of recording time that carry preprocessed signal: successive windows that touch or overlap, read
// on one clock (preprocessed time = recording time × factor + offset). A hole between two windows — a stretch the
// pipeline kept no window of — ends a run, and so would a change of offset.
function runsOf(channel) {
  const w = channel.windows;
  if (!w || !w.start_s.length) return [];
  const sample = 1 / ((channel.target_fs || 200) * channel.factor);
  const out = [];
  for (let i = 0; i < w.start_s.length; i++) {
    const offset = w.pre_start_s[i] - w.start_s[i] * channel.factor;
    const last = out[out.length - 1];
    if (last && w.start_s[i] <= last.end_s + sample && Math.abs(offset - last.offset) < 1e-6) {
      last.end_s = Math.max(last.end_s, w.end_s[i]);
    } else {
      out.push({ start_s: w.start_s[i], end_s: w.end_s[i], pre_start_s: w.pre_start_s[i], offset });
    }
  }
  return out;
}

async function scoreLoop(generation) {
  if (state.scoring || !state.total) { renderProgress(); return; }
  state.scoring = true;
  viewer.busy++;
  renderProgress();
  try {
    while (generation === state.generation && !state.stopped && state.done < state.total) {
      const step = await call("score_next", { count: 1 });
      if (generation !== state.generation) return;
      takeScores(step);
      renderProgress();
      requestDraw();
      if (state.done % 6 === 0 || state.done === state.total) {
        await refreshSummary(generation);
        if (generation === state.generation && inAnnotate()) await madeLane(generation);     // the proposal grows (1.3)
      }
    }
    if (generation === state.generation && summaryIsBehind()) await refreshSummary(generation);    // stopped
    if (generation === state.generation && madeIsBehind()) await madeLane(generation);             // (1.3)
    if (generation === state.generation && state.done === state.total && state.timings.scores_s == null) {
      state.timings.scores_s = (performance.now() - state.timings.channel_chosen) / 1000;
      state.timings.windows = state.total;
      renderTimings();
    }
    if (generation === state.generation && state.done === state.total) await refreshReview(generation);
  } catch (error) {
    if (generation === state.generation) {
      showMessage(`The scoring stopped: ${error.message}`);
      if (summaryIsBehind()) await refreshSummary(generation);
    }
  } finally {
    viewer.busy--;
    if (generation === state.generation) {
      state.scoring = false;
      renderProgress();
      renderPanel();
      renderSave();
      if (inConsensus()) requestDraw();        // the lane says what the consensus waits for
    }
  }
}

// The panel's figures are those of `summary`, asked for every sixth window: behind when the scoring ends elsewhere.
function summaryIsBehind() {
  return Boolean(state.channel) && (!state.summary || state.summary.windows.done !== state.done);
}

function takeScores(answer) {
  state.points = answer.points;
  state.scores = answer.all_scores;
  state.modelUsed = answer.model_used;
  if (answer.done != null) { state.done = answer.done; state.total = answer.total; }
  refreshReadout();
  // the question about the cohort stays only while no file answers it (an annotation file may)
  if ("cohort" in answer && state.facts) {
    $("cohort-box").hidden = state.facts.cohort_known || (Boolean(answer.cohort) && !$("cohort").value);
  }
}

async function openAnnotation(file) {
  if (unsaved()) {
    showMessage(unsavedSays() + "loading another annotation file.");
    $("annotation-file").value = "";
    return false;
  }
  return tracked(() => whileOpening(async () => {
    const generation = state.generation;
    let answer;
    try {
      answer = await call("open_annotation", {}, file);
    } catch (error) {
      showMessage(`${file.name} could not be read: ${error.message}`);
      return false;
    }
    if (answer.error) {
      if (generation === state.generation) showMessage(`${file.name}: ${answer.error}`);
      return false;
    }
    // Another channel was chosen meanwhile: the engine holds the file, and that channel's answer, which comes
    // after this one, brings its lanes and shows the button that removes them.
    if (generation !== state.generation) return true;
    showMessage("");
    state.annotation = answer;
    const lanes = state.lanes = {};
    state.laneName = "";
    Object.assign(state, { review: null, reviewLanes: null, reviewNote: "", noRestore: false, made: null, madeState: null });
    fillLanes();
    if (answer.mismatch) {
      showMessage(`The annotations of ${answer.file} are not shown. ${answer.mismatch}`, "info");
    }
    const scores = await call("scores");       // the annotation file may say the cohort: the models may change
    if (generation !== state.generation || state.lanes !== lanes) return true;
    takeScores(scores);
    if (answer.default_lane) await showLane(answer.default_lane, generation);
    else { renderLegend(); draw(); }
    await refreshSummary(generation);
    loadOtherLanes(generation);
    await refreshReview(generation);
    await refreshMade(generation);             // a lane made earlier in this file is where Annotate starts from (4.1)
    return true;
  }));
}

async function closeAnnotation() {
  if (unsaved()) {
    showMessage(unsavedSays() + "removing the annotations.");
    return undefined;
  }
  return tracked(() => whileOpening(async () => {
    const generation = state.generation;
    const answer = await call("close_annotation");
    $("annotation-file").value = "";
    if (generation !== state.generation) return;       // the channel chosen meanwhile is read without annotations
    state.annotation = answer;
    const lanes = state.lanes = {};
    state.laneName = "";
    Object.assign(state, { review: null, reviewLanes: null, reviewNote: "", noRestore: false, made: null, madeState: null });
    fillLanes();
    const scores = await call("scores");
    if (generation !== state.generation || state.lanes !== lanes) return;
    takeScores(scores);
    renderLegend();
    draw();
    await refreshSummary(generation);
    await refreshReview(generation);
    await refreshMade(generation);
  }));
}

function fillLanes() {
  $("close-annotation").hidden = !(state.annotation && state.annotation.loaded);
  const select = $("lane");
  select.replaceChildren();
  const a = state.annotation;
  const names = a && a.loaded && !a.mismatch ? Object.keys(a.lanes) : [];
  if (!a || !a.loaded) select.append(el("option", { value: "", text: "no annotation file loaded" }));
  else if (a.mismatch) select.append(el("option", { value: "", text: "not shown with this channel" }));
  else {
    // in the consensus view the list is that of the lanes that can be compared with the classifier (1.3)
    const compared = inConsensus() && state.reviewLanes && state.reviewLanes.lanes.length ? state.reviewLanes.lanes : null;
    if (!compared) select.append(el("option", { value: "", text: "none" }));
    for (const name of compared || names) select.append(el("option", { value: name, text: name }));
  }
  select.value = state.laneName;
  renderSighBox();
  renderLocks();               // the list is disabled without a lane, or while answers fix the lane compared
}

// While the review has answers, what they were given for cannot change (2.8): "Start over" frees it.
// The lane compared is fixed in the consensus view only: in the view, the lane list chooses what is looked at.
const OWN_TITLES = {};
function renderLocks() {
  const locked = reviewLocked(), making = madeLocked();
  const a = state.annotation;
  const noLane = !(a && a.loaded && !a.mismatch && Object.keys(a.lanes).length);
  for (const id of ["threshold", "score-channel", "cohort", "lane"]) {
    const node = $(id), held = locked && (id !== "lane" || inConsensus());
    const heldByLane = making && (id === "score-channel" || id === "cohort");
    const unused = id === "lane" && inAnnotate();        // the lane shown there is the lane being made
    if (!(id in OWN_TITLES)) OWN_TITLES[id] = node.title || "";
    node.disabled = held || heldByLane || unused || (id === "lane" && noLane);
    if (held) node.title = "Fixed while the review has answers: “Start over” frees it";
    else if (heldByLane) node.title = "Fixed while the lane being made has operations of this session: Undo or “Start over” frees it";
    else node.title = unused ? "Not used in the Annotate activity: the lane shown is the lane being made" : OWN_TITLES[id];
  }
}

// The sigh lane drawn as lines over the signal (Q20): the one the engine gives for the lane shown, or for the
// channel when no lane is shown.
function sighName() {
  const a = state.annotation;
  if (!a || !a.loaded || a.mismatch) return null;
  const forShown = state.laneName && a.sigh_for ? a.sigh_for[state.laneName] : null;
  return forShown || a.default_sigh_lane || null;
}

function sighLane() {
  const name = sighName();
  return state.sighsOn && name && state.lanes[name] ? state.lanes[name] : null;
}

function renderSighBox() {
  const name = sighName();
  $("sighs").disabled = !name;
  $("sighs-label").title = name ? `Sighs of the lane ${name}, as dashed lines over the signal`
                                : "No sigh lane for this channel in the annotation file";
}

async function ensureSighs(generation) {
  const name = sighName();
  if (!name || state.lanes[name]) return;
  try { await fetchLane(name); } catch (error) { return; }
  if (generation === state.generation) { renderLegend(); renderPanel(); draw(); }
}

// A lane, read once. Null when the recording, the channel or the annotation file changed while it was read: the
// answer is then for something that is no longer shown, and is not kept.
async function fetchLane(name) {
  const lanes = state.lanes;
  if (!lanes[name]) {
    const lane = await call("lane", { name });
    if (state.lanes !== lanes) return null;
    if (lane.error) throw new Error(lane.error);
    lane.colors = labelColors(lane.labels);
    lanes[name] = lane;
  }
  return lanes[name];
}

async function showLane(name, generation = state.generation) {
  if (name) {
    try {
      if (!(await fetchLane(name))) return;
    } catch (error) {
      if (generation === state.generation) showMessage(`The lane ${name} could not be read: ${error.message}`);
      return;
    }
  }
  if (generation !== state.generation) return;
  state.laneName = name;
  $("lane").value = name;
  renderSighBox();
  refreshReadout();
  renderLegend();
  draw();
  await ensureSighs(generation);
}

// The other lanes of the file, read one after the other, so that the read-out under the pointer can name the
// label of every lane (4.5). They wait their turn behind the windows being scored.
async function loadOtherLanes(generation) {
  const a = state.annotation;
  if (!a || !a.loaded || a.mismatch) return;
  for (const name of Object.keys(a.lanes)) {
    if (generation !== state.generation) return;
    try { await fetchLane(name); } catch (error) { /* the read-out simply does not name this lane */ }
  }
}

async function refreshSummary(generation = state.generation) {
  if (!state.channel) return;
  try {
    const summary = await call("summary", { threshold: threshold(), lane: state.laneName || null });
    if (generation !== state.generation || summary.error) return;
    state.summary = summary;
    renderPanel();
  } catch (error) {
    if (generation === state.generation) showMessage(`The summary could not be computed: ${error.message}`);
  }
}

// ---- the consensus: the review (482) --------------------------------------------------------------------------
// The order of the halves is drawn from a seed taken here, once per review; nothing is kept in the browser (4.3).
function seed() {
  if (viewer.nextSeed != null) { const given = viewer.nextSeed; viewer.nextSeed = null; return given; }
  const source = globalThis.crypto;
  if (source && source.getRandomValues) return source.getRandomValues(new Uint32Array(1))[0];
  return Math.floor(Math.random() * 4294967296);
}

function afterReview() {
  fillLanes();
  resize();                    // the annotation lane is taller with halves, taller again with the three lanes
  renderPanel();
  renderLegend();
  refreshReadout();
}

// Lists the stretches of disagreement once every window is computed (1.4), and puts back the review saved in the
// annotation file when it is the review of these very stretches (4.1). A review that has answers is kept as it is.
async function refreshReview(generation = state.generation, { fresh = false } = {}) {
  if (!inConsensus()) { renderReview(); return; }
  if (state.review && R.hasAnswers(state.review) && !fresh) { afterReview(); return; }
  await tracked(async () => {
    state.review = null;
    state.reviewNote = "";
    if (!state.channel) { afterReview(); return; }
    const lanes = await call("review_lanes");
    if (generation !== state.generation || !inConsensus()) return;
    state.reviewLanes = lanes.error ? { lanes: [], default: null, why_none: lanes.error } : lanes;
    if (!state.reviewLanes.lanes.length || !allComputed()) { afterReview(); return; }
    const lane = state.reviewLanes.lanes.includes(state.laneName) ? state.laneName : state.reviewLanes.default;
    if (lane !== state.laneName) await showLane(lane, generation);
    else { try { await fetchLane(lane); } catch (error) { showMessage(`The lane ${lane} could not be read: ${error.message}`); return; } }
    if (generation !== state.generation || !inConsensus()) return;
    const at = threshold();
    const st = await call("stretches", { lane, threshold: at, seed: seed() });
    if (generation !== state.generation || !inConsensus()) return;
    if (st.error) { showMessage(st.error); afterReview(); return; }
    if (state.laneName !== lane || threshold() !== at) return;       // changed meanwhile: its own call lists them
    const review = R.newReview(st, { lane, channel: state.channel.name, threshold: at, thresholdName: state.thresholdName });
    review.name = state.reviewerName;
    const notes = [];
    if (st.saved && !fresh && !state.noRestore) {
      R.restore(review, st.saved);
      if (review.name) state.reviewerName = review.name;
      // a review that was not blind stays so; a revealed one shows the classifier's marks: nothing made on this
      // recording afterwards is blind
      if (review.revealed || !st.saved.blind) state.blind = false;
      notes.push(`The review ${st.saved.consensus_lane} saved in this file is put back: ` +
                 `${R.answered(review)} of ${review.n} stretches answered, the halves in the same order.`);
      if (review.revealed && !(await loadReveal(review))) return;
      if (generation !== state.generation) return;
    }
    for (const other of st.not_restored || []) {
      notes.push(`The review ${other.consensus_lane} of this file is not put back: ${other.why}.`);
    }
    state.reviewNote = notes.join("\n");
    state.review = review;
    afterReview();
    if (!review.revealed && review.current >= 0) goToStretch(review.current);
  });
}

// The classifier's decision and the consensus as lanes: what the reveal shows by their names (2.7).
async function loadReveal(review) {
  const decision = await call("decision_lane", { threshold: review.threshold });
  const consensus = decision.error ? decision
    : await call("consensus_lane", { lane: review.lane, threshold: review.threshold, answers: review.answers });
  if (decision.error || consensus.error) {
    showMessage(`The reveal could not be computed: ${decision.error || consensus.error}`);
    return false;
  }
  decision.colors = labelColors(decision.labels);
  consensus.colors = labelColors(consensus.labels);
  review.reveal = { decision, consensus };
  return true;
}

// The stretch drawn at time t in the annotation lane: the stretch that holds t, else the one whose drawn box —
// at least a few pixels wide — holds it; -1: none. The same boxes as the lane draws (`draw.js`).
function stretchUnder(t) {
  const r = state.review, now = view();
  if (!r || t == null) return -1;
  const xOf = (s) => L.plot.x + (s - now.start) / now.span * L.plot.w;
  const clampX = (px) => Math.min(L.plot.x + L.plot.w, Math.max(L.plot.x, px));
  const x = xOf(t), boxes = { start: r.start_s, end: r.end_s };
  let found = -1;
  for (let i = 0; i < r.n; i++) {
    if (t >= r.start_s[i] && t <= r.end_s[i]) return i;
    if (r.end_s[i] <= now.start || r.start_s[i] >= now.start + now.span) continue;      // not drawn: no box
    const box = stretchRect(boxes, i, L.annotation, xOf, clampX);
    if (found < 0 && x >= box.x && x <= box.x + box.w) found = i;
  }
  return found;
}

function goToStretch(i) {
  const r = state.review;
  if (!r || i < 0 || i >= r.n) return false;
  if (r.opened !== i) r.opened = -1;
  r.current = i;
  const to = R.viewFor(r, i, duration(), view().span);
  goTo(to.start, to.span);
  renderReview();
  return true;
}

function nextUnanswered() {
  const r = state.review;
  if (!r || !r.n) return false;
  return goToStretch(R.nextUnanswered(r, (r.current + 1) % r.n));
}

function afterAnswer() {
  renderReview();
  renderLocks();
  renderSave();
  refreshReadout();
  draw();
}

// A click in the upper or the lower half of the lane at time t: answers the stretch there, or opens an answered
// one again (2.4). Returns what happened: "answered", "opened" or "nothing".
function clickLane(t, upper) {
  const r = state.review;
  if (!inConsensus() || !r || r.revealed || t == null || frozen()) return "nothing";
  const i = stretchUnder(t);
  if (i < 0) return "nothing";
  const outcome = R.clickHalf(r, i, upper);
  afterAnswer();
  return outcome;
}

// The keys and the buttons act on the current stretch: "upper", "lower", "unknown" (cannot tell), null (withdraw).
function answerCurrent(what) {
  const r = state.review;
  if (!inConsensus() || !r || r.revealed || r.current < 0 || frozen()) return "nothing";
  const i = r.current;
  let outcome = "nothing";
  if (what === "upper" || what === "lower") outcome = R.clickHalf(r, i, what === "upper");
  else if (what === "unknown") outcome = R.answer(r, i, "unknown") ? "answered" : "nothing";
  else if (what === null && r.answers[i] !== null) {
    r.opened = i;
    outcome = R.answer(r, i, null) ? "withdrawn" : "nothing";
  }
  afterAnswer();
  return outcome;
}

// The reveal (2.7): asked by the user once every stretch is answered; the answers are then fixed.
async function reveal() {
  const r = state.review;
  if (!inConsensus() || !r || r.revealed || !R.complete(r) || state.revealing) return false;
  state.revealing = true;                  // no second reveal and no answer while this one is computed
  r.opened = -1;
  return tracked(async () => {
    try {
      if (!(await loadReveal(r)) || state.review !== r) return false;
      r.blindAtReveal = state.blind;       // what the file records: blind from the loading to this reveal (2.11)
      r.revealed = true;
      R.touch(r);
      state.blind = false;
      afterReview();
      return true;
    } finally {
      state.revealing = false;
      renderReview();
      draw();
    }
  });
}

// A question asked in the page, never by a browser dialog (2.9).
let asking = null;
function askInPage(text, yes) {
  if (asking) asking(false);
  return new Promise((resolve) => {
    $("ask-text").textContent = text;
    $("ask-yes").textContent = yes;
    $("ask").hidden = false;
    asking = (answer) => { asking = null; $("ask").hidden = true; resolve(answer); };
  });
}

async function startOver() {
  const r = state.review;
  if (!r || !R.hasAnswers(r)) return false;
  const lost = unsaved() ? "The answers that are not saved are lost. " : "The answers of this review are dropped from the page (a file saved earlier keeps them). ";
  const ok = await askInPage(`Start the review of this recording over? ${lost}The stretches are listed again and the order of the halves is drawn anew.`, "Start over");
  if (!ok || state.review !== r) return false;
  if (r.revealed) state.blind = false;       // the sides were seen
  state.noRestore = true;
  state.review = null;
  await refreshReview(state.generation, { fresh: true });
  return true;
}

// View, Consensus (482, 2.1) or Annotate (483, 1.1). Leaving the consensus view before the reveal shows what the
// classifier says: the review is no longer blind, and the page says so before doing it when answers were given
// blind.
const ACTIVITIES = ["view", "consensus", "annotate"];
async function setActivity(name) {
  if (!ACTIVITIES.includes(name)) return false;
  if (name === state.activity) { controlsFromState(); return true; }
  const r = state.review;
  if (inConsensus() && r && !r.revealed && R.hasAnswers(r) && state.blind) {
    const ok = name === "view"
      ? await askInPage("The view shows what the classifier says. The review of this recording will be recorded as not blind. Its answers are kept.", "Show the view")
      : await askInPage("The Annotate activity shows what the classifier says. The review of this recording will be recorded as not blind. Its answers are kept.", "Annotate");
    if (!ok) { controlsFromState(); return false; }
  }
  state.activity = name;
  if (!inConsensus() && state.facts && !(r && r.revealed)) state.blind = false;
  controlsFromState();
  afterReview();
  if (inConsensus()) {
    if (state.review && state.laneName !== state.review.lane) await showLane(state.review.lane);
    await refreshReview();
  }
  if (inAnnotate()) await refreshMade();
  return true;
}

// ---- the Annotate activity (483) ------------------------------------------------------------------------------
function afterMade() {
  fillLanes();
  resize();
  renderPanel();
  renderLegend();
  refreshReadout();
}

// The lane being made for the scored channel: it starts from the lane made earlier that the annotation file holds
// for this channel (4.1), empty otherwise. One is kept per channel until another recording, channel or annotation
// file replaces it.
async function refreshMade(generation = state.generation) {
  if (!inAnnotate()) { renderAnnotate(); return; }
  await tracked(async () => {
    if (!state.channel) {
      Object.assign(state, { made: null, madeState: null });
      afterMade();
      return;
    }
    let answer;
    try { answer = await call("annotate_state"); } catch (error) { answer = { error: error.message }; }
    if (generation !== state.generation || !inAnnotate()) return;
    state.madeState = answer.error ? { available: false, why: answer.error, saved: [], default: null } : answer;
    if (!state.madeState.available) {
      state.made = null;
      afterMade();
      return;
    }
    if (!state.made || state.made.channel !== state.channel.name) {
      const from = state.madeState.saved.find((l) => l.lane === state.madeState.default);
      state.made = AN.newAnnotation(state.channel.name, state.madeState.default, from ? from.name : state.reviewerName);
    }
    afterMade();
    await madeLane(generation);
  });
}

// Asks the engine for the lane the operations give (2.6), and draws it. A late answer — another lane was asked
// for since — is not drawn (`stale`, with what the last operation changed); null when the recording, the channel
// or the lane itself changed meanwhile. `quiet`: the caller says what a refusal means.
async function madeLane(generation = state.generation, { quiet = false } = {}) {
  const made = state.made;
  if (!made) return null;
  const request = ++state.madeRequest, started = performance.now();
  let lane;
  try {
    lane = await call("annotation_lane", { threshold: threshold(), operations: made.operations.map((op) => ({ ...op })),
                                           start: made.start });
  } catch (error) {
    lane = { error: error.message };
  }
  if (generation !== state.generation || state.made !== made) return null;
  if (lane.error) {
    if (!quiet) showMessage(`The lane could not be made: ${lane.error}`);
    return lane;
  }
  if (request !== state.madeRequest) return { stale: true, changed: lane.changed };     // a later answer draws
  lane.colors = labelColors(lane.labels);
  made.lane = lane;
  afterMade();
  viewer.lastLane = { seconds: (performance.now() - started) / 1000, seconds_engine: lane.seconds_engine,
                      operations: made.operations.length };
  return lane;
}

// The lane drawn is not the one of the windows scored and of the threshold chosen: it is being asked for again.
const madeIsBehind = () => inAnnotate() && Boolean(state.made && state.made.lane) &&
                           (state.made.lane.done !== state.done || state.made.lane.threshold !== threshold());

// What the lane says while there is no lane to draw yet.
function madeMessage() {
  if (!state.channel) return state.facts ? "choose a channel" : "";
  if (state.madeState && !state.madeState.available) return state.madeState.why;
  return "reading the lane…";
}

function madeStatus() {
  const m = state.made;
  if (!state.facts) {
    return "Choose a signal file: the classifier's proposal is drawn faint in the lane, and you paint over it or accept it.";
  }
  if (!m || !m.lane) return madeMessage();
  const lane = m.lane;
  let said;
  if (lane.confirmed_share == null) said = "No window is scored yet: nothing is proposed.";
  else if (lane.complete) said = "Every scored stretch carries a confirmed mark.";
  else said = `${percent(lane.confirmed_share)} of the scored time confirmed.`;
  if (state.total && state.done < state.total) {
    said += ` The proposal is drawn as the windows are scored: ${state.done} of ${state.total}` +
            (state.stopped ? " — stopped, press Continue." : ".");
  }
  return said;
}

// ---- the Annotate activity: painting and accepting (2.1–2.5) ---------------------------------------------------
function afterOperation() {
  renderAnnotate();
  renderLocks();
  renderSave();
  refreshReadout();
}

// One operation of the user: the lane is asked again with it. An operation the engine refuses, or that changes
// nothing (an erase where nothing is marked, an accept with nothing to confirm), is taken out again — and the lane
// is then no more unsaved than it was. Resolves to "applied", "nothing", "refused" or "dropped".
async function operate(op, wasDirty) {
  const made = state.made;
  if (!op || !made) return "nothing";
  const version = made.version, started = performance.now();
  afterOperation();
  return tracked(async () => {
    const answer = await madeLane(state.generation, { quiet: true });
    if (!answer || state.made !== made) return "dropped";
    if (answer.error || answer.changed === 0) {
      if (AN.drop(made, op) && made.version === version + 1) made.dirty = wasDirty;
      if (answer.error) showMessage(`The operation was not applied: ${answer.error}`);
      if (answer.error || answer.stale) await madeLane();
      afterOperation();
      return answer.error ? "refused" : "nothing";
    }
    viewer.lastOperation = { seconds: (performance.now() - started) / 1000, operations: made.operations.length };
    afterOperation();
    return "applied";
  });
}

// The lane takes an operation: the activity is on, the lane is drawn, and no file is being opened or removed.
const canOperate = () => inAnnotate() && Boolean(state.made && state.made.lane) && state.opening === 0;

function setMark(code) {
  const made = state.made;
  if (!made || !AN.markOf(code)) return false;
  made.mark = code;
  renderAnnotate();
  return true;
}

// The mark in hand put on the recording from t0 to t1 seconds, in either order (2.2).
async function paint(t0, t1) {
  if (!canOperate()) return "nothing";
  const made = state.made, wasDirty = made.dirty;
  showMessage("");
  return operate(AN.paint(made, t0, t1, made.lane.sampling_rate, made.lane.n_samples), wasDirty);
}

// The proposal confirmed from t0 to t1 seconds, where nothing is confirmed yet (2.3). It is taken once the proposal
// is whole: an accept replayed on more windows would confirm more than was shown.
async function accept(t0, t1) {
  if (!canOperate()) return "nothing";
  const made = state.made, wasDirty = made.dirty;
  if (!allComputed()) {
    showMessage(`The proposal is accepted once every window is scored: ${state.done} of ${state.total}` +
                (state.stopped ? " — stopped, press Continue." : "."), "info");
    return "refused";
  }
  if (madeIsBehind()) {                 // another threshold, or the last windows: what would be confirmed is not shown yet
    showMessage("The proposal is being drawn again: accept it once it is shown.", "info");
    return "refused";
  }
  if (AN.proposedSeconds(made.lane.proposal, t0, t1) <= 0) {
    showMessage("Nothing is proposed in the span shown: no scored stretch there waits to be confirmed.", "info");
    return "nothing";
  }
  showMessage("");
  return operate(AN.accept(made, t0, t1, threshold(), made.lane.sampling_rate, made.lane.n_samples), wasDirty);
}

// "Accept the page": every proposed stretch not yet confirmed in the span shown, and nothing outside it (Q6).
function acceptPage() {
  const now = view();
  return accept(now.start, Math.min(now.start + now.span, duration()));
}

// A click on a faint run: that run confirmed with the proposal's mark, as far as it is shown.
async function acceptRun(t) {
  if (!canOperate()) return "nothing";
  const proposal = state.made.lane.proposal, k = AN.runAt(proposal, t);
  if (k < 0 || !proposal.code[k]) return "nothing";
  const now = view();
  return accept(Math.max(proposal.start_s[k], now.start), Math.min(proposal.end_s[k], now.start + now.span));
}

// Takes back the last operation of this session (2.4).
async function undo() {
  const made = state.made;
  if (!inAnnotate() || !made || state.opening > 0 || !AN.undo(made)) return false;
  afterOperation();
  return tracked(async () => {
    await madeLane();
    afterOperation();
    return true;
  });
}

// Brings the next proposed stretch not yet confirmed into view (2.5): the first that reaches beyond the span
// shown — the next page when it goes on, else a tenth of a view from the left edge — or, past the last one, the
// first of the recording.
function nextUnconfirmed() {
  const made = state.made;
  if (!inAnnotate() || !made || !made.lane) return false;
  const now = view(), end = now.start + now.span, proposal = made.lane.proposal;
  const k = AN.nextProposed(proposal, end);
  if (k < 0) {
    showMessage("Nothing is proposed any more: every scored stretch carries a confirmed mark.", "info");
    return false;
  }
  const beyond = proposal.end_s[k] > end;
  const target = beyond ? Math.max(proposal.start_s[k], end) : proposal.start_s[k];
  goTo(beyond && target === end ? end : Math.max(0, target - 0.1 * now.span));
  return true;
}

// ---- the Annotate activity: the name, the lane continued, starting over (3.2, 4.1, 4.2) ------------------------
const madeLaneName = (name) => `Drowsiness_${state.madeState ? state.madeState.group : ""}_${name}`;

// Why the lane cannot be saved under its name, or null: the engine's rule (3.2), and a lane made earlier by
// someone else that the file holds — a save under that name would replace it.
function madeNameProblem() {
  const made = state.made;
  if (!made) return null;
  const problem = AN.nameProblem(made.name);
  if (problem) return problem;
  const target = madeLaneName(made.name), saved = state.madeState ? state.madeState.saved : [];
  if (saved.some((l) => l.lane === target && l.lane !== made.start)) {
    return `This file already holds a lane ${target} made earlier: a save would replace it. Choose it under ` +
           "“Start from” to continue it, or give another name.";
  }
  // a lane's name carries the group, not the channel: one made for another channel has the name too
  const other = ((state.madeState && state.madeState.elsewhere) || []).find((l) => l.lane === target);
  if (other) {
    return `This file already holds a lane ${target}, made earlier for the channel ${other.channel}: a save would ` +
           "replace it. Give another name.";
  }
  return null;
}

// What the lane was started from, when it continues a lane saved earlier (4.1, 4.2).
function madeNote() {
  const made = state.made, saved = state.madeState ? state.madeState.saved : [];
  const from = made && made.start ? saved.find((l) => l.lane === made.start) : null;
  if (!from) return "";
  return `Started from the lane ${made.start} of ${state.annotation ? state.annotation.file : "the annotation file"}, ` +
         `as saved on ${String(from.saved_at).slice(0, 10)}: its marks are kept as they are, and what is not confirmed ` +
         `is proposed again. The operations you add are appended to its ${from.operations}; Undo takes back those of ` +
         "this session only.";
}

// Another lane to start from — one made earlier that the file holds, or an empty one (4.1): chosen until the first
// operation of the session.
async function chooseStart(value) {
  const made = state.made, saved = state.madeState ? state.madeState.saved : [];
  const start = value || null, from = saved.find((l) => l.lane === start) || null;
  if (!inAnnotate() || !made || AN.hasOperations(made) || (start && !from)) { renderAnnotate(); return false; }
  // a new lane is not started under the name of a lane of the file: the name is asked
  const name = from ? from.name : (saved.some((l) => l.name === state.reviewerName) ? "" : state.reviewerName);
  state.made = AN.newAnnotation(made.channel, start, name);
  state.made.mark = made.mark;
  afterMade();
  await madeLane();
  return true;
}

// The operations of this session dropped, on the user's yes (asked in the page); a lane saved earlier stays.
async function startOverMade() {
  const made = state.made;
  if (!AN.hasOperations(made)) return false;
  const n = made.operations.length;
  const ok = await askInPage(
    `Drop the ${n} operation${n === 1 ? "" : "s"} of this session? ` +
    (made.dirty ? "They are not saved: they are lost. " : "The file saved earlier keeps them. ") +
    `The lane goes back to ${made.start ? `the lane ${made.start} as saved` : "an empty lane"}.`, "Start over");
  if (!ok || state.made !== made) return false;
  made.operations = [];
  made.dirty = false;
  made.version++;
  afterOperation();
  await madeLane();
  afterOperation();
  return true;
}

let startListed = "";             // the lanes the "Start from" list was built for

// The stretch being dragged along the lane, as the lane previews it.
let paintDrag = null;
function madePreview() {
  if (!paintDrag || !paintDrag.moved || !state.made) return null;
  const mark = AN.markOf(state.made.mark);
  return { start_s: Math.min(paintDrag.t0, paintDrag.t1), end_s: Math.max(paintDrag.t0, paintDrag.t1),
           color: mark && mark.code !== AN.ERASE ? markColor(mark.label) : null };
}

const NOT_BLIND = "Not blind: the classifier's score and its proposal are on the page while you annotate. The file " +
                  "saved records that the lane was made with the proposal in view.";

function renderAnnotate() {
  const on = inAnnotate();
  document.body.classList.toggle("annotate", on);
  $("annotate-section").hidden = !on;
  if (!on) return;
  const made = state.made, lane = made ? made.lane : null;
  $("annotate-status").textContent = madeStatus();
  $("annotate-blind").textContent = NOT_BLIND;
  const marks = $("annotate-marks");
  if (!marks.children.length) {              // built once: a button is not replaced under the pointer
    marks.replaceChildren(...AN.MARKS.map((mark) => el("button", {
      type: "button", "data-mark": String(mark.code), "aria-pressed": "false",
      title: mark.code === AN.ERASE ? "Takes the mark away: the proposal shows there again"
                                    : `Puts “${mark.label}” on the stretch you drag along`,
    }, mark.code === AN.ERASE ? swatch("", "erase") : swatch(markColor(mark.label)), `${mark.label} (${mark.key})`)));
  }
  for (const button of Array.from(marks.children)) {
    const pressed = Boolean(made) && String(made.mark) === button.getAttribute("data-mark");
    button.setAttribute("aria-pressed", pressed ? "true" : "false");
    button.disabled = !made;
  }
  const hand = made ? AN.markOf(made.mark) : null;
  $("annotate-hand").textContent = !hand ? ""
    : (hand.code === AN.ERASE ? "Mark in hand: Erase — drag along the lane to take marks away; the proposal shows there again."
                              : `Mark in hand: ${hand.label} — drag along the lane to put it on a stretch.`);
  $("annotate-accept").disabled = !(lane && allComputed());
  $("annotate-undo").disabled = !AN.hasOperations(made);
  $("annotate-next").disabled = !(lane && AN.nextProposed(lane.proposal, 0) >= 0);
  $("annotate-restart").disabled = !AN.hasOperations(made);
  const note = madeNote();
  $("annotate-note").textContent = note;
  $("annotate-note").hidden = !note;
  // the lanes made earlier that the file holds for this channel, and an empty one (4.1)
  const saved = state.madeState && state.madeState.saved ? state.madeState.saved : [];
  const select = $("annotate-start"), listed = JSON.stringify(saved.map((l) => [l.lane, l.saved_at, l.confirmed_share]));
  $("annotate-start-box").hidden = !saved.length;
  if (listed !== startListed) {
    startListed = listed;
    select.replaceChildren(
      ...saved.map((l) => el("option", { value: l.lane, text: `${l.lane} — saved ${String(l.saved_at).slice(0, 10)}, ` +
                                                             `${percent(l.confirmed_share)} of the scored time confirmed` })),
      el("option", { value: "", text: "a new, empty lane" }));
  }
  select.value = made && made.start ? made.start : "";
  select.disabled = !made || AN.hasOperations(made);
  select.title = AN.hasOperations(made) ? "Fixed while the lane has operations of this session: Undo or “Start over” frees it"
                                        : "The lane made earlier that you continue, or a new one";
  const name = $("annotate-name"), shown = made ? made.name : state.reviewerName;
  if (name.value !== shown && document.activeElement !== name) name.value = shown;
  const problem = made && (made.name || AN.hasOperations(made)) ? madeNameProblem() : null;
  $("annotate-name-note").textContent = problem || (made && made.name ? `The lane will be named ${madeLaneName(made.name)}.` : "");
}
Object.assign(viewer, { refreshMade, madeLane, madeStatus, setMark, paint, acceptPage, acceptRun, undo, nextUnconfirmed,
                        chooseStart, startOverMade });

// ---- the consensus: the file saved (3.1) ----------------------------------------------------------------------
function download(name, bytes) {
  if (viewer.onDownload) { viewer.onDownload(name, bytes); return; }
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/x-hdf5" }));
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function renderSave() {
  const button = $("save");
  button.disabled = !allComputed() || state.saving;
  button.title = allComputed()
    ? "One h5 file with the classifier's results, what the annotation file held and, when stretches are answered, the consensus lane; with the lane you made in the Annotate activity, when it has operations"
    : "Available once every window is scored";
}

async function saveResults() {
  if (!allComputed() || state.saving) return null;
  const r = state.review, made = state.made;
  const review = R.toSave(r, state.blind);
  if (review) {
    const problem = R.nameProblem(r.name);
    if (problem) {
      showMessage(`${problem} (“Your name”, in the Consensus block)`, "info");
      if (inConsensus()) $("review-name").focus();
      return null;
    }
  }
  const annotation = AN.toSave(made);      // the lane made in the Annotate activity: null without operation (483, 3.1)
  if (annotation) {
    const problem = madeNameProblem();
    if (problem) {
      showMessage(`${problem} (“Your name”, in the Annotate block)`, "info");
      if (inAnnotate()) $("annotate-name").focus();
      return null;
    }
  }
  state.saving = true;
  renderSave();
  return tracked(async () => {
    // the answers and the operations stay unsaved until the file is handed to the browser
    const version = r ? r.version : 0, madeVersion = made ? made.version : 0;
    try {
      const started = performance.now();
      const asked = { threshold: review ? r.threshold : threshold(), review };
      if (annotation) asked.annotation = annotation;
      const result = await call("export", asked);
      if (result.error) {
        showMessage(result.error);
        return null;
      }
      download(result.name, result.bytes);
      if (r && r.version === version) r.dirty = false;     // an answer given meanwhile is not in the file
      if (made && made.version === madeVersion) {            // nor an operation
        made.dirty = false;
        made.inFile = Boolean(annotation);                   // the file handed over holds this session's operations
      }
      const { bytes, ...what } = result;
      state.lastSave = { ...what, bytes: bytes.length, page_seconds: (performance.now() - started) / 1000 };
      viewer.lastSave = state.lastSave;
      const holds = ["the classifier's results"];
      if (result.based_on) holds.push("everything the annotation file held");
      if (result.consensus_lane) holds.push(`the consensus lane ${result.consensus_lane}`);
      if (result.annotation_lane) {
        holds.push(`the lane ${result.annotation_lane} you made (${percent(result.confirmed_share)} of the scored time confirmed)`);
      }
      const last = holds.pop();
      const said = `Saved as ${result.name} (${(bytes.length / 1024).toFixed(0)} KB): ` +
                   (holds.length ? `${holds.join(", ")} and ${last}` : last);
      showMessage(`${said}. The browser put it in its downloads folder; the files you loaded are unchanged.`, "info");
      return state.lastSave;
    } catch (error) {
      showMessage(`The file could not be written: ${error.message}`);
      return null;
    } finally {
      state.saving = false;
      renderSave();
      renderReview();
      renderAnnotate();
    }
  });
}

// ---- the consensus: its block of the panel --------------------------------------------------------------------
function reviewRows() {
  const r = state.review;
  if (!r) return [];
  return r.start_s.map((start, i) => ({ i, start_s: start, length_s: r.end_s[i] - start,
                                        answered: r.answers[i] !== null, current: i === r.current }));
}

// The stretches the rule settled (1.6), in words: how many, under which limit, and what the consensus holds there.
function settledWords(r) {
  const k = r.settled ? r.settled.n : 0;
  if (!k) return "";
  return `${k} stretch${k === 1 ? "" : "es"} shorter than ${r.settled.limit_s} s, where the two only change mark at ` +
         `different times, ${k === 1 ? "was" : "were"} settled by rule: the annotation's mark is kept there.`;
}

function reviewStatus() {
  const r = state.review;
  if (!r) return reviewMessage() || "Choose a signal file, then its annotation file.";
  const settled = settledWords(r);
  if (!r.n) {
    return settled ? `${settled} The lane ${r.lane} and the classifier differ nowhere else: there is nothing to answer.`
      : `The lane ${r.lane} and the classifier say the same wherever both say Oscillating or Regular: there is nothing to answer.`;
  }
  if (r.revealed) {
    const c = R.counts(r);
    return `Revealed. You sided with the annotation ${c.lane} time${c.lane === 1 ? "" : "s"}, with the classifier ` +
           `${c.classifier} time${c.classifier === 1 ? "" : "s"}, and could not tell ${c.unknown} time${c.unknown === 1 ? "" : "s"}. ` +
           (settled ? `${settled} ` : "") +
           "The answers are fixed: “Start over” lists the stretches again in a new order.";
  }
  const done = R.answered(r);
  return `${done} of ${r.n} stretch${r.n === 1 ? "" : "es"} answered` +
         (R.complete(r) ? ": “Reveal” shows which half was whose." : ". Click the half of the lane you think right.") +
         (settled ? ` ${settled}` : "");
}

function blindStatus() {
  const r = state.review;
  if (!state.facts) return "For a blind review, keep Consensus selected when you load the recording.";
  const blind = r && r.revealed ? r.blindAtReveal : state.blind;
  return blind ? "Blind: nothing of the classifier was on the page for this recording. The file saved records it."
               : "Not blind: what the classifier says was on the page for this recording before all the answers. The file saved records it. For a blind review, load the recording with Consensus selected.";
}

function renderReview() {
  const on = inConsensus();
  document.body.classList.toggle("consensus", on);
  $("review-section").hidden = !on;
  if (!on) return;
  const r = state.review;
  $("review-status").textContent = reviewStatus();
  $("review-blind").textContent = blindStatus();
  const note = [state.reviewNote, leftOutNote()].filter(Boolean).join("\n");
  $("review-note").textContent = note;
  $("review-note").hidden = !note;
  const open = Boolean(r) && !r.revealed;
  $("review-prev").disabled = !(r && r.current > 0);
  $("review-next").disabled = !(r && r.current < r.n - 1);
  $("review-next-open").disabled = !(open && R.nextUnanswered(r, 0) >= 0);
  $("review-unknown").disabled = !(open && R.canAnswer(r, r.current));
  $("review-withdraw").disabled = !(open && r.current >= 0 && r.answers[r.current] !== null);
  $("review-reveal").disabled = !(open && R.complete(r)) || state.revealing;
  $("review-restart").disabled = !(r && R.hasAnswers(r));
  const list = $("review-list");
  list.replaceChildren();
  for (const row of reviewRows()) {
    const item = el("button", { type: "button", class: "stretch" + (row.current ? " current" : "") + (row.answered ? " answered" : ""),
                                "data-stretch": String(row.i), "aria-current": row.current ? "true" : "false" },
                    el("span", { class: "n", text: String(row.i + 1) }),
                    el("span", { class: "at", text: clock(row.start_s) }),
                    el("span", { class: "len", text: seconds(row.length_s) }),
                    el("span", { class: "state", text: row.answered ? "answered" : "—" }));
    list.append(el("li", {}, item));
  }
  const name = $("review-name"), shown = r ? r.name : state.reviewerName;
  if (name.value !== shown && document.activeElement !== name) name.value = shown;
  name.disabled = Boolean(r && r.revealed && r.restored && !r.dirty);
  const problem = r && R.hasAnswers(r) ? R.nameProblem(shown) : null;
  $("review-name-note").textContent = problem || (shown ? `The consensus lane will end with _${shown}.` : "");
}

// The name typed in a block (`from`: "consensus" or "annotate") names the work of that block, and is kept for the
// next recording of this visit. It names the other block's work too while that work is still empty: a review with
// answers and a lane with operations — or one continued from a saved lane — keep the name they have.
function setName(value, from = inAnnotate() ? "annotate" : "consensus") {
  const name = String(value || "").trim();
  state.reviewerName = name;
  const r = state.review, m = state.made;
  if (r && r.name !== name && (from === "consensus" || !R.hasAnswers(r))) {
    r.name = name;
    if (R.hasAnswers(r)) R.touch(r);
  }
  if (m && m.name !== name && (from === "annotate" || !(AN.hasOperations(m) || m.start))) {
    m.name = name;
    if (AN.hasOperations(m)) AN.touch(m);
  }
  renderReview();
  renderAnnotate();
}

Object.assign(viewer, { setActivity, refreshReview, clickLane, answerCurrent, goToStretch, nextUnanswered, reveal,
                        startOver, setName, reviewRows, reviewStatus, blindStatus, save: saveResults,
                        asking: () => (asking ? $("ask-text").textContent : null),
                        answerAsk: (answer) => { if (asking) asking(Boolean(answer)); } });

// ---- the view -------------------------------------------------------------------------------------------------
const canvas = $("lanes"), overview = $("overview"), lanesBox = $("lanes-box");
let L = layout(800, 400);
let overviewSize = [800, 54];
let drawQueued = false;

function duration() {
  const now = shownChannel();
  return now ? now.duration_s : (state.facts && state.facts.channels[0] ? state.facts.channels[0].duration_s : 0);
}

// One way to navigate (Q22): a view of `span` seconds from `start`, moved by the buttons, the keys, the wheel, a
// drag of the signal or the strip of the whole recording.
function view() {
  return { start: state.nav.start, span: state.nav.span };
}

function lastStart(span) {
  const d = duration();
  return Math.max(0, Math.ceil(d / span - 1e-9) * span - span);
}

function goTo(start, span = state.nav.span) {
  const d = Math.max(duration(), 1);
  state.nav.span = Math.min(Math.max(span, 2), Math.max(d, PAGE_S));
  state.nav.start = Math.min(Math.max(0, start), lastStart(state.nav.span));
  draw();
}
viewer.view = view;
viewer.goTo = goTo;
viewer.layout = () => L;
viewer.drawing = () => drawing();

function resize() {
  const width = Math.max(320, lanesBox.clientWidth), height = Math.max(300, lanesBox.clientHeight);
  const ratio = window.devicePixelRatio || 1;
  let lane = inAnnotate() ? 48 : 34;       // taller where the lane is dragged along
  if (inConsensus()) lane = state.review && state.review.revealed ? 84 : 60;
  L = layout(width, height, lane);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const box = overview.getBoundingClientRect();
  overviewSize = [Math.max(100, box.width), Math.max(30, box.height)];
  overview.width = Math.round(overviewSize[0] * ratio);
  overview.height = Math.round(overviewSize[1] * ratio);
  draw();
}

function shownSeries() {
  const c = state.channel;
  if (state.shown) {
    if (state.viewMode === "raw") return { series: state.shown.raw, message: "" };
    return { series: null, message: "the preprocessed signal exists for the scored channel only" +
             (c ? ` (${c.name})` : "") + ": choose Raw, or score this channel" };
  }
  if (!c) return { series: null, message: state.facts ? "choose a channel" : "" };
  if (state.viewMode === "raw") return { series: c.raw, message: "" };
  if (c.preprocessed) return { series: c.preprocessed, message: "" };
  return { series: null, message: "no preprocessed signal for this channel" };
}

function drawing() {
  const c = state.channel;
  const { series, message } = shownSeries();
  let yRange = [-2.5, 2.5];
  if (state.amplitude === "fit" && series) {
    const [a, b] = seriesRange(series);
    const margin = (b - a || 1) * 0.05;
    yRange = [a - margin, b + margin];
  }
  const a = state.annotation;
  const lane = state.laneName ? state.lanes[state.laneName] : null;
  let laneMessage = "no annotation file loaded";
  if (a && a.loaded) laneMessage = a.mismatch ? "the annotation file does not go with this channel" : "no lane chosen";
  const p = state.points;
  const now = shownChannel();
  let signalNote = "";
  if (state.shown) {
    signalNote = c ? `${state.shown.name} — the colours, the quality index and the annotations are those of ${c.name}`
                   : `${state.shown.name} — not scored`;
  }
  let sqiMessage = c && !c.sqi ? "the quality index could not be computed for this channel" : "";
  if (!c && state.shown) sqiMessage = "not scored: “Score this channel” computes the quality index and the scores";
  // the consensus view (482): the annotation lane is the consensus so far with its stretches; nothing of the
  // classifier is drawn until the reveal (2.2), which shows three named lanes (2.7)
  const blind = blindView(), r = state.review;
  let shownLane = lane, named = null, stretches = null, marks = null;
  if (inConsensus()) {
    shownLane = null;
    if (!r) laneMessage = reviewMessage();
    else {
      const compared = state.lanes[r.lane] || null;
      stretches = stretchDrawing(r);
      if (r.revealed && r.reveal && compared) {
        named = [{ name: `annotation — ${r.lane}`, lane: compared },
                 { name: `classifier — at ${r.threshold.toFixed(3)}`, lane: r.reveal.decision },
                 { name: "consensus", lane: r.reveal.consensus, outlined: true }];
      } else {
        shownLane = compared;
        marks = { start: r.start_s, end: r.end_s, answered: r.answers.map((a) => a !== null) };
      }
    }
  }
  // the Annotate activity (483): the lane is the lane being made, the proposal and the confirmed marks (1.2)
  let made = null;
  if (inAnnotate()) {
    shownLane = null;
    const m = state.made;
    if (m && m.lane) made = { confirmed: m.lane.confirmed, proposal: m.lane.proposal, colors: m.lane.colors, preview: madePreview() };
    else laneMessage = madeMessage();
  }
  return {
    duration: now ? now.duration_s : null,
    signalNote, sighs: sighLane(),
    series, seriesMessage: message, yRange,
    yTitle: state.viewMode === "raw" ? "Amplitude (z-score)" : "Amplitude (preprocessed)",
    bands: !blind && p && p.band_start.length ? { start: p.band_start, end: p.band_end, score: p.band_score } : null,
    line: !blind && p ? { time: p.time, value: p.value } : null,
    threshold: !blind && c && c.windows ? threshold() : null,
    sqi: c ? c.sqi : null,
    sqiMessage, sqiTitle: blind ? "SQI" : "SQI / score",
    lane: shownLane, laneMessage, laneTitle: inConsensus() ? "Consensus" : (inAnnotate() ? "Lane made" : "Annot."), made,
    review: stretches, named, marks: blind ? marks : null,
    padding: c ? c.padding : null,
    absent: c && !state.shown && state.viewMode === "pre" && c.preprocessed ? c.absent : null,
    runs: state.runs, factor: c ? c.factor : null,
    pointer: state.pointer,
    overviewSeries: now ? now.raw : null, overviewRange: state.overviewRange || [-2.5, 2.5],
  };
}

// What the consensus lane says while there is nothing to answer yet.
function reviewMessage() {
  const a = state.annotation;
  if (!state.channel) return state.facts ? "choose a channel" : "";
  if (state.total && state.done < state.total) {
    return `the stretches are listed when every window is computed: ${state.done} of ${state.total}` +
           (state.stopped ? " — stopped, press Continue" : "");
  }
  if (!a || !a.loaded) return "no annotation file loaded: nothing to compare with the classifier";
  if (a.mismatch) return "the annotation file does not go with this channel";
  if (state.reviewLanes && state.reviewLanes.why_none) {
    return leftOut().length
      ? "the only lanes with both marks were made in the Annotate activity: they are not compared with the classifier"
      : "no lane with both marks Oscillating and Regular";
  }
  if (!state.total) return "this channel has no window: nothing to compare";
  return "listing the stretches…";
}

// The lanes of the annotation file that are not offered for the consensus because they were made in the Annotate
// activity (483, 5.2), and the sentence that says why.
const leftOut = () => (state.reviewLanes && state.reviewLanes.left_out) || [];
function leftOutNote() {
  const names = leftOut();
  if (!names.length) return "";
  return `Not offered for the consensus: ${names.join(", ")} — made in the Annotate activity with the classifier's ` +
         "proposal in view. A choice between such a lane and the classifier would not be between two independent readings.";
}

// The stretches as the lane draws them: the colours of the two halves in the order drawn for each stretch, the
// colour of the mark chosen for an answered one. The same two colours whoever says what: nothing tells the sides.
function stretchDrawing(r) {
  const upper = [], lower = [], fill = [];
  for (let i = 0; i < r.n; i++) {
    const h = R.halves(r, i), chosen = R.answerLabel(r, i);
    upper.push(markColor(h.upper));
    lower.push(markColor(h.lower));
    fill.push(chosen ? markColor(chosen) : null);
  }
  return { start: r.start_s, end: r.end_s, upper, lower, fill, current: r.current, opened: r.opened,
           tint: !r.revealed };
}

function draw() {
  drawQueued = false;
  const ratio = window.devicePixelRatio || 1;
  const data = drawing();
  const now = view();
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawLanes(ctx, L, now, data);
  const octx = overview.getContext("2d");
  octx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawOverview(octx, overviewSize[0], overviewSize[1], now, data);
  renderPosition(now);
}

function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(draw);
}

// The length of a page as the button names it: 300 s, or what the zoom made of it.
const spanText = (span) => `${Number(span.toPrecision(3))} s`;

function renderPosition(now) {
  const d = duration();
  $("nav-paged-label").textContent = `Pages of ${spanText(state.nav.span)}`;
  if (!shownChannel()) { $("position").textContent = ""; return; }
  const end = Math.min(now.start + now.span, Math.max(d, now.start));
  let text = `${now.start.toFixed(0)}–${end.toFixed(0)} s of ${d.toFixed(0)} s`;
  if (now.span === PAGE_S && Math.abs(now.start / PAGE_S - Math.round(now.start / PAGE_S)) < 1e-9) {
    text += ` · page ${Math.round(now.start / PAGE_S) + 1} of ${Math.max(1, Math.ceil(d / PAGE_S - 1e-9))}`;
  }
  $("position").textContent = text;
  $("prev").disabled = now.start <= 0;
  $("next").disabled = now.start >= lastStart(now.span) - 1e-9;
}

// ---- the read-out under the pointer (4.5) ---------------------------------------------------------------------
function timeAt(clientX) {
  const box = canvas.getBoundingClientRect();
  const x = clientX - box.left;
  if (x < L.plot.x || x > L.plot.x + L.plot.w) return null;
  const now = view();
  return now.start + (x - L.plot.x) / L.plot.w * now.span;
}

function readout(t) {
  const c = state.channel;
  if (!c || t == null) return readoutHint();
  if (t < 0 || t > c.duration_s) return `${t.toFixed(1)} s — outside the recording`;
  const parts = [`${t.toFixed(1)} s (${clock(t)})`];
  const run = state.runs.find((r) => t >= r.start_s && t <= r.end_s);
  const absent = state.viewMode === "pre" && !state.shown && c.preprocessed && c.absent.some(([a, b]) => t >= a && t <= b);
  if (absent) parts.push("no preprocessed signal here (not in a whole window the pipeline kept)");
  else if (run) parts.push(`preprocessed ${(run.pre_start_s + (t - run.start_s) * c.factor).toFixed(1)} s`);
  const names = Object.keys(state.lanes).sort((a, b) => (a === state.laneName ? -1 : b === state.laneName ? 1 : 0));
  const sighs = sighLane();
  const blind = blindView();           // no lane's label and no score: either would tell a side of a stretch (2.2)
  const annotating = inAnnotate();     // the read-out names the lane being made, not the lanes of the file
  for (const name of names) {
    const lane = state.lanes[name];
    if (lane === sighs) {
      const k = markNear(lane, t, 3 * view().span / L.plot.w);
      if (k >= 0) { parts.push(`${name}: ${lane.labels[lane.code[k]]} at ${lane.start_s[k].toFixed(1)} s`); continue; }
    }
    if (blind || annotating) continue;
    const i = indexAt(lane.start_s, lane.end_s, t);
    parts.push(`${name}: ${i < 0 ? "—" : (lane.labels[lane.code[i]] || `code ${lane.code[i]}`)}`);
  }
  if (c.sqi && c.sqi.time_s.length) {
    const times = c.sqi.time_s;
    let i = -1;
    for (let a = 0, b = times.length - 1; a <= b;) { const m = (a + b) >> 1; if (times[m] <= t) { i = m; a = m + 1; } else b = m - 1; }
    if (i >= 0 && c.sqi.value[i] === c.sqi.value[i]) parts.push(`SQI ${c.sqi.value[i].toFixed(2)}`);
  }
  if (blind) {
    parts.push(reviewReadout(t));
    return parts.join("  ·  ");
  }
  if (annotating) parts.push(madeReadout(t));
  const inPadding = (c.padding.start_s > 0 && t < c.padding.start_s) ||
                    (c.padding.valid_end_s != null && t > c.padding.valid_end_s);
  const p = state.points;
  const k = p ? indexAt(p.band_start, p.band_end, t) : -1;
  if (k >= 0) parts.push(`score ${p.band_score[k].toFixed(3)} (window ${p.band_window[k] + 1} of ${state.total})`);
  else if (inPadding) parts.push("padding: no score");
  else parts.push(state.done < state.total ? "score not computed yet, or no window here" : "no score here");
  return parts.join("  ·  ");
}

// The consensus under the pointer: the stretch and whether it is answered, or the mark of the consensus so far.
function reviewReadout(t) {
  const r = state.review;
  if (!r) return "consensus: the stretches are not listed yet";
  const i = stretchUnder(t);
  if (i >= 0) {
    const chosen = R.answerLabel(r, i);
    return `stretch ${i + 1} of ${r.n}: ` + (chosen ? `answered ${chosen}` : "not answered — click the half you think right");
  }
  const lane = state.lanes[r.lane];
  const k = lane ? indexAt(lane.start_s, lane.end_s, t) : -1;
  return `consensus: ${k < 0 ? "—" : (lane.labels[lane.code[k]] || `code ${lane.code[k]}`)}`;
}

// The lane being made under the pointer: a confirmed mark, or what is proposed there.
function madeReadout(t) {
  const lane = state.made ? state.made.lane : null;
  if (!lane) return "lane being made: —";
  const i = AN.runAt(lane.confirmed, t);
  if (i >= 0 && lane.confirmed.code[i]) {
    return `lane being made: ${lane.labels[lane.confirmed.code[i]]} (confirmed` +
           (lane.confirmed.kept[i] ? ", the proposal accepted)" : ")");
  }
  const k = AN.runAt(lane.proposal, t);
  if (k >= 0 && lane.proposal.code[k]) return `proposal: ${lane.labels[lane.proposal.code[k]]} (not confirmed)`;
  return "lane being made: no mark, nothing proposed";
}

// The nearest marked run of a lane within `tolerance` seconds of t, or -1.
function markNear(lane, t, tolerance) {
  let best = -1, gap = tolerance;
  for (let i = 0; i < lane.start_s.length; i++) {
    if (!lane.code[i] || lane.labels[lane.code[i]] === NO_MARK) continue;
    const d = t < lane.start_s[i] ? lane.start_s[i] - t : (t > lane.end_s[i] ? t - lane.end_s[i] : 0);
    if (d <= gap) { gap = d; best = i; }
  }
  return best;
}

// The line shown while nothing is pointed at. Before the reveal it names no score (482, criterion 2.2).
function readoutHint() {
  if (inAnnotate()) return "Point at the signal to read the time, the lane being made, the quality index and the score there.";
  return blindView()
    ? "Point at the signal to read the time, the consensus so far and the quality index there."
    : "Point at the signal to read the time, the annotation, the quality index and the score there.";
}

function pointTo(t) {
  state.pointer = t;
  $("readout").textContent = readout(t);
  requestDraw();
}

// The read-out says what is under the pointer now: emptied when the recording or the channel changes, written again
// when a lane or a score changes under a pointer that has not moved.
function refreshReadout() {
  const here = state.pointer != null && state.channel;
  if (!here) state.pointer = null;
  $("readout").textContent = here ? readout(state.pointer) : readoutHint();
}
viewer.pointTo = pointTo;
viewer.readout = readout;

// ---- the panel ------------------------------------------------------------------------------------------------
function renderProgress() {
  const bar = $("progress");
  bar.max = Math.max(1, state.total);
  bar.value = state.done;
  let text = "no window";
  if (state.total) {
    text = state.done === state.total ? `${state.total} windows scored` : `${state.done} of ${state.total} windows`;
    if (state.stopped && state.done < state.total) text += " — stopped";
  } else if (!state.channel) {
    text = "no window yet";
  }
  $("progress-text").textContent = text;
  $("cancel").hidden = !(state.scoring && !state.stopped);
  $("resume").hidden = !(state.stopped && state.done < state.total);
  renderTimings();
}

function renderPanel() {
  renderProgress();
  const f = state.facts, c = state.channel, s = state.summary;
  if (!f) return;
  const list = [["File", f.file], ["Subject", [f.subject_id, f.session].filter(Boolean).join(", session ") || "—"]];
  const cohort = s ? s.cohort : f.cohort;
  list.push(["Cohort", cohort ? `${cohort} (${s ? s.cohort_from : "read from the signal file"})` : "not known"]);
  const v = shownChannel();
  if (v) {
    list.push(["Channel", v.name], ["Sampling rate", `${fixed(v.sampling_rate, v.sampling_rate % 1 ? 2 : 0)} Hz`],
              ["Duration", `${v.duration_s.toFixed(0)} s (${clock(v.duration_s)})`]);
  }
  if (state.shown) {
    list.push(["Scored channel", c ? `${c.name}: the scores, the quality index and the annotations are this channel's`
                                   : "none yet: “Score this channel” scores the channel shown"]);
  }
  if (c) {
    if (c.factor) {
      list.push(["Applied factor", `× ${c.factor.toFixed(4)}`],
                ["one window", `60 s of preprocessed signal = ${(60 / c.factor).toFixed(1)} s of this recording`, "sub"]);
    }
    const pad = [];
    if (c.padding.start_s > 0) pad.push(`the first ${c.padding.start_s.toFixed(1)} s`);
    if (c.padding.valid_end_s != null) pad.push(`from ${c.padding.valid_end_s.toFixed(1)} s to the end`);
    list.push(["Padding", pad.length ? pad.join("; ") : "none"]);
    if (s && s.sqi) list.push(["Quality index", `mean ${s.sqi.mean.toFixed(2)}; ${percent(s.sqi.share_good)} of the time at or above ${SQI_GOOD}`]);
    const sighs = sighName() ? state.lanes[sighName()] : null;
    if (sighs) {
      let n = 0;
      for (let i = 0; i < sighs.code.length; i++) if (sighs.code[i] && sighs.labels[sighs.code[i]] !== NO_MARK) n++;
      list.push(["Sighs marked", `${n} (${sighName()})`]);
    }
  }
  rows($("facts"), list);
  $("warnings").replaceChildren(...((c && c.warnings) || []).map((w) => el("li", { text: w })));

  $("model-used").textContent = c && c.windows ? `Scored by ${state.modelUsed}.` : "";
  const w = s && s.windows;
  const wl = [];
  if (w) {
    const t = s.threshold;
    wl.push(["Windows", `${w.kept} kept of ${w.candidates} cut from the recording`]);
    for (const [reason, count] of Object.entries(w.rejected)) {
      if (count) wl.push([`left out — ${REASONS[reason] || reason}`, String(count), "sub"]);
    }
    wl.push(["Scored", w.without_score ? `${w.scored} (${w.without_score} without score: a measure could not be computed)` : String(w.scored)]);
    if (!blindView()) {                  // figures of the classifier: not in the consensus view before the reveal
      wl.push([`At or above ${t.toFixed(3)}`, w.scored ? `${w.at_or_above} of ${w.scored} (${percent(w.share_at_or_above)})` : "—"]);
      wl.push(["Mean score", fixed(w.mean_score, 2)]);
    }
    if (w.window_rec_s != null) {
      wl.push(["A window covers", `${w.window_rec_s.toFixed(1)} s of the recording`]);
      if (w.step_rec_s != null) wl.push(["One window every", `${w.step_rec_s.toFixed(1)} s of the recording`]);
    }
    if (state.runs.length) {             // where the preprocessed signal exists: whole windows only (Q23)
      const from = state.runs[0].start_s, to = state.runs[state.runs.length - 1].end_s;
      wl.push(["Preprocessed signal", `from ${from.toFixed(1)} s to ${to.toFixed(1)} s of the ${c.duration_s.toFixed(1)} s ` +
               `recorded: it exists only inside the whole windows the pipeline kept`]);
    }
    const holes = state.runs.slice(1).map((run, i) => run.start_s - state.runs[i].end_s);
    if (holes.length) {
      const seconds = holes.reduce((a, b) => a + b, 0);
      wl.push(["No window over", `${holes.length} stretch${holes.length > 1 ? "es" : ""} of the recording, ` +
               `${seconds.toFixed(0)} s in all: no preprocessed signal and no score there`]);
    }
    if (w.interruptions) {
      wl.push(["Score line", `interrupted ${w.interruptions} time${w.interruptions > 1 ? "s" : ""}, where two ` +
               `windows are more than 30 s apart (as in the reports)`]);
    }
  } else if (c && !c.windows) {
    wl.push(["Windows", "none: this channel could not be preprocessed"]);
  }
  rows($("windows"), wl);
  renderAgreement();
  renderTimings();
  renderReview();
  renderAnnotate();
  renderSave();
}

// The decision lane a lane of the annotation file was made with in the Annotate activity (the engine's
// `consensus.is_assisted`), or null for any other lane.
function madeWith(name) {
  const a = state.annotation, facts = a && a.lanes ? a.lanes[name] : null;
  return facts && facts.made_with && facts.written_by === "signal_viewer" ? facts.made_with : null;
}

function renderAgreement() {
  const box = $("agreement");
  if (blindView()) {
    box.replaceChildren(el("p", { class: "note", text: "Not shown in the consensus view before the reveal: it would tell what the classifier says." }));
    return;
  }
  if (inAnnotate()) {
    box.replaceChildren(el("p", { class: "note", text: "Not shown in the Annotate activity: the lane being made follows the classifier's proposal, so its agreement with the classifier does not measure the classifier." }));
    return;
  }
  const a = state.summary && state.summary.agreement;
  // a lane made in the Annotate activity followed the classifier's proposal: the page says so with its table (5.1)
  const proposalInView = state.laneName ? madeWith(state.laneName) : null;
  const warning = proposalInView ? [el("p", { class: "note made-note", text: `The lane ${state.laneName} was made in the Annotate activity with the classifier's proposal in view (${proposalInView}): its agreement with the classifier does not measure the classifier.` })] : [];
  if (!state.laneName || !a) {
    box.replaceChildren(el("p", { class: "note", text: state.annotation && state.annotation.loaded
      ? "No annotation lane is shown." : "No annotation file loaded." }), ...warning);
    return;
  }
  const out = [el("p", { class: "note", text: `Lane ${a.lane}. One case every 5 s of the recording that carries the mark “Oscillating” or “Regular”, with the score of the nearest window.` }), ...warning];
  if (!a.available) {
    out.push(el("p", { text: `No table: ${a.why}.` }));
  } else {
    let left = `${a.n_oscillating} “Oscillating” and ${a.n_regular} “Regular” cases`;
    if (a.n_unscored) left += `; ${a.n_unscored} left out (no window near enough, or a window without score)`;
    if (a.n_pending) left += `; ${a.n_pending} wait for their window`;
    out.push(el("p", { text: left + "." }));
    out.push(el("p", { text: a.auc == null ? "AUC: not defined (one mark only)." : `AUC ${a.auc.toFixed(2)}` }));
    const total = a.table[0][0] + a.table[0][1] + a.table[1][0] + a.table[1][1];
    const cell = (n) => el("td", { text: `${n} (${percent(total ? n / total : NaN)})` });
    out.push(el("table", { class: "agreement" },
      el("tr", {}, el("th", { class: "corner", text: `at ${a.threshold.toFixed(3)}` }),
         el("th", { text: "score: Oscillating" }), el("th", { text: "score: Regular" })),
      el("tr", {}, el("th", { text: "marked Oscillating" }), cell(a.table[0][0]), cell(a.table[0][1])),
      el("tr", {}, el("th", { text: "marked Regular" }), cell(a.table[1][0]), cell(a.table[1][1]))));
    out.push(el("p", { class: "note", text: "Neighbouring cases share a window: the counts are not independent." }));
  }
  box.replaceChildren(...out);
}

// The processing times on this computer, in the classifier's block (Q24): how long the engine took to start, from
// the choice of a file to the signal on screen, and for the scores of the channel scored now.
function timingRows() {
  const t = state.timings, list = [];
  if (t.engine_start_s != null) list.push(["Engine started in", seconds(t.engine_start_s)]);
  if (t.first_display_s != null) list.push(["File to first display", seconds(t.first_display_s)]);
  if (t.engine && t.engine.read != null) {
    list.push(["read / SQI / preprocessing", `${t.engine.read} / ${t.engine.sqi} / ${t.engine.preprocess} s`, "sub"]);
  }
  if (state.channel && state.total) {
    if (t.scores_s != null) {
      list.push(["Scores", `${t.windows} windows in ${seconds(t.scores_s)} ` +
                 `(${(t.scores_s / Math.max(1, t.windows)).toFixed(2)} s per window)${t.stopped ? ", the stop included" : ""}`]);
    } else {
      list.push(["Scores", `${state.done} of ${state.total} windows${state.stopped ? ", stopped" : " so far"}`]);
    }
  }
  return list;
}
viewer.timingRows = timingRows;

function renderTimings() {
  rows($("timings"), timingRows());
}

function swatch(color, kind = "") {
  const node = el("span", { class: `swatch ${kind}` });
  if (kind.includes("line")) node.style.borderTopColor = color; else if (!kind.includes("hatch")) node.style.background = color;
  return node;
}

function renderLegend() {
  const box = $("legend");
  const bar = el("canvas", { class: "colorbar" });
  bar.width = 256;
  bar.height = 12;
  const ctx = bar.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 256, 12);
  const centre = state.about ? threshold() : 0.5;
  for (let i = 0; i < 256; i++) { ctx.fillStyle = scoreColor(i / 255, SCORE_ALPHA, centre); ctx.fillRect(i, 0, 1, 12); }
  const at = el("span", { class: "at", text: `${centre.toFixed(3)} = threshold` });
  at.style.left = `${(100 * centre).toFixed(1)}%`;
  const other = state.shown ? state.shown.name : null;
  const blind = blindView();
  const row = (...nodes) => el("div", { class: "legend-row" }, ...nodes);
  const out = [
    el("p", { class: "legend-title", text: "Signal lane" }),
    row(swatch(COLORS.signal, "line"), other ? `the channel ${other} as stored, standardised (not the scored channel)`
        : (state.viewMode === "raw" ? "breathing signal as stored, standardised" : "breathing signal after preprocessing, at its place in the recording")),
    ...(state.viewMode === "pre" && !other ? [row(swatch(ABSENT_FILL), "no preprocessed signal there: the stretch is not in a whole window the pipeline kept (the raw view shows it)")] : []),
    ...(blind ? [
      el("p", { class: "legend-title", text: "Behind the signal" }),
      el("p", { class: "note", text: "The score of the classifier is not drawn in the consensus view before the reveal." }),
      row(swatch(STRETCH_OPEN, "line"), "ends of the stretch the keys and the buttons act on"),
    ] : [
      el("p", { class: "legend-title", text: "Behind the signal: score of the classifier" }),
      bar, el("div", { class: "colorbar-ends" }, el("span", { text: "0 = regular" }), at, el("span", { text: "1 = oscillating" })),
      el("p", { class: "note", text: "White at the chosen threshold, blue below, red above: the colours follow the threshold. (The report pages put white at 0.5.)" }),
      el("p", { class: "note", text: "Each window's score is drawn around the window's middle, up to halfway to the next one's. No colour: no window is centred there, or it has no score." }),
    ]),
    row(swatch("", "hatch"), "padding at the start or the end: no score"),
    el("p", { class: "legend-title", text: "Quality lane (0 to 1)" }),
    row(swatch("rgba(39, 174, 96, 0.35)"), `SQI at or above ${SQI_GOOD}`, swatch("rgba(243, 156, 18, 0.35)"), "between", swatch("rgba(231, 76, 60, 0.35)"), `at or below ${SQI_POOR}`),
    ...(blind ? [] : [row(swatch(COLORS.score, "line"), "score, one point per window", swatch(COLORS.score, "line dashed"), "threshold")]),
  ];
  if (inConsensus()) {
    out.push(el("p", { class: "legend-title", text: "Consensus lane" }));
    if (state.review && state.review.revealed) {
      out.push(el("p", { class: "note", text: "After the reveal, three lanes: the annotation compared, the classifier's decision at the threshold, and the consensus (outlined)." }));
      for (const [code, label] of Object.entries(state.review.reveal.decision.labels)) {
        out.push(row(swatch(state.review.reveal.decision.colors[code]), `classifier — ${label}`));
      }
    } else {
      out.push(el("p", { class: "note", text: "One band where the annotation and the classifier say the same. Where they differ the lane splits in two halves: one is the annotator's mark, the other the classifier's, in an order drawn at random for each stretch. Click the half you think right." }),
               row(swatch(STRETCH_OPEN, "line"), "a stretch to answer", swatch(STRETCH_ANSWERED, "line"), "a stretch answered: click it to change the answer"));
    }
  }
  if (inAnnotate()) {
    out.push(el("p", { class: "legend-title", text: "Lane being made" }),
             el("p", { class: "note", text: "Faint and narrower: the classifier's proposal at the chosen threshold, not confirmed yet. Solid, over the whole height: a mark you confirmed, painted or accepted. Only confirmed marks are saved." }));
    for (const mark of AN.MARKS) {
      if (mark.code === AN.ERASE) continue;
      const proposed = mark.label === R.OSCILLATING || mark.label === R.REGULAR;
      out.push(row(swatch(markColor(mark.label)), `${mark.label} — confirmed`,
                   ...(proposed ? [swatch(markColor(mark.label), "faint"), "proposed"] : [])));
    }
  }
  const lane = state.laneName && !inAnnotate() ? state.lanes[state.laneName] : null;
  if (lane) {
    out.push(el("p", { class: "legend-title", text: inConsensus() ? `Marks (lane compared: ${state.laneName})` : `Annotation lane (${state.laneName})` }));
    for (const code of Object.keys(lane.labels).sort((a, b) => Number(a) - Number(b))) {
      out.push(row(swatch(lane.colors[code]), `${code}: ${lane.labels[code]}`));
    }
  }
  const sighs = sighLane();
  if (sighs) {
    out.push(el("p", { class: "legend-title", text: `Sighs, as dashed lines over the signal (${sighName()})` }));
    for (const code of Object.keys(sighs.labels).sort((a, b) => Number(a) - Number(b))) {
      if (!Number(code) || sighs.labels[code] === NO_MARK) continue;
      out.push(row(swatch(sighs.colors[code], "line dashed"), sighs.labels[code]));
    }
  }
  box.replaceChildren(...out);
}

// ---- controls -------------------------------------------------------------------------------------------------
function fillThresholds() {
  const select = $("threshold");
  select.replaceChildren();
  for (const [name, value] of Object.entries(state.about.thresholds)) {
    select.append(el("option", { value: name, text: `${value.toFixed(3)} — ${THRESHOLD_NAMES[name] || name}` }));
  }
  select.value = state.thresholdName;
}

function zoom(factor, around = null) {
  const now = view();
  const centre = around == null ? now.start + now.span / 2 : around;
  const span = Math.min(Math.max(now.span * factor, 2), Math.max(duration(), PAGE_S));
  goTo(centre - (centre - now.start) * span / now.span, span);
}

// A browser may bring back the controls' previous values when the page is reloaded (Firefox does), after this
// script has run, while the page itself starts again without a file: the controls are put back on what the page
// shows. The controls also say `autocomplete="off"`, which asks the browser not to do it.
function controlsFromState() {
  $("view-raw").checked = state.viewMode === "raw";
  $("view-pre").checked = state.viewMode === "pre";
  $("amplitude").value = state.amplitude;
  $("sighs").checked = state.sighsOn;
  $("activity-view").checked = state.activity === "view";
  $("activity-consensus").checked = inConsensus();
  $("activity-annotate").checked = inAnnotate();
  if (!state.facts) $("signal-file").value = "";
  if (!(state.annotation && state.annotation.loaded)) $("annotation-file").value = "";
}
window.addEventListener("pageshow", controlsFromState);

$("choose-signal").addEventListener("click", () => $("signal-file").click());
$("choose-annotation").addEventListener("click", () => $("annotation-file").click());
$("signal-file").addEventListener("change", (event) => { if (event.target.files[0]) openSignal(event.target.files[0]); });
$("annotation-file").addEventListener("change", (event) => { if (event.target.files[0]) openAnnotation(event.target.files[0]); });
$("close-annotation").addEventListener("click", closeAnnotation);
$("channel").addEventListener("change", (event) => { if (event.target.value) chooseChannel(event.target.value); });
$("score-channel").addEventListener("click", () => {
  if (state.shown) { showMessage(""); selectChannel(state.shown.name, { keepView: true }); }
});
viewer.scoreChannel = (name) => selectChannel(name, { keepView: true });
$("sighs").addEventListener("change", (event) => { state.sighsOn = event.target.checked; refreshReadout(); renderLegend(); draw(); });
for (const id of ["view-raw", "view-pre"]) {
  $(id).addEventListener("change", (event) => { state.viewMode = event.target.value; renderLegend(); draw(); });
}
$("amplitude").addEventListener("change", (event) => { state.amplitude = event.target.value; draw(); });
$("lane").addEventListener("change", async (event) => {
  if (inConsensus() && reviewLocked()) { event.target.value = state.laneName; return; }
  if (inConsensus()) dropReview();
  await tracked(async () => { await showLane(event.target.value); await refreshSummary(); await refreshReview(); });
});
$("threshold").addEventListener("change", (event) => {
  if (reviewLocked()) { event.target.value = state.thresholdName; return; }     // fixed by the answers (2.8)
  state.thresholdName = event.target.value;       // the dashed line, the colours behind the signal and their legend
  dropReview();
  renderLegend();
  draw();
  tracked(async () => {
    await refreshSummary();
    await refreshReview();
    if (inAnnotate()) await madeLane();           // the proposal moves; no confirmed mark does (1.4)
  });
});
$("cohort").addEventListener("change", async (event) => {
  if (reviewLocked() || madeLocked()) { fillCohort(); return; }   // the cohort decides which model scores: fixed
  dropReview();
  await tracked(async () => {
    const generation = state.generation;
    const answer = await call("set_cohort", { cohort: event.target.value || null });
    if (generation !== state.generation) return;
    takeScores(answer);
    draw();
    await refreshSummary(generation);
    await refreshReview(generation);
    if (inAnnotate()) await madeLane(generation);
  });
});
for (const id of ["activity-view", "activity-consensus", "activity-annotate"]) {
  $(id).addEventListener("change", (event) => { tracked(() => setActivity(event.target.value)); });
}
$("save").addEventListener("click", () => saveResults());
$("review-prev").addEventListener("click", () => goToStretch(state.review ? state.review.current - 1 : -1));
$("review-next").addEventListener("click", () => goToStretch(state.review ? state.review.current + 1 : -1));
$("review-next-open").addEventListener("click", () => nextUnanswered());
$("review-unknown").addEventListener("click", () => answerCurrent("unknown"));
$("review-withdraw").addEventListener("click", () => answerCurrent(null));
$("review-reveal").addEventListener("click", () => reveal());
$("review-restart").addEventListener("click", () => tracked(() => startOver()));
$("review-list").addEventListener("click", (event) => {
  const button = event.target.closest ? event.target.closest("button[data-stretch]") : null;
  if (button) goToStretch(Number(button.getAttribute("data-stretch")));
});
$("review-name").addEventListener("input", (event) => setName(event.target.value, "consensus"));
$("annotate-name").addEventListener("input", (event) => setName(event.target.value, "annotate"));
$("annotate-start").addEventListener("change", (event) => { tracked(() => chooseStart(event.target.value)); });
$("annotate-restart").addEventListener("click", () => { tracked(() => startOverMade()); });
$("annotate-marks").addEventListener("click", (event) => {
  const button = event.target.closest ? event.target.closest("button[data-mark]") : null;
  if (button) setMark(Number(button.getAttribute("data-mark")));
});
$("annotate-accept").addEventListener("click", () => acceptPage());
$("annotate-undo").addEventListener("click", () => undo());
$("annotate-next").addEventListener("click", () => nextUnconfirmed());
$("ask-yes").addEventListener("click", () => { if (asking) asking(true); });
$("ask-no").addEventListener("click", () => { if (asking) asking(false); });
// The browser's own warning when the page is left with answers that are not saved (2.10); never otherwise.
window.addEventListener("beforeunload", (event) => {
  if (!unsaved()) return;
  event.preventDefault();
  event.returnValue = "";
});
$("prev").addEventListener("click", () => goTo(view().start - view().span));
$("next").addEventListener("click", () => goTo(view().start + view().span));
$("zoom-in").addEventListener("click", () => zoom(0.5));
$("zoom-out").addEventListener("click", () => zoom(2));
$("reset").addEventListener("click", () => { const now = view(); goTo(Math.floor((now.start + now.span / 2) / PAGE_S) * PAGE_S, PAGE_S); });
$("cancel").addEventListener("click", () => { state.stopped = true; state.timings.stopped = true; renderProgress(); });
$("resume").addEventListener("click", () => { state.stopped = false; scoreLoop(state.generation); });

lanesBox.addEventListener("wheel", (event) => {
  if (!shownChannel()) return;
  event.preventDefault();
  const now = view();
  if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
    goTo(now.start + (event.deltaX || event.deltaY) / L.plot.w * now.span);
  } else {
    zoom(Math.exp(event.deltaY * 0.0015), timeAt(event.clientX));
  }
}, { passive: false });

// The time under the pointer, kept inside the span shown: a drag along the lane may leave the plot.
function timeClamped(clientX) {
  const x = Math.min(L.plot.x + L.plot.w, Math.max(L.plot.x, clientX - canvas.getBoundingClientRect().left));
  const now = view();
  return now.start + (x - L.plot.x) / L.plot.w * now.span;
}

// Is the pointer over the lane being made, where a press starts a paint (2.2)?
function overMadeLane(event) {
  if (!canOperate()) return false;
  const y = event.clientY - canvas.getBoundingClientRect().top, A = L.annotation;
  return y >= A.y && y <= A.y + A.h && timeAt(event.clientX) != null;
}

let drag = null;
canvas.addEventListener("mousedown", (event) => {
  if (!shownChannel()) return;
  if ((event.button || 0) === 0 && overMadeLane(event)) {
    const t = timeClamped(event.clientX);
    paintDrag = { x: event.clientX, t0: t, t1: t, moved: false };
    return;
  }
  drag = { x: event.clientX, y: event.clientY, start: view().start, moved: false, button: event.button || 0 };
  lanesBox.classList.add("dragging");
});
window.addEventListener("mousemove", (event) => {
  if (paintDrag) {                             // the view does not move: the stretch is previewed in the lane
    if (Math.abs(event.clientX - paintDrag.x) >= 4) paintDrag.moved = true;
    if (paintDrag.moved) { paintDrag.t1 = timeClamped(event.clientX); requestDraw(); }
    return;
  }
  if (drag) {
    if (Math.abs(event.clientX - drag.x) >= 4) drag.moved = true;      // below that it is a click, not a drag
    if (!drag.moved) return;
    const now = view();
    goTo(drag.start - (event.clientX - drag.x) / L.plot.w * now.span);
  }
});
window.addEventListener("mouseup", (event) => {
  if (paintDrag) {                             // released: a drag paints the mark in hand, a click accepts a faint run
    const painted = paintDrag;
    paintDrag = null;
    if (painted.moved) paint(painted.t0, timeClamped(event.clientX)); else acceptRun(painted.t0);
    requestDraw();
    return;
  }
  const was = drag;
  drag = null;
  lanesBox.classList.remove("dragging");
  // a click (no drag) in the annotation lane of the consensus view: the upper or the lower half of a stretch
  if (was && !was.moved && was.button === 0 && inConsensus() && state.review) {
    const y = event.clientY - canvas.getBoundingClientRect().top, A = L.annotation;
    if (y >= A.y && y <= A.y + A.h) clickLane(timeAt(event.clientX), y < A.y + A.h / 2);
  }
});
canvas.addEventListener("mousemove", (event) => {
  canvas.style.cursor = paintDrag || overMadeLane(event) ? "crosshair" : "";
  pointTo(timeAt(event.clientX));
});
canvas.addEventListener("mouseleave", () => pointTo(null));

lanesBox.addEventListener("keydown", (event) => {
  if (!shownChannel()) return;
  const now = view();
  const reviewing = inConsensus() && state.review && !state.review.revealed;
  const annotating = inAnnotate() && Boolean(state.made);
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;     // with one of them the key is the browser's
  const mark = annotating && plain ? AN.markOfKey(event.key) : null;
  if (annotating && (event.ctrlKey || event.metaKey) && (event.key === "z" || event.key === "Z")) undo();
  else if (mark) setMark(mark.code);
  else if (annotating && plain && (event.key === "a" || event.key === "A")) acceptPage();
  else if (annotating && event.key === "Enter") nextUnconfirmed();
  else if (event.key === "ArrowLeft") goTo(now.start - now.span);
  else if (event.key === "ArrowRight") goTo(now.start + now.span);
  else if (event.key === "+" || event.key === "=") zoom(0.5);
  else if (event.key === "-") zoom(2);
  else if (reviewing && event.key === "ArrowUp") answerCurrent("upper");
  else if (reviewing && event.key === "ArrowDown") answerCurrent("lower");
  else if (reviewing && (event.key === "c" || event.key === "C")) answerCurrent("unknown");
  else if (reviewing && event.key === "Enter") nextUnanswered();
  else return;
  event.preventDefault();
});

function jump(event) {
  if (!shownChannel()) return;
  const box = overview.getBoundingClientRect();
  const t = Math.min(1, Math.max(0, (event.clientX - box.left - 2) / (box.width - 4))) * duration();
  const now = view();
  if (now.span === PAGE_S) goTo(Math.floor(t / PAGE_S) * PAGE_S);
  else goTo(t - now.span / 2);
}
let jumping = false;
overview.addEventListener("mousedown", (event) => { jumping = true; jump(event); });
window.addEventListener("mousemove", (event) => { if (jumping) jump(event); });
window.addEventListener("mouseup", () => { jumping = false; });

// A dropped file: the signal file when none is loaded; otherwise the engine says which of the two it is.
// Files dropped on the page, one or several: each is tried as a signal file, and those that are not are then tried
// as annotation files of the recording shown — so a signal file and its annotation file can be dropped together
// in either order. An input that held a file is emptied, or choosing that file again would tell the page nothing.
async function droppedFiles(files) {
  if (unsaved()) {
    showMessage(unsavedSays() + "loading other files.");
    return false;
  }
  const notSignals = [];
  for (const file of files) {
    if (await openSignal(file)) $("signal-file").value = "";
    else notSignals.push([file, $("message").textContent]);
  }
  let taken = files.length - notSignals.length;
  for (const [file, asSignal] of notSignals) {
    if (!state.facts) { showMessage(asSignal); continue; }
    if (await openAnnotation(file)) { taken++; continue; }
    const asAnnotation = $("message").textContent;
    if (asSignal && asAnnotation) {
      showMessage(`${file.name} is neither a signal file nor an annotation file for this recording.\n` +
                  `As a signal file — ${asSignal}\nAs an annotation file — ${asAnnotation}`);
    }
  }
  return taken === files.length;
}
const dropped = (file) => droppedFiles([file]);
viewer.dropped = dropped;
window.addEventListener("dragover", (event) => { event.preventDefault(); document.body.classList.add("dragging"); });
window.addEventListener("dragleave", (event) => { if (!event.relatedTarget) document.body.classList.remove("dragging"); });
window.addEventListener("drop", async (event) => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  await droppedFiles(Array.from(event.dataTransfer.files));
});

new ResizeObserver(() => resize()).observe(lanesBox);
new ResizeObserver(() => resize()).observe(overview);

// ---- the list of recordings (topics/484_SIGNAL_VIEWER_FILES/484_SPECS_SIGNAL_VIEWER_FILES.md) --------------------
// The address may serve a list of the delivery's recordings (the build record says so) and, at a lab address, the
// recordings themselves (`serving.json`). The list is a table that can be filtered and ordered (catalogue.js);
// choosing a row opens the recording: fetched from the page's own address where it serves recordings, asked from
// the user's own copy where it does not. Nothing is asked from any other address, and nothing is kept between
// visits.
const LIST_CHOICES = ["cohort", "annotated", "annotator", "fitted", "sex"];
let listAsk = 0;           // counts the recordings asked for: a row's files that arrive after another recording was
                           // loaded are dropped
let listBusy = null;       // the row whose files are being fetched and opened; no other row is taken meanwhile
const LIST_BOUNDS = C.RANGES.flatMap((name) => [name + "_min", name + "_max"]);

async function fetchJson(address) {
  const answer = await fetch(address, { cache: "no-cache" });
  if (!answer.ok) throw new Error(`${address}: ${answer.status}`);
  return answer.json();
}

async function fetchFile(address, name) {
  const answer = await fetch(address, { cache: "no-store" });
  if (!answer.ok) throw new Error(`the address answered ${answer.status}`);
  return new File([await answer.blob()], name);
}

async function loadList() {
  $("choose-listed").hidden = true;
  $("catalogue").hidden = true;
  let record, list, serving;
  try {
    record = await fetchJson("./build.json");
    if (!record.catalogue) return;                       // no list at this address: the page is as it was (4.1)
    list = await fetchJson("./" + record.catalogue.file);
    serving = await fetchJson("./serving.json");
  } catch (error) {
    return;
  }
  const rows = C.rowsOf(list);
  const here = Boolean(serving && serving.recordings);
  state.list = { madeFrom: list.made_from, rows, serving: here,
                 other: C.otherClassifier(list.made_from, record.files), view: C.opening(), shown: false,
                 wanted: null,                           // wanted: the row whose file is asked from the user's copy
                 // the lab file server the build names (485), unless this address serves the recordings itself;
                 // nothing is asked of it, nor of the browser about it, before the list is opened (3.2)
                 labOrigin: here ? null : record.lab_server || null, lab: { state: "none", origin: null },
                 labLooked: false };
  const options = (id, values) => $(id).replaceChildren(el("option", { value: "", text: "any" }),
                                                        ...values.map((v) => el("option", { value: v, text: v })));
  options("catalogue-cohort", C.cohortsOf(rows));
  options("catalogue-annotator", C.annotatorsOf(rows));
  $("choose-listed").hidden = false;
  $("welcome-listed").hidden = false;
}

function syncListControls() {
  const filters = state.list.view.filters;
  for (const name of LIST_CHOICES) $("catalogue-" + name).value = filters[name];
  $("catalogue-text").value = filters.text;
  for (const name of LIST_BOUNDS) $("catalogue-" + name).value = filters[name] == null ? "" : String(filters[name]);
}

function renderList() {
  const list = state.list;
  if (!list) return;
  const view = list.view, shown = C.view(list.rows, view);
  view.page = shown.page;
  $("catalogue-says").textContent = C.says(shown);
  $("catalogue-columns").replaceChildren(...C.COLUMNS.map((column) => el("th", {
    "data-column": column.key, scope: "col", tabindex: "0", class: column.kind, text: column.label,
    "aria-sort": view.order.column !== column.key ? "none" : view.order.descending ? "descending" : "ascending",
    title: (column.title ? column.title + ". " : "") + "Click to order the list by this column.",
  })));
  $("catalogue-rows").replaceChildren(...shown.rows.map((row) => el("tr", {
    "data-row": String(row.index), tabindex: "0",
    title: `${row.cohort}/${row.file}` + (row.channel ? ` — breathing channel ${row.channel}` : "") +
           (row.lane ? ` — lane ${row.lane}` : ""),
  }, ...C.COLUMNS.map((column) => el("td", { class: column.kind, text: C.cell(row, column.key) })))));
  $("catalogue-page").textContent = `Page ${shown.page + 1} of ${shown.pages}`;
  $("catalogue-previous").disabled = shown.page === 0;
  $("catalogue-next").disabled = shown.page >= shown.pages - 1;
  $("catalogue-clear").disabled = C.filtersSet(view.filters) === 0;
  const made = list.madeFrom;
  const note = [
    `List made on ${made.date}: ${made.rows.toLocaleString("en-US")} recordings, ${made.annotated} annotated, ${made.with_figure} of them ` +
    `with an agreement, counted at the threshold ${Number(made.threshold).toFixed(3)} on the lane shown by default.`,
    list.serving ? "Choosing a row loads the recording, and its annotation file when there is one, from this address."
      : list.labOrigin ? null                // the line below says where recordings come from
      : "This address serves no recording: choosing a row asks for the file from your own copy of the data.",
  ].filter(Boolean).map((text) => el("span", { text: text + " " }));
  if (list.other) note.push(el("strong", { text: list.other }));
  $("catalogue-note").replaceChildren(...note);
  renderSource();
}

// Where recordings come from, when the build names a lab file server (485 criterion 3.3): one line, and the
// control that asks the server when there is something to ask.
function renderSource() {
  const list = state.list, lab = list.lab;
  $("catalogue-source").hidden = !list.labOrigin || lab.state === "none";
  if (!list.labOrigin || lab.state === "none") {
    $("catalogue-source-says").textContent = "";
    $("lab-connect").hidden = true;
    return;
  }
  const then = lab.state === "connected" ? " Choosing a row loads the recording, and its annotation file when there is one, from it." : "";
  $("catalogue-source-says").textContent = LAB.says(lab) + then;
  const label = LAB.control(lab);
  $("lab-connect").hidden = !label;
  $("lab-connect").textContent = label || "";
}

// The list is opened for the first time: what the browser says of the lab server. The server itself is asked
// only if the browser's consent was already given (3.2, Q8).
function lookLab() {
  const list = state.list;
  if (!list || !list.labOrigin || list.labLooked) return null;
  list.labLooked = true;
  return tracked(async () => {
    list.lab = await LAB.look(list.labOrigin, LAB.here(), () => {
      list.lab = { state: "asking", origin: list.labOrigin };
      renderSource();
    });
    renderSource();
  });
}

// The control was clicked: the server is asked. It is this request that makes the browser put its question when
// the consent is still to be given.
function connectLab() {
  const list = state.list;
  if (!list || !list.labOrigin || !LAB.control(list.lab)) return null;
  list.lab = { state: "asking", origin: list.labOrigin };
  renderSource();
  return tracked(async () => {
    list.lab = await LAB.connect(list.labOrigin);
    renderSource();
  });
}

function showList() {
  const list = state.list;
  if (!list) return;
  list.shown = true;
  syncListControls();
  renderList();
  $("catalogue-close").textContent = state.facts ? "Back to the recording" : "Close the list";
  $("catalogue").hidden = false;
  $("catalogue-scroll").scrollTop = list.view.scroll || 0;       // the position it was left at (4.6)
  lookLab();
}

function hideList() {
  const list = state.list;
  if (!list || !list.shown) return;
  list.view.scroll = $("catalogue-scroll").scrollTop;
  list.shown = false;
  $("catalogue").hidden = true;
  resize();                                  // the recording was not laid out while the list took its place
}

// A change of filter, order or page; `top` goes back to the first page and the top of the list.
function listChanged(top = true) {
  const view = state.list.view;
  if (top) view.page = 0;
  view.scroll = 0;
  $("catalogue-scroll").scrollTop = 0;
  renderList();
}

function setListFilter(name, value) {
  const list = state.list;
  if (!list || list.view.filters[name] === value) return;
  list.view.filters[name] = value;
  listChanged();
}

function orderList(column) {
  const view = state.list.view;
  view.order = C.orderAfterClick(view.order, column);
  listChanged();
}

// The file fetched for a row was not loaded (work became unsaved while it was on its way): the status line no
// longer says it is being fetched. Always false, the row's answer.
function notFetching(still) {
  if ($("engine-status").textContent.startsWith("Fetching ")) still();
  return false;
}

// The row's file is asked from the user's own copy of the data (484 criterion 5.6). `lead` says why. `waited`:
// the lab server was waited for first. A browser opens a file window only on a click it still takes as the
// user's, which that wait can outlast: the page then says to click the row again.
function askOwnCopy(row, lead, waited = false) {
  const what = `${row.file}, of ${row.cohort}, from your own copy of the data (subject ${row.subject_id}, session ${row.session}).`;
  const activation = globalThis.navigator && globalThis.navigator.userActivation;
  if (waited && activation && !activation.isActive) {
    showMessage(`${lead} Click the row again to choose ${what}`, "info");
    return null;
  }
  state.list.wanted = row;
  showMessage(`${lead} Choose ${what}`, "info");
  $("listed-file").value = "";
  $("listed-file").click();
  return null;
}

// A row chosen while the lab file server is connected (485 criteria 3.4 to 3.8): the recording, then its
// annotation file when the list announces one, are fetched from it; the file received is checked as a file of the
// user's own copy is. When the server does not answer or does not have the file, the row is asked from the
// user's own copy, as without a server.
async function fromLab(row, started) {
  const list = state.list, origin = list.lab.origin, ask = ++listAsk;
  listBusy = row;
  return tracked(async () => {
    showMessage("");
    await booted;
    if (!state.ready) return false;
    const where = LAB.addresses(origin, row);
    $("engine-status").textContent = `Fetching ${row.file} from the lab server…`;
    const still = () => { $("engine-status").textContent = state.facts ? `${state.facts.file} is still shown.` : "No file loaded."; };
    let signal, annotation = null, asked = row.file;
    try {
      signal = await LAB.fetchFile(where.signal, row.file);
      asked = `the annotation file of ${row.file}`;
      if (where.annotation) annotation = await LAB.fetchFile(where.annotation, row.file);
    } catch (error) {
      if (ask !== listAsk) return false;       // another recording was loaded meanwhile: nothing to say
      still();
      if (error.status !== undefined) {
        const what = error.status === 404 ? "does not have" : "could not send";
        return askOwnCopy(row, `The lab server ${what} ${asked} (it answered ${error.status}).`, true);
      }
      list.lab = await LAB.unanswered(origin);
      renderSource();
      return askOwnCopy(row, error.message.replace("the lab server", "The lab server") + ".", true);
    }
    if (ask !== listAsk) return false;         // another recording was loaded while the files were on their way
    let facts;
    try {
      facts = await call("signal_facts", {}, signal.file);
    } catch (error) {
      if (ask === listAsk) { showMessage(`${row.file}, sent by the lab server, could not be read: ${error.message}`); still(); }
      return false;
    }
    if (ask !== listAsk) return false;
    const why = facts.error || C.notThatRecording(row, facts);
    if (why) {
      showMessage(`${row.file}, sent by the lab server, was not loaded. ${why}`);
      still();
      return false;
    }
    if (!(await openSignal(signal.file, { started, ask }))) return notFetching(still);
    if (ask !== listAsk) return false;         // …or while the engine was reading this one: it keeps no annotation
    state.fromLab = { origin, reduced: signal.reduced };
    renderChannelNote();
    if (annotation) await openAnnotation(annotation.file);
    return true;
  }).finally(() => { if (listBusy === row) listBusy = null; });
}

// A row chosen (5.1, 5.6, 5.7). Resolves to true when the recording is loaded, false when it is not, null when
// the file is asked from the user's own copy (the answer comes with the file: `ownCopy`).
async function openListed(row) {
  const list = state.list, started = performance.now();
  if (!list || !row) return false;
  if (unsaved()) {
    showMessage(unsavedSays() + "loading another recording.");
    return false;
  }
  if (listBusy) {
    showMessage(`${listBusy.file} is being loaded from this address: wait for it, or load a file from the disk.`, "info");
    return false;
  }
  if (!list.serving) {
    if (list.lab.state === "connected") return fromLab(row, started);
    return askOwnCopy(row, list.labOrigin ? "The lab server is not connected." : "This address serves no recording.");
  }
  const ask = ++listAsk;
  listBusy = row;
  return tracked(async () => {
    showMessage("");
    const where = C.addresses(row);
    $("engine-status").textContent = `Fetching ${row.file} from this address…`;
    const still = () => { $("engine-status").textContent = state.facts ? `${state.facts.file} is still shown.` : "No file loaded."; };
    let signal, annotation = null;
    try {
      signal = await fetchFile(where.signal, row.file);
    } catch (error) {
      showMessage(`${row.file} could not be fetched from this address (${error.message}).`);
      still();
      return false;
    }
    if (where.annotation) {
      try {
        annotation = await fetchFile(where.annotation, row.file);
      } catch (error) {
        showMessage(`The annotation file of ${row.file} could not be fetched from this address (${error.message}): ` +
                    "nothing was loaded.");
        still();
        return false;
      }
    }
    if (ask !== listAsk) return false;         // another recording was loaded while the files were on their way
    if (!(await openSignal(signal, { started, ask }))) return notFetching(still);
    if (ask !== listAsk) return false;         // …or while the engine was reading this one: it keeps no annotation
    if (annotation) await openAnnotation(annotation);
    return true;
  }).finally(() => { if (listBusy === row) listBusy = null; });
}

// The file the user gave for the row chosen, where the address serves no recording: read first, opened only if it
// is that recording (5.6).
async function ownCopy(file) {
  const list = state.list, row = list && list.wanted;
  $("listed-file").value = "";               // or choosing the same file again would tell the page nothing
  if (!row) return false;
  if (unsaved()) {
    showMessage(unsavedSays() + "loading another recording.");
    return false;
  }
  return tracked(async () => {
    await booted;
    if (!state.ready) return false;
    let facts;
    try {
      facts = await call("signal_facts", {}, file);
    } catch (error) {
      showMessage(`${file.name} could not be read: ${error.message}`);
      return false;
    }
    const why = facts.error || C.notThatRecording(row, facts);
    if (why) {
      showMessage(`${file.name} was not loaded. ${why}`);
      return false;
    }
    if (!(await openSignal(file))) return false;
    list.wanted = null;
    if (row.annotation_file) {
      showMessage(`This recording has an annotation file: it has the same name, in the folder Annotations of ` +
                  `${row.cohort}. Add it with “Annotation file…”.`, "info");
    }
    return true;
  });
}

const rowOfList = (node) => (node && state.list ? state.list.rows[Number(node.getAttribute("data-row"))] : null);
$("choose-listed").addEventListener("click", showList);
$("catalogue-close").addEventListener("click", hideList);
$("lab-connect").addEventListener("click", connectLab);
$("catalogue-clear").addEventListener("click", () => {
  state.list.view.filters = C.noFilters();
  syncListControls();
  listChanged();
});
for (const name of LIST_CHOICES) {
  $("catalogue-" + name).addEventListener("change", (event) => setListFilter(name, event.target.value));
}
$("catalogue-text").addEventListener("input", (event) => setListFilter("text", event.target.value));
for (const name of LIST_BOUNDS) {
  $("catalogue-" + name).addEventListener("input", (event) => {
    const text = String(event.target.value).trim(), number = text === "" ? NaN : Number(text);
    setListFilter(name, Number.isNaN(number) ? null : number);
  });
}
$("catalogue-columns").addEventListener("click", (event) => {
  const th = event.target.closest("th");
  if (th && state.list) orderList(th.getAttribute("data-column"));
});
$("catalogue-columns").addEventListener("keydown", (event) => {
  const th = (event.key === "Enter" || event.key === " ") && event.target.closest("th");
  if (!th || !state.list) return;
  event.preventDefault();
  orderList(th.getAttribute("data-column"));
});
$("catalogue-rows").addEventListener("click", (event) => openListed(rowOfList(event.target.closest("tr"))));
$("catalogue-rows").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return undefined;
  event.preventDefault();
  return openListed(rowOfList(event.target.closest("tr")));
});
$("catalogue-previous").addEventListener("click", () => { state.list.view.page -= 1; listChanged(false); });
$("catalogue-next").addEventListener("click", () => { state.list.view.page += 1; listChanged(false); });
$("listed-file").addEventListener("change", (event) => (event.target.files[0] ? ownCopy(event.target.files[0]) : false));
viewer.openListed = openListed;                // for the checks run in a browser (topics/484_…/probes)
viewer.showList = showList;
viewer.hideList = hideList;

// ---- start ----------------------------------------------------------------------------------------------------
loadList();
const booted = call("boot").then((answer) => {
  state.about = answer.about;
  state.build = answer.build || "";
  state.ready = true;
  viewer.ready = true;
  state.timings.engine_start_s = (performance.now() - bootStarted) / 1000;
  fillThresholds();
  if (!state.facts) $("engine-status").textContent = `The engine is ready (${state.timings.engine_start_s.toFixed(0)} s). Choose a signal file.`;
  renderLegend();
  renderTimings();
  controlsFromState();
  renderReview();
  renderAnnotate();
  renderSave();
  refreshReadout();
}).catch((error) => {
  showMessage("The engine could not start: " + error.message);
  $("engine-status").textContent = "The engine did not start.";
});
