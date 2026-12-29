// See topics/484_SIGNAL_VIEWER_FILES/484_SPECS_SIGNAL_VIEWER_FILES.md (criteria 1.5, 4.2–4.4, 5.6)
// The list of the delivery's recordings as the page holds it: its rows, the filters, the order, the page shown and
// the text of a cell. Plain data and rules: nothing here touches the page, the engine or the network. The list is
// the file `assets/catalogue.json`, made beforehand by `scripts/signal_viewer/catalogue.py` (one row per signal
// file; `deeprest/viewer/catalogue.py` fixes its columns).

export const PAGE = 100;                 // rows drawn at a time

// The columns shown, in order. `kind` says how a column is ordered and filtered; `title` is the header's tooltip.
export const COLUMNS = [
  { key: "cohort", label: "Cohort", kind: "text" },
  { key: "subject_id", label: "Subject", kind: "text" },
  { key: "session", label: "Session", kind: "text" },
  { key: "file", label: "File", kind: "text" },
  { key: "minutes", label: "Minutes", kind: "number", title: "Length of the recording" },
  { key: "annotators", label: "Annotated by", kind: "text",
    title: "The annotators of the Drowsiness lanes for the breathing channel the pipeline reads" },
  { key: "agreement", label: "Agreement", kind: "number",
    title: "Share of the annotated instants where the classifier's decision at the default threshold equals the " +
           "mark, Oscillating or Regular, of the lane shown by default" },
  { key: "cases", label: "Cases", kind: "number", title: "Annotated instants the agreement is counted on" },
  { key: "auc", label: "AUC", kind: "number",
    title: "How well the score ranks the Oscillating instants above the Regular ones; empty when the lane " +
           "carries one of the two marks only" },
  { key: "fitted", label: "Fitted on", kind: "text",
    title: "Whether the classifier was fitted on this person. If so, the figures are those of the models " +
           "fitted without them, as when the recording is opened" },
  { key: "sex", label: "Sex", kind: "text" },
  { key: "age", label: "Age", kind: "number", title: "In years; a range where only a range may be shown" },
  { key: "bmi", label: "BMI", kind: "number" },
  { key: "note", label: "Note", kind: "text", title: "Why an annotated recording has no figure, or why a file " +
                                                     "could not be read" },
];

// The numbers a filter can bound, with the names of the two bounds in the filters.
export const RANGES = ["agreement", "auc", "cases", "age", "bmi"];

// ---- rows ------------------------------------------------------------------------------------------------------
// The list's rows as objects. The file holds the column names once and one array per row.
export function rowsOf(list) {
  const columns = list.columns;
  return list.rows.map((values, index) => {
    const row = { index };
    for (let i = 0; i < columns.length; i++) row[columns[i]] = values[i];
    return row;
  });
}

// What a column is ordered by: null when the row has nothing there.
export function valueOf(row, key) {
  if (key === "annotators") return row.annotators.length ? row.annotators.join(", ") : null;
  if (key === "fitted") return row.fitted ? "yes" : "no";
  if (key === "age") return row.age_low;
  if (key === "note") return row.no_figure || row.problem || null;
  const value = row[key];
  return value === undefined || value === "" ? null : value;
}

const fixed = (value, digits) => (value == null ? "" : value.toFixed(digits));

// The text of a cell; empty where the list holds nothing (no value is made up).
export function cell(row, key) {
  if (key === "agreement" || key === "auc") return fixed(row[key], 3);
  if (key === "minutes" || key === "bmi") return fixed(row[key], 1);
  if (key === "cases") return row.cases == null ? "" : String(row.cases);
  if (key === "age") {
    if (row.age_low == null) return "";
    if (row.age_high == null) return `${Math.round(row.age_low)}+`;
    if (row.age_high === row.age_low) return String(Math.round(row.age_low * 10) / 10);
    return `${Math.round(row.age_low)}–${Math.round(row.age_high)}`;
  }
  if (key === "annotators") {
    if (row.annotators.length) return row.annotators.join(", ");
    return row.annotation_file ? "(no lane for this channel)" : "";
  }
  const value = valueOf(row, key);
  return value == null ? "" : String(value);
}

// The annotators met in the list, for the filter's choices.
export function annotatorsOf(rows) {
  const found = new Set();
  for (const row of rows) for (const name of row.annotators) found.add(name);
  return [...found].sort((a, b) => a.localeCompare(b, "en"));
}

export function cohortsOf(rows) {
  return [...new Set(rows.map((row) => row.cohort))].sort((a, b) => a.localeCompare(b, "en"));
}

// ---- filters ---------------------------------------------------------------------------------------------------
// No filter at all. A choice is "" (any) or a value; a bound is null (none) or a number.
export function noFilters() {
  const filters = { cohort: "", annotated: "", annotator: "", fitted: "", sex: "", text: "" };
  for (const name of RANGES) { filters[name + "_min"] = null; filters[name + "_max"] = null; }
  return filters;
}

// What the list opens on (4.4): the annotated recordings, lowest agreement first.
export function opening() {
  return { filters: { ...noFilters(), annotated: "yes" }, order: { column: "agreement", descending: false },
           page: 0, scroll: 0 };
}

// The interval of a row for a bounded number: [low, high], high Infinity for "36+"; null when the row has none.
function interval(row, name) {
  if (name === "age") return row.age_low == null ? null : [row.age_low, row.age_high == null ? Infinity : row.age_high];
  return row[name] == null ? null : [row[name], row[name]];
}

// Whether a row passes every filter (4.2). A bound on a number leaves out the rows that have no such number; for
// an age range the row is kept when its range meets the bounds.
export function keeps(row, filters) {
  if (filters.cohort && row.cohort !== filters.cohort) return false;
  if (filters.annotated && (row.lane != null) !== (filters.annotated === "yes")) return false;
  if (filters.annotator && !row.annotators.includes(filters.annotator)) return false;
  if (filters.fitted && row.fitted !== (filters.fitted === "yes")) return false;
  if (filters.sex && (filters.sex === "unknown" ? row.sex != null : row.sex !== filters.sex)) return false;
  if (filters.text) {
    const wanted = filters.text.trim().toLowerCase();
    const subject = (row.subject_id || "").toLowerCase();          // a file that could not be read may have none
    if (wanted && !subject.includes(wanted) && !row.file.toLowerCase().includes(wanted)) return false;
  }
  for (const name of RANGES) {
    const low = filters[name + "_min"], high = filters[name + "_max"];
    if (low == null && high == null) continue;
    const has = interval(row, name);
    if (!has) return false;
    if (low != null && has[1] < low) return false;
    if (high != null && has[0] > high) return false;
  }
  return true;
}

export const filtered = (rows, filters) => rows.filter((row) => keeps(row, filters));

// How many filters are set, for the page's "Clear filters".
export function filtersSet(filters) {
  const none = noFilters();
  return Object.keys(none).filter((key) => filters[key] !== none[key] && filters[key] != null).length;
}

// ---- order -----------------------------------------------------------------------------------------------------
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

// The rows in the order of a column (4.3): ascending or descending; rows without a value for that column come last
// either way; equal values stay in the list's own order (cohort, then file).
export function ordered(rows, order) {
  if (!order || !order.column) return rows.slice();
  const column = COLUMNS.find((c) => c.key === order.column);
  const sign = order.descending ? -1 : 1;
  const keyed = rows.map((row) => [valueOf(row, order.column), row]);
  const compare = column && column.kind === "number" ? (a, b) => a - b : (a, b) => collator.compare(String(a), String(b));
  keyed.sort((a, b) => {
    if (a[0] == null || b[0] == null) return (a[0] == null) - (b[0] == null) || a[1].index - b[1].index;
    return sign * compare(a[0], b[0]) || a[1].index - b[1].index;
  });
  return keyed.map((pair) => pair[1]);
}

// A click on a header: the same column the other way round, another column ascending.
export function orderAfterClick(order, column) {
  return { column, descending: order && order.column === column ? !order.descending : false };
}

// ---- what is shown ---------------------------------------------------------------------------------------------
// The rows of the page shown and the counts the page says (4.4): `matching` rows pass the filters out of `total`;
// `rows` are those from `first` to `last` (1-based, 0 when there is none).
export function view(rows, state) {
  const matching = ordered(filtered(rows, state.filters), state.order);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE));
  const page = Math.min(Math.max(0, state.page || 0), pages - 1);
  const shown = matching.slice(page * PAGE, (page + 1) * PAGE);
  return { rows: shown, matching: matching.length, total: rows.length, page, pages,
           first: shown.length ? page * PAGE + 1 : 0, last: page * PAGE + shown.length };
}

const count = (n) => n.toLocaleString("en-US");

export function says(shown) {
  if (!shown.matching) return `No recording matches these filters; ${count(shown.total)} recordings in the list.`;
  return `Rows ${count(shown.first)} to ${count(shown.last)} of ${count(shown.matching)} that match; ` +
         `${count(shown.total)} recordings in the list.`;
}

// ---- opening a row ---------------------------------------------------------------------------------------------
// Where the files of a row are at an address that serves recordings (relative to the page).
export function addresses(row) {
  const name = `${encodeURIComponent(row.cohort)}/${encodeURIComponent(row.file)}`;
  return { signal: `./recordings/${name}`, annotation: row.annotation_file ? `./annotations/${name}` : null };
}

// Why a signal file is not the recording of a row (5.6); null when it is. `facts` is what the engine reads in the
// file: the cohort, the person, the session and the breathing channel it would choose. The file's name is not
// compared: a copy may have been renamed, and the same name exists in several cohorts.
export function notThatRecording(row, facts) {
  const where = `${row.cohort}, subject ${row.subject_id}, session ${row.session}`;
  if (facts.cohort && facts.cohort !== row.cohort) {
    return `This file is a recording of ${facts.cohort}; the row chosen is ${where}.`;
  }
  const unsaid = (what) => `This file does not say which ${what} it is from, so it cannot be checked against the ` +
                           `row chosen (${where}). If it is the right one, load it with “Signal file…”.`;
  if (!facts.cohort) return unsaid("cohort");
  if (facts.subject_id == null || facts.subject_id === "") return unsaid("person");
  if (facts.session == null || facts.session === "") return unsaid("session");
  if (String(facts.subject_id) !== row.subject_id) {
    return `This file is the recording of subject ${facts.subject_id}; the row chosen is ${where}.`;
  }
  if (String(facts.session) !== row.session) {
    return `This file is session ${facts.session} of that person; the row chosen is ${where}.`;
  }
  if (row.channel && facts.default_channel !== row.channel) {
    return `This file is another file of that session: its breathing channel is ` +
           `${facts.default_channel || "none the pipeline reads"}, the row's is ${row.channel} (${row.file}).`;
  }
  return null;
}

// What the page says when the list was scored with other files than the app carries (1.5); null when they are the
// same. `madeFrom.assets` gives the sha256 of each exported file the figures were computed with; `files` is the
// build record's table (name -> { sha256 }).
export function otherClassifier(madeFrom, files) {
  const differ = Object.keys(madeFrom.assets || {}).filter((name) => {
    const here = files && files["assets/" + name];
    return !here || here.sha256 !== madeFrom.assets[name];
  });
  if (!differ.length) return null;
  return `The figures of this list were computed on ${madeFrom.date} with another version of the classifier's ` +
         `files than this page carries (${differ.sort().join(", ")}): a recording opened here may give other ` +
         "figures than its row.";
}
