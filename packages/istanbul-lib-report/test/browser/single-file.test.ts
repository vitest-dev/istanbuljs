import { describe, expect, it, onTestFinished } from "vitest";
import { commands } from "vitest/browser";

import type { HtmlOptions } from "../../src/reports/html/index";

const reportTitle = (entity: string) => `Code coverage report for ${entity}`;

function createFrame(src: string): Promise<Window> {
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "width: 1000px; height: 600px";
  iframe.src = src;
  document.body.append(iframe);
  onTestFinished(() => iframe.remove());

  return new Promise((resolve) => {
    iframe.addEventListener("load", () => resolve(iframe.contentWindow!), { once: true });
  });
}

function blobUrl(html: string): string {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  onTestFinished(() => URL.revokeObjectURL(url));
  return url;
}

/** opens the report as a page of its own, at `hash` */
async function openReport(hash = ""): Promise<Window> {
  const report = await commands.renderSingleFileReport();
  return createFrame(blobUrl(report) + hash);
}

/**
 * inserts the report with `innerHTML`, like the HTML viewer of GitHub's pull request artifacts,
 * under its Content Security Policy. The viewer has a script of its own, which counts its runs.
 */
async function insertReport(options?: HtmlOptions): Promise<Window> {
  const report = await commands.renderSingleFileReport(options);
  const frame = await createFrame(
    blobUrl(`<!doctype html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">
  <script>window.viewerRuns = (window.viewerRuns ?? 0) + 1;</script>
</head>
<body></body>
</html>`),
  );

  frame.document.body.innerHTML = report;
  frame.document.dispatchEvent(new Event("DOMContentLoaded"));

  return frame;
}

function link(frame: Window, text: string): HTMLAnchorElement {
  const anchor = [...frame.document.querySelectorAll<HTMLAnchorElement>("#view a")].find(
    (a) => a.textContent.trim() === text,
  );
  expect(anchor, `link ${text}`).toBeDefined();
  return anchor!;
}

async function shows(frame: Window, entity: string): Promise<void> {
  await expect.poll(() => frame.document.title).toBe(reportTitle(entity));
}

// block-navigation.js reads the legacy `which`
const pressN = (frame: Window) =>
  frame.dispatchEvent(new KeyboardEvent("keydown", { key: "n", keyCode: 78, which: 78 }));

/** whether line `number` of the file view is in the viewport */
function showsLine(frame: Window, number: number): boolean {
  const anchor = frame.document.querySelector(`#view a[name="L${number}"]`);
  const top = anchor?.nextElementSibling?.getBoundingClientRect().top;
  return top !== undefined && top > 0 && top < frame.innerHeight;
}

/** holds back the next decompression of a view, until `release` is called */
function holdNextDecompression(frame: Window) {
  const globals = frame as Window & {
    DecompressionStream: typeof DecompressionStream;
    TransformStream: typeof TransformStream;
  };
  const Decompression = globals.DecompressionStream;
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let started = false;

  globals.DecompressionStream = function (format: CompressionFormat) {
    globals.DecompressionStream = Decompression;
    started = true;
    const stream = new Decompression(format);
    const hold = new globals.TransformStream({
      async transform(chunk, controller) {
        await released;
        controller.enqueue(chunk);
      },
    });
    return { writable: stream.writable, readable: stream.readable.pipeThrough(hold) };
  } as unknown as typeof DecompressionStream;

  return { started: () => started, release };
}

const query = (frame: Window, selector: string) => frame.document.querySelectorAll(selector);

describe("single-file html report", () => {
  it("shows the root view and runs the scripts once", async () => {
    const frame = await openReport();

    await shows(frame, "All files");
    expect(query(frame, "#view table.coverage-summary")).toHaveLength(1);
    // the starter of the scripts removed itself without running them again
    expect(query(frame, "img[onerror]")).toHaveLength(0);
    expect(query(frame, "#view .sorter")).toHaveLength(
      query(frame, "#view th:not([data-nosort])").length,
    );
    expect(frame.document.documentElement.dataset.singleFilePending).toBeUndefined();
  });

  it("navigates between the views, and back", async () => {
    const frame = await openReport();
    await shows(frame, "All files");

    link(frame, "project/src/nested").click();
    await shows(frame, "project/src/nested");
    expect(frame.location.hash).toBe("#/project/src/nested/");

    link(frame, "uncovered.js").click();
    await shows(frame, "project/src/nested/uncovered.js");
    await expect.poll(() => query(frame, "#view pre span.kwd").length).toBeGreaterThan(0);

    frame.history.back();
    await shows(frame, "project/src/nested");
    expect(query(frame, "#view pre")).toHaveLength(0);

    link(frame, "All files").click();
    await shows(frame, "All files");
  });

  it("decodes the routes of file names that need escaping", async () => {
    const frame = await openReport();
    await shows(frame, "All files");

    link(frame, "project").click();
    await shows(frame, "project");

    link(frame, "top file #1 %.js").click();
    await shows(frame, "project/top file #1 %.js");
  });

  it("opens a link to a line of a file", async () => {
    const frame = await openReport("#/project/src/nested/uncovered.js:L84");

    await shows(frame, "project/src/nested/uncovered.js");
    expect(frame.document.documentElement.dataset.singleFilePending).toBeUndefined();

    expect(showsLine(frame, 84)).toBe(true);
  });

  it("opens a link to a line that replaces a navigation before it", async () => {
    const frame = await openReport();
    await shows(frame, "All files");

    // both navigations see the second hash
    frame.location.hash = "#/project/";
    frame.location.hash = "#/project/src/nested/uncovered.js:L84";

    await shows(frame, "project/src/nested/uncovered.js");
    await expect.poll(() => showsLine(frame, 84)).toBe(true);
  });

  it("shows the root view with a message for an unknown route", async () => {
    const frame = await openReport("#/missing.js");

    await shows(frame, "All files");
    await expect
      .poll(() => frame.document.querySelector(".single-file-message")?.textContent)
      .toBe("File not found in this report: missing.js");
  });

  it("removes the message of an unknown route when leaving it", async () => {
    const frame = await openReport("#/missing.js");
    await expect.poll(() => query(frame, ".single-file-message")).toHaveLength(1);

    frame.location.hash = "#/";
    await expect.poll(() => query(frame, ".single-file-message")).toHaveLength(0);
    expect(query(frame, "#view .sorter").length).toBeGreaterThan(0);
  });

  it("reports a malformed route as not found", async () => {
    const frame = await openReport("#/%E0%A4%A");

    await expect
      .poll(() => frame.document.querySelector(".single-file-message")?.textContent)
      .toBe("File not found in this report: %E0%A4%A");
  });

  it("shows only the latest of overlapping navigations", async () => {
    const frame = await openReport();
    await shows(frame, "All files");

    const decompression = holdNextDecompression(frame);
    frame.location.hash = "#/project/src/nested/uncovered.js";
    await expect.poll(decompression.started).toBe(true);

    frame.location.hash = "#/project/";
    await shows(frame, "project");

    // the earlier navigation doesn't render after it
    decompression.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(frame.document.title).toBe(reportTitle("project"));
    expect(query(frame, "#view pre")).toHaveLength(0);
  });

  it("mounts the root view when going back to it before a linked view is shown", async () => {
    const frame = await openReport("#/project/src/nested/uncovered.js");

    // the linked view is still being decompressed
    frame.location.hash = "#/";
    // the title of the document is already the one of the root view
    await expect.poll(() => query(frame, "#view .sorter").length).toBeGreaterThan(0);
    expect(frame.document.title).toBe(reportTitle("All files"));
    expect(query(frame, "#view #fileSearch")).toHaveLength(1);
  });

  it("shows a message when a view can't be shown, and shows the next one", async () => {
    const frame = await openReport();
    await shows(frame, "All files");

    const frameGlobals = frame as Window & { DecompressionStream?: typeof DecompressionStream };
    const decompressionStream = frameGlobals.DecompressionStream;
    frameGlobals.DecompressionStream = undefined;
    frame.location.hash = "#/project/";
    await expect
      .poll(() => frame.document.querySelector(".single-file-message")?.textContent)
      .toBe("Failed to show project/: this browser can't decompress the report, please update it");
    expect(query(frame, "#view table")).toHaveLength(0);

    frameGlobals.DecompressionStream = decompressionStream;
    frame.location.hash = "#/";
    await expect.poll(() => query(frame, "#view .sorter").length).toBeGreaterThan(0);
    expect(query(frame, ".single-file-message")).toHaveLength(0);
  });

  it("restores the scroll position when going back and forward", async () => {
    const frame = await openReport("#/project/src/nested/uncovered.js");
    await shows(frame, "project/src/nested/uncovered.js");

    frame.scrollTo(0, 400);
    link(frame, "project/src/nested").click();
    await shows(frame, "project/src/nested");
    expect(frame.scrollY).toBe(0);

    frame.history.back();
    await shows(frame, "project/src/nested/uncovered.js");
    await expect.poll(() => frame.scrollY).toBe(400);

    // a link to a line, and back to the same view
    link(frame, "20").click();
    await expect.poll(() => frame.scrollY).not.toBe(400);
    frame.history.back();
    await expect.poll(() => frame.scrollY).toBe(400);
  });

  it("keeps the scroll position of a view when leaving it before the next one is shown", async () => {
    const frame = await openReport("#/project/src/nested/uncovered.js");
    await shows(frame, "project/src/nested/uncovered.js");

    frame.scrollTo(0, 400);
    link(frame, "All files").click();
    await shows(frame, "All files");

    // back to the file, and forward again before the file is shown
    const decompression = holdNextDecompression(frame);
    frame.history.back();
    await expect.poll(decompression.started).toBe(true);
    frame.history.forward();
    await expect.poll(() => frame.location.hash).toBe("#/");
    decompression.release();

    frame.history.back();
    await shows(frame, "project/src/nested/uncovered.js");
    await expect.poll(() => frame.scrollY).toBe(400);
  });

  it("restores the scroll position when reloading", async () => {
    const frame = await openReport("#/project/src/nested/uncovered.js");
    await shows(frame, "project/src/nested/uncovered.js");

    frame.scrollTo(0, 400);
    const iframe = frame.frameElement as HTMLIFrameElement;
    const reloaded = new Promise((resolve) =>
      iframe.addEventListener("load", resolve, { once: true }),
    );
    frame.location.reload();
    await reloaded;

    const page = iframe.contentWindow!;
    await shows(page, "project/src/nested/uncovered.js");
    await expect.poll(() => page.scrollY).toBe(400);
  });

  it("waits for a view tag that is still loading", async () => {
    const report = await commands.renderSingleFileReport();
    const frame = await createFrame(blobUrl("<!doctype html>"));
    const tag = report.indexOf('id="view:project/"');
    // in the middle of the content of the tag
    const loaded = report.indexOf(">", tag) + 20;

    frame.document.open();
    frame.document.write(report.slice(0, loaded));
    frame.location.hash = "#/project/";
    await new Promise((resolve) => setTimeout(resolve, 100));
    frame.document.write(report.slice(loaded));
    frame.document.close();

    await shows(frame, "project");
    expect(query(frame, ".single-file-message")).toHaveLength(0);
  });

  it("adds the tooltips and block navigation of each view and removes them with it", async () => {
    const frame = await openReport("#/project/src/nested/uncovered.js");
    await shows(frame, "project/src/nested/uncovered.js");

    expect(query(frame, "#coverage-tooltip")).toHaveLength(1);
    expect(query(frame, "#view [data-tooltip]").length).toBeGreaterThan(0);

    pressN(frame);
    const removed = [...query(frame, "#view .cstat-no, #view .fstat-no, #view .cmcdc-no")];
    const highlighted = () => removed.map((element) => element.classList.contains("highlighted"));
    expect(highlighted()).toEqual([true, ...removed.slice(1).map(() => false)]);

    link(frame, "project/src/nested").click();
    await shows(frame, "project/src/nested");
    expect(query(frame, "#coverage-tooltip")).toHaveLength(0);

    // the navigation of the removed view no longer runs
    pressN(frame);
    expect(query(frame, "#view .highlighted")).toHaveLength(1);
    expect(highlighted()).toEqual([true, ...removed.slice(1).map(() => false)]);

    link(frame, "uncovered.js").click();
    await shows(frame, "project/src/nested/uncovered.js");
    expect(query(frame, "#coverage-tooltip")).toHaveLength(1);
  });

  it("switches the theme from the theme picker", async () => {
    const frame = await openReport();
    await shows(frame, "All files");
    onTestFinished(() => frame.localStorage.removeItem("istanbul-html-report-theme"));

    const select = frame.document.querySelector<HTMLSelectElement>("#themeSelect")!;
    select.value = "legacy";
    select.dispatchEvent(new Event("change"));

    await expect.poll(() => frame.document.documentElement.dataset.theme).toBe("legacy");
  });

  it("runs the scripts when the report is inserted with innerHTML", async () => {
    const frame = await insertReport();

    await expect
      .poll(() => typeof (frame as Window & { addSorting?: unknown }).addSorting)
      .toBe("function");
    expect(query(frame, "img[onerror]")).toHaveLength(0);
    expect(query(frame, "#view .sorter")).toHaveLength(
      query(frame, "#view th:not([data-nosort])").length,
    );

    link(frame, "project/src/nested").click();
    await expect
      .poll(() => frame.document.querySelector("#view h1")?.textContent)
      .toBe("All files project/src/nested");

    link(frame, "uncovered.js").click();
    await expect.poll(() => query(frame, "#view pre span.kwd").length).toBeGreaterThan(0);
    expect(query(frame, "#coverage-tooltip")).toHaveLength(1);

    // the script of the page around the report ran only once
    expect((frame as Window & { viewerRuns?: number }).viewerRuns).toBe(1);
  });

  it("keeps a fixed theme when the report is inserted with innerHTML", async () => {
    const frame = await insertReport({ theme: "legacy" });

    await expect
      .poll(() => typeof (frame as Window & { addSorting?: unknown }).addSorting)
      .toBe("function");
    expect(frame.document.documentElement.dataset.theme).toBe("legacy");
  });
});
