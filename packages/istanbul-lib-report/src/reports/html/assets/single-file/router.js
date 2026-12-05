// Renders the views of a single-file html report. Each view is a gzipped,
// base64 encoded <script> at the end of the document, decoded only when opened
// so that the browser never holds more than one view as DOM.
const view = document.getElementById("view");
const pendingAttribute = "singleFilePending";

let shownRoute = "";
let unmountView = () => {};
let latestNavigation = 0;

const documentParsed = new Promise((resolve) => {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", resolve, { once: true });
  } else {
    resolve();
  }
});

// `#/src/a.ts:L12` is line 12 of route `src/a.ts`, directories end in a slash
function parseHash() {
  let hash = location.hash.replace(/^#\/?/, "");

  try {
    hash = decodeURIComponent(hash);
  } catch {
    // a malformed escape can't match a view, so it reports as not found
  }

  const line = /^(.*):L(\d+)$/.exec(hash);

  return line ? { route: line[1], line: line[2] } : { route: hash, line: null };
}

// The tag may still be downloading or parsing, and only then can it be missing
async function findViewTag(route) {
  const id = `view:${route}`;

  return document.getElementById(id) ?? (await documentParsed, document.getElementById(id));
}

async function decodeView(tag) {
  const bytes = Uint8Array.from(atob(tag.textContent), (char) => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));

  return new Response(stream).text();
}

function mountView() {
  const removeSorting = addSorting(view);
  const removeBlockNavigation = addBlockNavigation(view);

  prettyPrint();

  unmountView = () => {
    removeSorting();
    removeBlockNavigation();
  };
}

function replaceView(html, title) {
  unmountView();
  view.innerHTML = html;
  document.title = title;
  mountView();
}

function scrollToLine(line) {
  if (line) {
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

async function showRoute(route, line, navigation) {
  const tag = await findViewTag(route);

  if (navigation !== latestNavigation) {
    return;
  }

  if (!tag) {
    if (route !== "") {
      await showRoute("", null, navigation);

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
  scrollToLine(line);
}

async function navigate() {
  const navigation = ++latestNavigation;
  const { route, line } = parseHash();

  if (route === shownRoute) {
    view.querySelector(".single-file-message")?.remove();
    scrollToLine(line);
    reveal();

    return;
  }

  try {
    if (typeof DecompressionStream !== "function") {
      throw new Error("this browser can't decompress the report, please update it");
    }

    await showRoute(route, line, navigation);
  } catch (error) {
    if (navigation === latestNavigation) {
      unmountView();
      unmountView = () => {};
      // the view no longer matches any route, so the next navigation always renders
      shownRoute = null;
      view.innerHTML = "";
      showMessage(`Failed to show ${route || "the report"}: ${error.message}`);
    }
  }

  if (navigation === latestNavigation) {
    reveal();
  }
}

window.addEventListener("hashchange", navigate);

if (parseHash().route === "") {
  // the root view is already in the document
  mountView();
}

navigate();
