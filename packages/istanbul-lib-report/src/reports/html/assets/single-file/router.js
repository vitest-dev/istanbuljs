// Renders the views of a single-file html report. Each view is a gzipped,
// base64 encoded <script> at the end of the document, decoded only when opened
// so that the browser never holds more than one view as DOM.
const view = document.getElementById("view");
const pendingAttribute = "singleFilePending";

// the route of the view in #view, null until a view is mounted
let shownRoute = null;
let unmountView = () => {};
let latestNavigation = 0;

// Going back, forward or reloading restores the scroll position of the history entry, which
// the browser can't do: it would restore it before the view of the entry is rendered. For a
// reload, the positions are also kept in sessionStorage, where it is available.
const scrollPositions = new Map();
const scrollStoragePrefix = "istanbul-html-report-scroll:";
// the history entry of the view in #view
let shownEntry = null;

const documentParsed = new Promise((resolve) => {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", resolve, { once: true });
  } else {
    resolve();
  }
});

// `#/src/a.ts:L12` is line 12 of route `src/a.ts`, directories end in a slash
function parseHash() {
  const hash = location.hash.replace(/^#\/?/, "");
  // the line is taken off before decoding, as routes encode the `:` of file names
  const line = /^(.*):L(\d+)$/.exec(hash);
  let route = line ? line[1] : hash;

  try {
    route = decodeURIComponent(route);
  } catch {
    // a malformed escape can't match a view, so it reports as not found
  }

  return { route, line: line ? line[2] : null };
}

// While the document loads, a tag can be missing or still receiving its content. It is
// complete once the parser has added the node after it.
async function findViewTag(route) {
  const id = `view:${route}`;
  const tag = document.getElementById(id);

  if (tag?.nextSibling) {
    return tag;
  }

  await documentParsed;

  return document.getElementById(id);
}

function saveScroll() {
  if (shownEntry === null) {
    return;
  }

  scrollPositions.set(shownEntry, window.scrollY);

  try {
    sessionStorage.setItem(scrollStoragePrefix + shownEntry, String(window.scrollY));
  } catch {
    // storage may be unavailable, e.g. in a sandboxed iframe
  }
}

function readSavedScroll(entry) {
  if (scrollPositions.has(entry)) {
    return scrollPositions.get(entry);
  }

  try {
    const saved = sessionStorage.getItem(scrollStoragePrefix + entry);

    return saved === null ? null : Number(saved);
  } catch {
    return null;
  }
}

// Saves the scroll position of the shown view, returns the history entry being entered and its
// saved scroll position, null for a new entry
function enterHistoryEntry() {
  // WebKit resets it for each new entry
  history.scrollRestoration = "manual";
  saveScroll();

  let entry = history.state?.singleFileEntry;

  if (!entry) {
    entry = `${Date.now()}-${Math.random()}`;
    history.replaceState({ ...history.state, singleFileEntry: entry }, "");
  }

  return { entry, savedScroll: readSavedScroll(entry) };
}

async function decodeView(tag) {
  const bytes = Uint8Array.from(atob(tag.textContent), (char) => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));

  return new Response(stream).text();
}

function mountView() {
  const removeSorting = addSorting(view);
  const removeBlockNavigation = addBlockNavigation(view);
  const removeTooltips = addTooltips(view);

  prettyPrint();

  unmountView = () => {
    removeSorting();
    removeBlockNavigation();
    removeTooltips();
  };
}

function replaceView(html, title) {
  unmountView();
  view.innerHTML = html;
  document.title = title;
  mountView();
}

// `savedScroll` is the position of a history entry that is shown again
function scrollView(line, savedScroll) {
  if (savedScroll !== null) {
    window.scrollTo(0, savedScroll);
  } else if (line) {
    view.querySelector(`a[name="L${line}"]`)?.scrollIntoView({ block: "center" });
  } else {
    window.scrollTo(0, 0);
  }
}

function showMessage(text) {
  const message = document.createElement("p");
  message.className = "pad1 single-file-message";
  message.textContent = text;
  view.prepend(message);
}

function reveal() {
  delete document.documentElement.dataset[pendingAttribute];
}

async function showRoute(route, line, target, navigation) {
  const tag = await findViewTag(route);

  if (navigation !== latestNavigation) {
    return;
  }

  if (!tag) {
    if (route !== "") {
      await showRoute("", null, { entry: target.entry, savedScroll: null }, navigation);

      if (navigation === latestNavigation) {
        showMessage(`File not found in this report: ${route}`);
      }
    }

    return;
  }

  const html = await decodeView(tag);

  if (navigation !== latestNavigation) {
    return;
  }

  replaceView(html, tag.dataset.title);
  shownRoute = route;
  shownEntry = target.entry;
  scrollView(line, target.savedScroll);
}

async function navigate() {
  const navigation = ++latestNavigation;
  const { route, line } = parseHash();
  const target = enterHistoryEntry();

  if (route === shownRoute) {
    view.querySelector(".single-file-message")?.remove();
    shownEntry = target.entry;

    // the view stays where it is when only a line is removed from the hash
    if (line || target.savedScroll !== null) {
      scrollView(line, target.savedScroll);
    }
    reveal();

    return;
  }

  try {
    if (typeof DecompressionStream !== "function") {
      throw new Error("this browser can't decompress the report, please update it");
    }

    await showRoute(route, line, target, navigation);
  } catch (error) {
    if (navigation === latestNavigation) {
      unmountView();
      unmountView = () => {};
      // the view no longer matches any route, so the next navigation always renders
      shownRoute = null;
      shownEntry = target.entry;
      view.innerHTML = "";
      showMessage(`Failed to show ${route || "the report"}: ${error.message}`);
    }
  }

  if (navigation === latestNavigation) {
    reveal();
  }
}

window.addEventListener("hashchange", navigate);
window.addEventListener("pagehide", saveScroll);

if (parseHash().route === "") {
  // the root view is already in the document
  mountView();
  shownRoute = "";
}

navigate();
