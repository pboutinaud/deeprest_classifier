// See topics/485_SIGNAL_VIEWER_FILE_SERVER/485_SPECS_SIGNAL_VIEWER_FILE_SERVER.md (criteria 3.2 to 3.8)
// The lab file server as the page knows it: whether this browser can ask it, the browser's consent, the one
// request that says it is there, the sentence for each outcome, and the fetch of a file. Plain rules: nothing here
// touches the page or the engine. The server's address comes from the build (`build.json`, `lab_server`); it is a
// machine of the lab, reached on the lab network or through its VPN (`scripts/signal_viewer/file_server.py`).
//
// Every request is a GET without a body, marked as going to a local address (what makes Chrome accept a plain-http
// lab machine from a public page, once the user has given the site its "local network" consent), sent without
// cookies, never kept by the browser, and given up when nothing comes for 5 s.

export const TIMEOUT_MS = 5000;
export const MARK = "X-Signal-Viewer-Content";      // the server's header: "reduced" or "whole"

// What the page knows of the lab server:
//   none         the build names no lab server
//   unsupported  this browser does not let a public page ask a machine of the lab: nothing is sent
//   unasked      the browser's consent is still to be asked: nothing was sent, a control offers to ask
//   asking       the request is on its way
//   refused      the browser refused (the consent was not given)
//   silent       no answer in time, or an answer that is not the lab file server's (`why`)
//   connected    the server answered: recordings come from it
export const STATES = ["none", "unsupported", "unasked", "asking", "refused", "silent", "connected"];

// The browser the page runs in. `secure`: the page is served over https; `marks`: requests can be marked as local.
export function here() {
  return {
    secure: globalThis.location ? globalThis.location.protocol === "https:" : false,
    marks: typeof Request !== "undefined" && "targetAddressSpace" in Request.prototype,
    permissions: globalThis.navigator ? globalThis.navigator.permissions : undefined,
    fetch: (...args) => globalThis.fetch(...args),
    File: globalThis.File,
    ms: TIMEOUT_MS,
  };
}

// Whether this browser can ask the lab server at all. A secure page may ask a plain-http address only where
// requests can be marked as local; elsewhere the browser refuses at once, so the page does not try.
export function allowedHere(origin, env = here()) {
  if (!origin) return false;
  return !(env.secure && origin.startsWith("http://") && !env.marks);
}

// The browser's consent for this site to reach the local network: "granted", "denied", "prompt" (to be asked), or
// "unknown" where the browser does not say.
export async function consent(permissions) {
  if (!permissions || typeof permissions.query !== "function") return "unknown";
  for (const name of ["local-network", "local-network-access"]) {
    try {
      const { state } = await permissions.query({ name });
      return ["granted", "denied", "prompt"].includes(state) ? state : "unknown";
    } catch (error) {
      // the browser does not know this name: the next one
    }
  }
  return "unknown";
}

// One GET to the lab server, and the reading of its answer by `read(answer, alive)`. It is given up when nothing
// comes for 5 s: before the answer starts, or between two pieces of its body (`alive` is called at each piece, so
// a large file through a slow link is not given up while it keeps coming). Throws an error whose `late` says
// whether the time ran out.
async function ask(address, env, read) {
  const stop = new AbortController();
  let timer = null, late = false, giveUp;
  const silence = new Promise((_, reject) => { giveUp = reject; });
  silence.catch(() => {});                           // the wait may end after the answer was read: nothing to say
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { late = true; stop.abort(); giveUp(new Error("no answer in time")); }, env.ms);
  };
  alive();
  try {
    const answer = await Promise.race([
      env.fetch(address, { cache: "no-store", credentials: "omit", targetAddressSpace: "local", signal: stop.signal }),
      silence]);
    alive();
    return await Promise.race([read(answer, alive), silence]);
  } catch (error) {
    throw Object.assign(new Error(error.message), { late });
  } finally {
    clearTimeout(timer);
  }
}

// The whole body of an answer, piece by piece where the browser gives pieces.
async function bodyOf(answer, alive) {
  if (!answer.body || typeof answer.body.getReader !== "function") return answer.blob();
  const reader = answer.body.getReader(), pieces = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(pieces);
    pieces.push(value);
    alive();
  }
}

// Ask the server whether it is there (`serving.json`). This is the request that makes the browser put its
// question when the consent is still to be given: the page calls it on the user's click only, or when the consent
// was already given.
export async function connect(origin, env = here()) {
  let told;
  try {
    told = await ask(origin + "/serving.json", env, async (answer) => {
      if (!answer.ok) return null;
      try {
        return await answer.json();
      } catch (error) {
        if (error.name === "SyntaxError") return null;     // an answer that is not JSON
        throw error;
      }
    });
  } catch (error) {
    return unanswered(origin, env);
  }
  if (!told || told.recordings !== true) return { state: "silent", origin, why: "not the lab file server" };
  return { state: "connected", origin, reduced: told.reduced === true, list: told.list || null };
}

// A request got no answer: the browser refused it (the consent now reads `denied`), or nothing answered.
export async function unanswered(origin, env = here()) {
  if ((await consent(env.permissions)) === "denied") return { state: "refused", origin };
  return { state: "silent", origin, why: "no answer" };
}

// What the page can say when the list opens, asking the server only if the consent was already given; `asking`
// is called just before the server is asked.
export async function look(origin, env = here(), asking = () => {}) {
  if (!origin) return { state: "none", origin: null };
  if (!allowedHere(origin, env)) return { state: "unsupported", origin };
  const given = await consent(env.permissions);
  if (given === "denied") return { state: "refused", origin };
  if (given !== "granted") return { state: "unasked", origin };
  asking();
  return connect(origin, env);
}

// Where recordings come from, in one line (3.3).
export function says(lab) {
  const own = "Recordings come from your own copy of the data: ", at = `the lab server (${lab.origin})`;
  switch (lab.state) {
    case "connected":
      return `Recordings come from ${at}` + (lab.reduced ? ", reduced to the breathing channel the pipeline reads." : ".");
    case "asking":
      return `Asking ${at}…`;
    case "unasked":
      return own + `${at} has not been asked yet. It answers on the lab network and through its VPN.`;
    case "refused":
      return own + "the browser did not allow this page to ask the lab server. To allow it, change the site's " +
             "permission for the local network in the browser, then reload the page.";
    case "silent":
      return own + (lab.why === "not the lab file server"
        ? `what answered at ${lab.origin} is not the lab file server.`
        : `${at} did not answer within ${TIMEOUT_MS / 1000} s — the VPN is off, or the server is not running.`);
    case "unsupported":
      return own + "this browser does not let a public page ask a machine of the lab. Chrome does, on the lab " +
             "network or through its VPN.";
    default:
      return "";
  }
}

// The label of the control that asks the server, when there is something to click.
export function control(lab) {
  if (lab.state === "unasked") return "Connect to the lab server";
  if (lab.state === "silent") return "Try the lab server again";
  return null;
}

// The addresses of a row's files on the lab server.
export function addresses(origin, row) {
  const tail = `/${encodeURIComponent(row.cohort)}/${encodeURIComponent(row.file)}`;
  return { signal: `${origin}/recordings${tail}`, annotation: row.annotation_file ? `${origin}/annotations${tail}` : null };
}

// One file from the lab server, under the name the list gives it. `reduced`: the server says the file holds the
// breathing channel alone. Throws with the reason; `status` is the server's answer when it gave one.
export async function fetchFile(address, name, env = here()) {
  let got;
  try {
    got = await ask(address, env, async (answer, alive) => (answer.ok
      ? { blob: await bodyOf(answer, alive), reduced: answer.headers.get(MARK) === "reduced" }
      : { status: answer.status }));
  } catch (error) {
    throw new Error("the lab server did not answer" + (error.late ? ` within ${TIMEOUT_MS / 1000} s` : ""));
  }
  if (got.status !== undefined) throw Object.assign(new Error(`the lab server answered ${got.status}`), { status: got.status });
  return { file: new env.File([got.blob], name), reduced: got.reduced };
}
