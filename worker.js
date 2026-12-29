// See topics/481_SIGNAL_VIEWER/481_SPECS_SIGNAL_VIEWER.md (criteria 5.1, 5.2, 5.3)
// The worker that runs the engine: the project's Python under Pyodide, off the display thread. Everything it
// fetches comes from the folder the page was served from; a recording given by the page is read in place, never
// sent anywhere.
//
// Messages from the page: {id, cmd, args, file}. Answers: {id, ok: true, result} or {id, ok: false, error}.
// Typed arrays in a result are transferred, not copied. While booting it posts {event: "boot", stage, seconds}.
import { loadPyodide } from "./pyodide/pyodide.mjs";
import { sampenCount } from "./sampen.js";

const ASSETS = ["model_60s.json", "shape.json", "build_config.json", "fitted_people.json"];
const here = (rel) => new URL(rel, self.location.href).href;
let pyodide = null;
let bridge = null;
let readInPlace = true;      // false when the browser cannot mount a file: it is then copied into memory
let build = "unknown";       // the commit the served folder was built from (build.json), written in a file saved

function note(stage, started) {
  self.postMessage({ event: "boot", stage, seconds: (performance.now() - started) / 1000 });
}

async function boot() {
  const started = performance.now();
  pyodide = await loadPyodide({ indexURL: here("./pyodide/") });
  note("runtime", started);
  await pyodide.loadPackage(["numpy", "scipy", "h5py"]);
  note("packages", started);
  const zip = await (await fetch(here("./engine.zip"))).arrayBuffer();
  pyodide.FS.mkdirTree("/engine");
  pyodide.unpackArchive(zip, "zip", { extractDir: "/engine" });
  pyodide.FS.mkdirTree("/assets");
  for (const name of ASSETS) {
    pyodide.FS.writeFile("/assets/" + name, await (await fetch(here("./assets/" + name))).text());
  }
  pyodide.globals.set("js_count", sampenCount);
  pyodide.runPython('import sys\nsys.path.insert(0, "/engine")\nimport bridge\nBRIDGE = bridge.Bridge("/assets", js_count)');
  bridge = pyodide.globals.get("BRIDGE");
  note("engine", started);
  try {
    const record = await (await fetch(here("./build.json"))).json();
    if (record && record.commit) build = String(record.commit);
  } catch (e) { /* a folder served without its record: a file saved says "unknown" */ }
  const about = bridge.about();
  return { about, build, pyodide: pyodide.version, seconds: (performance.now() - started) / 1000 };
}

// A file of the user's computer made readable by Python at a path, without loading it: WORKERFS reads the parts
// h5py asks for. Each file gets a folder of its own; `open` lets go of the previous file of the same kind only
// when the engine has accepted the new one, so a refused file does not take the loaded recording away.
const COPY_LIMIT = 600e6;    // bytes: above this a file that cannot be read in place is refused, not copied
const mounted = { signal: null, annotation: null };
let mounts = 0;

async function mount(file) {
  const dir = "/work/f" + (++mounts);
  pyodide.FS.mkdirTree(dir);
  if (readInPlace && pyodide.FS.filesystems.WORKERFS) {
    try {
      pyodide.FS.mount(pyodide.FS.filesystems.WORKERFS, { files: [file] }, dir);
      return { dir, path: dir + "/" + file.name, inPlace: true };
    } catch (e) {
      readInPlace = false;
    }
  }
  readInPlace = false;
  if (file.size > COPY_LIMIT) {
    throw new Error(`This browser cannot read a file in place, and the file (${Math.round(file.size / 1e6)} MB) is ` +
                    "too large to be copied into memory.");
  }
  pyodide.FS.writeFile(dir + "/" + file.name, new Uint8Array(await file.arrayBuffer()));
  return { dir, path: dir + "/" + file.name, inPlace: false };
}

function release(place) {
  if (!place) return;
  try {
    if (place.inPlace) pyodide.FS.unmount(place.dir); else pyodide.FS.unlink(place.path);
    pyodide.FS.rmdir(place.dir);
  } catch (e) { /* already gone */ }
}

async function open(kind, file) {
  const place = await mount(file);
  let result;
  try {
    result = kind === "signal" ? bridge.open_signal(place.path) : bridge.open_annotation(place.path);
  } catch (error) {
    release(place);
    throw error;
  }
  if (result && result.error) {
    release(place);
    return result;
  }
  release(mounted[kind]);
  mounted[kind] = place;
  if (kind === "signal") {           // a new recording: the engine has forgotten the annotation file
    release(mounted.annotation);
    mounted.annotation = null;
  }
  return result;
}

// The typed arrays of a result, each on its own buffer, so that they can be handed over without a copy.
function transferables(value, found = []) {
  if (ArrayBuffer.isView(value)) {
    found.push(value.buffer);
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = detach(value[i], found);
  } else if (value && typeof value === "object") {
    for (const key of Object.keys(value)) value[key] = detach(value[key], found);
  }
  return found;
}

function detach(value, found) {
  if (ArrayBuffer.isView(value)) {
    const own = value.byteLength === value.buffer.byteLength ? value : value.slice();
    found.push(own.buffer);
    return own;
  }
  transferables(value, found);
  return value;
}

// The file "Save results" makes (482): written by the engine in the runtime's memory, read back as bytes for the
// page — which hands them to the browser as a download — and removed. The files the user gave are not written to.
function save(args) {
  const path = "/saved/results.h5";
  pyodide.FS.mkdirTree("/saved");
  let result;
  try {
    result = bridge.export(path, args.threshold, args.review || null, build, args.annotation || null);
    if (result && !result.error) result.bytes = pyodide.FS.readFile(path);
  } finally {
    try { pyodide.FS.unlink(path); } catch (e) { /* nothing was written */ }
  }
  return result;
}

async function run(cmd, args, file) {
  switch (cmd) {
    case "open_signal": return open("signal", file);
    case "open_annotation": return open("annotation", file);
    case "signal_facts": {             // what a file says of itself, without opening it as the recording (484, 5.6)
      const place = await mount(file);
      try { return bridge.signal_facts(place.path); } finally { release(place); }
    }
    case "close_annotation": {
      const result = bridge.close_annotation();
      release(mounted.annotation);
      mounted.annotation = null;
      return result;
    }
    case "select_channel": return bridge.select_channel(args.name);
    case "show_channel": return bridge.show_channel(args.name);
    case "set_cohort": return bridge.set_cohort(args.cohort || null);
    case "score_next": return bridge.score_next(args.count || 1);
    case "scores": return bridge.scores();
    case "summary": return bridge.summary(args.threshold, args.lane || null);
    case "lane": return bridge.lane(args.name);
    case "review_lanes": return bridge.review_lanes();
    case "stretches": return bridge.stretches(args.lane, args.threshold, args.seed == null ? null : args.seed);
    case "consensus_lane": return bridge.consensus_lane(args.lane, args.threshold, args.answers);
    case "decision_lane": return bridge.decision_lane(args.threshold);
    case "annotate_state": return bridge.annotate_state();
    case "annotation_lane": return bridge.annotation_lane(args.threshold, args.operations || [], args.start || null);
    case "export": return save(args);
    case "memory": return { wasm_bytes: pyodide._module.HEAP8.length, read_in_place: readInPlace };
    default: throw new Error("unknown command " + cmd);
  }
}

const ready = boot();

self.onmessage = async (message) => {
  const { id, cmd, args, file } = message.data;
  try {
    const booted = await ready;
    let result = cmd === "boot" ? booted : await run(cmd, args || {}, file);
    if (result && typeof result === "object" && !ArrayBuffer.isView(result)) {
      const wrapper = { value: result };
      const buffers = transferables(wrapper);
      self.postMessage({ id, ok: true, result: wrapper.value }, [...new Set(buffers)]);
    } else {
      self.postMessage({ id, ok: true, result });
    }
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error && error.message ? error.message : error) });
  }
};
