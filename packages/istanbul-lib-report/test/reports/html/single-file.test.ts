import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { createCoverageMap } from "@vitest/istanbul-lib-coverage";
import { describe, expect, it, onTestFinished } from "vitest";

import Context from "../../../src/context";
import HtmlSpaReport from "../../../src/reports/html-spa/index";
import type { HtmlSpaOptions } from "../../../src/reports/html-spa/index";
import HtmlReport from "../../../src/reports/html/index";
import {
  renderSingleFileReport,
  singleFileCoverage,
  SOURCES,
  writeSingleFileReport,
} from "./single-file-fixture";

interface ViewTag {
  id: string;
  title: string;
  html: string;
}

function unescapeAttribute(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function viewTags(report: string): ViewTag[] {
  const tags = report.matchAll(
    /<script type="application\/gzip\+base64" id="([^"]*)" data-title="([^"]*)">([^<]*)<\/script>/g,
  );

  return [...tags].map(([, id, title, content]) => ({
    id: unescapeAttribute(id),
    title: unescapeAttribute(title),
    html: gunzipSync(Buffer.from(content, "base64")).toString("utf8"),
  }));
}

function view(report: string, id: string): string {
  const tag = viewTags(report).find((tag) => tag.id === id);
  expect(tag, `view tag ${id}`).toBeDefined();
  return tag!.html;
}

describe("html report singleFile option", () => {
  it("writes only index.html", () => {
    const dir = writeSingleFileReport();
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));

    expect(fs.readdirSync(dir, { recursive: true })).toEqual(["index.html"]);
  });

  it("writes a view tag for each directory and file", () => {
    const tags = viewTags(renderSingleFileReport());

    expect(tags.map(({ id, title }) => [id, title])).toEqual([
      ["view:", "Code coverage report for All files"],
      ["view:project/", "Code coverage report for project"],
      ["view:project/top file #1 %.js", "Code coverage report for project/top file #1 %.js"],
      ["view:project/src/", "Code coverage report for project/src"],
      ["view:project/src/covered.js", "Code coverage report for project/src/covered.js"],
      ["view:project/src/nested/", "Code coverage report for project/src/nested"],
      [
        "view:project/src/nested/uncovered.js",
        "Code coverage report for project/src/nested/uncovered.js",
      ],
    ]);
  });

  it("renders the root view in the document, before the view tags", () => {
    const report = renderSingleFileReport();
    const viewStart = report.indexOf('<div id="view">');
    const firstTag = report.indexOf('<script type="application/gzip+base64"');

    expect(viewStart).toBeGreaterThan(-1);
    expect(viewStart).toBeLessThan(firstTag);
    expect(report.slice(viewStart, firstTag)).toContain(view(report, "view:"));
  });

  it("links the views with hash routes", () => {
    const report = renderSingleFileReport();

    const hrefs = (id: string) =>
      [...view(report, id).matchAll(/href=['"]([^'"]*)['"]/g)].map(([, href]) => href);

    expect(hrefs("view:")).toEqual(["#/project/", "#/project/src/", "#/project/src/nested/"]);
    expect(hrefs("view:project/")).toEqual(["#/", "#/project/top%20file%20%231%20%25.js"]);
    expect(hrefs("view:project/src/nested/uncovered.js").slice(0, 4)).toEqual([
      "#/",
      "#/project/src/nested/",
      "#/project/src/nested/uncovered.js:L1",
      "#/project/src/nested/uncovered.js:L2",
    ]);
  });

  it("shows the source and the annotations in file views", () => {
    const file = view(renderSingleFileReport(), "view:project/src/nested/uncovered.js");

    expect(file).toContain('<pre class="prettyprint lang-js">');
    expect(file).toContain("export function");
    expect(file).toContain('class="fstat-no"');
    expect(file).toContain('class="cstat-no"');
    expect(file).toContain("<a name='L84'></a>");
  });

  it("shows MC/DC in the views", () => {
    const report = renderSingleFileReport();

    expect(view(report, "view:")).toContain('<th data-col="mcdc"');
    expect(view(report, "view:project/src/nested/uncovered.js")).toContain('class="cmcdc-no"');
  });

  it("inlines the styles, scripts and images", () => {
    const report = renderSingleFileReport();
    const outside = report.replace(
      /<script type="application\/gzip\+base64"[^>]*>[^<]*<\/script>/g,
      "",
    );

    expect(outside).not.toMatch(/<script[^>]+src=/);
    expect(outside).not.toMatch(/<link[^>]+rel="stylesheet"/);
    expect(outside).not.toMatch(/url\((?!data:)/);
    expect(outside).toMatch(
      /<link rel="shortcut icon" type="image\/png" href="data:image\/png;base64,/,
    );
    expect(outside).toContain("url(data:font/woff2;base64,");
    expect(outside).toContain("function addSorting(");
    expect(outside).toContain("function addBlockNavigation(");
    expect(outside).toContain("function addTooltips(");
    expect(outside).toContain("function initThemePicker(");
  });

  it("leaves out the theme picker with a fixed theme", () => {
    const report = renderSingleFileReport({ theme: "dark" });

    expect(report).toContain('<html lang="en" data-theme="dark">');
    expect(report).not.toContain("themeSelect");
    expect(report).not.toContain("function initThemePicker(");
  });

  it("starts the scripts from the last element of the body", () => {
    const report = renderSingleFileReport();
    const starter = report.lastIndexOf('<img hidden alt="" src="data:,"');

    expect(starter).toBeGreaterThan(report.lastIndexOf("</script>"));
    expect(report.slice(starter)).toMatch(
      /^<img [^>]*onerror="[^"]*this\.remove\(\);">\n<\/body>\n<\/html>\n$/,
    );
    expect(report.slice(starter)).not.toContain("dataset.theme");
    expect(renderSingleFileReport({ theme: "dark" })).toContain(
      "document.documentElement.dataset.theme = &quot;dark&quot;;",
    );
  });

  it("inlines each script whole, escaping what would end it early", () => {
    const report = renderSingleFileReport();
    const assets = path.resolve(import.meta.dirname, "../../../src/reports/html/assets");
    const names = [
      "theme.js",
      "vendor/prettify.js",
      "sorter.js",
      "block-navigation.js",
      "tooltip.js",
      "single-file/router.js",
    ];

    for (const name of names) {
      const source = fs.readFileSync(path.join(assets, name), "utf8");
      const escaped = source.replace(/<!--/g, "<\\!--").replace(/<\/script/gi, "<\\/script");

      expect(escaped, name).not.toMatch(/<!--|<\/script/i);
      expect(report.includes(`<script>\n${escaped}\n</script>`), name).toBe(true);
    }

    // prettify.js has a sequence that would end its script early
    const prettify = fs.readFileSync(path.join(assets, "vendor/prettify.js"), "utf8");
    expect(prettify).toMatch(/<!--|<\/script/i);
  });

  it("can't be combined with linkMapper", () => {
    const linkMapper = {
      getPath: () => "",
      relativePath: () => "",
      assetPath: () => "",
    };

    expect(() => new HtmlReport({ singleFile: true, linkMapper })).toThrow(
      "The `singleFile` and `linkMapper` html options can't be combined",
    );
  });

  it("starts the scripts of the multi-file report from a file, with functions they define", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-multi-file-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));

    const coverage = singleFileCoverage();
    const context = new Context({
      dir,
      coverageMap: createCoverageMap({
        "/project/src/covered.js": coverage["/project/src/covered.js"],
      }),
      sourceFinder: (filePath) => SOURCES[filePath],
    });
    new HtmlReport({}).execute(context);

    const page = fs.readFileSync(path.join(dir, "covered.js.html"), "utf8");
    const sources = [...page.matchAll(/<script src="([^"]+)"><\/script>/g)].map(([, src]) => src);
    // a Content Security Policy like `script-src 'self'` allows all of them
    expect(page).not.toMatch(/<script>/);
    expect(sources.at(-1)).toBe("init.js");

    const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
    const definitions = sources.slice(0, -1).map(read).join("\n");
    const calls = [...read("init.js").matchAll(/^[^/\n]*?\b(\w+)\(\)/gm)].map(([, name]) => name);

    expect(calls).toEqual(["addTooltips", "addBlockNavigation", "prettyPrint", "addSorting"]);
    for (const name of calls) {
      expect(definitions, name).toMatch(new RegExp(`function ${name}\\(|window\\.${name} =`));
    }
  });

  it("is ignored by html-spa", () => {
    const report = new HtmlSpaReport({ singleFile: true } as HtmlSpaOptions);

    expect(report.htmlReport.singleFile).toBe(false);
  });
});
