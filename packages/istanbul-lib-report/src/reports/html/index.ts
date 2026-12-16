/*
 Copyright 2012-2015, Yahoo Inc.
 Copyrights licensed under the New BSD License. See the accompanying LICENSE file for terms.
 */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import type { CoverageSummary, Totals } from "@vitest/istanbul-lib-coverage";

import * as html from "../../html-escape";
import type { Context, ContentWriter, FileWriter, ReportNode } from "../../index";
import ReportBase from "../../report-base";
import annotator from "./annotator";
import type { AnnotatedData } from "./annotator";

/** the four coverage metrics reported per node */
type MetricKey = "statements" | "branches" | "functions" | "lines";

/** the class of each metric of a summary row, `mcdc` when the row has MC/DC data */
type ReportClasses = Record<MetricKey, string> & { mcdc?: string };

/** maps report nodes to output paths, see the html report's `linkMapper` option */
export interface LinkMapper {
  getPath(node: ReportNode | string): string;
  relativePath(source: ReportNode | string, target: ReportNode | string): string;
  assetPath(node: ReportNode, name: string): string;
}

/** color themes of the html report, `legacy` being the classic istanbul colors */
export type HtmlTheme = "light" | "dark" | "legacy";

/** options accepted by {@link HtmlReport} */
export interface HtmlOptions {
  /** show extra logging while the report is generated */
  verbose?: boolean;
  /** maps report nodes to output paths */
  linkMapper?: LinkMapper;
  /** subdirectory (under the report dir) to write the report to */
  subdir?: string;
  /** skip nodes with no coverage */
  skipEmpty?: boolean;
  /**
   * fixes the report's theme and hides the theme picker; when unset, viewers
   * pick a theme in the report, which otherwise follows their light/dark
   * preference, or the page embedding the report, like Vitest UI
   */
  theme?: HtmlTheme;
  /**
   * writes the whole report to one self-contained `index.html`, which needs
   * JavaScript to navigate; can't be combined with `linkMapper`
   */
  singleFile?: boolean;
}

/** data threaded through the header/footer templates while rendering a page */
interface TemplateData {
  datetime: string;
  fixedTheme: HtmlTheme | undefined;
  entity: string;
  metrics: CoverageSummary;
  reportClass: string;
  pathHtml: string;
  base: { css: string };
  sorter: { js: string; image: string };
  blockNavigation: { js: string };
  tooltip: { js: string };
  init: { js: string };
  theme: { js: string };
  prettify: { js: string; css: string };
  favicon: string;
}

/** data for a single row of a summary page */
interface SummaryLineData {
  reportClasses: ReportClasses;
  metrics: CoverageSummary;
  file: string;
  output: string;
  /** whether the table has MC/DC columns */
  mcdc: boolean;
}

/** narrows a possibly-`"Unknown"` pct before handing it to `classForPercent` */
function classForPercent(context: Context, type: string, pct: Totals["pct"]): string {
  return context.classForPercent(type, typeof pct === "number" ? pct : NaN);
}

const themePickerTemplate = `
        <label class="theme-select quiet">
            Theme
            <select id="themeSelect" autocomplete="off">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
                <option value="legacy">Legacy</option>
            </select>
        </label>
`;

function htmlHead(details: TemplateData): string {
  return `
<head>
    <title>Code coverage report for ${html.escape(details.entity)}</title>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="${html.escape(details.prettify.css)}" />
    <link rel="stylesheet" href="${html.escape(details.base.css)}" />
    <link rel="shortcut icon" type="image/x-icon" href="${html.escape(details.favicon)}" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    ${details.fixedTheme ? "" : `<script src="${html.escape(details.theme.js)}"></script>`}
    <style type='text/css'>
        .coverage-summary .sorter {
            background-image: url(${html.escape(details.sorter.image)});
        }
    </style>
</head>
    `;
}

function headerTemplate(details: TemplateData): string {
  return `
<!doctype html>
<html ${htmlAttributes(details)}>
${htmlHead(details)}
<body>
<div class='wrapper'>
    ${viewHeaderTemplate(details, details.fixedTheme ? "" : themePickerTemplate)}
    `;
}

function htmlAttributes(details: TemplateData): string {
  const theme = details.fixedTheme;
  return `lang="en"${theme ? ` data-theme="${html.escape(theme)}"` : ""}`;
}

/** the part of a page that the single-file report swaps along with the page's table */
function viewHeaderTemplate(details: TemplateData, themePicker = ""): string {
  function metricsTemplate({ pct, covered, total }: Totals, kind: string): string {
    return `
            <div class='fl pad1y space-right2'>
                <span class="strong">${pct}% </span>
                <span class="quiet">${kind}</span>
                <span class='fraction'>${covered}/${total}</span>
            </div>
        `;
  }

  function skipTemplate(metrics: CoverageSummary): string {
    const statements = metrics.statements.skipped;
    const branches = metrics.branches.skipped;
    const functions = metrics.functions.skipped;
    const conditions = metrics.mcdc?.skipped ?? 0;

    const countLabel = (c: number, label: string, plural: string): string[] | string =>
      c === 0 ? [] : `${c} ${label}${c === 1 ? "" : plural}`;
    const skips = ([] as string[]).concat(
      countLabel(statements, "statement", "s"),
      countLabel(functions, "function", "s"),
      countLabel(branches, "branch", "es"),
      countLabel(conditions, "MC/DC condition", "s"),
    );

    if (skips.length === 0) {
      return "";
    }

    return `
            <div class='fl pad1y'>
                <span class="strong">${skips.join(", ")}</span>
                <span class="quiet">Ignored</span>  &nbsp;&nbsp;&nbsp;&nbsp;
            </div>
        `;
  }

  return `
    <div class='pad1'>
        ${themePicker}
        <h1>${details.pathHtml}</h1>
        <div class='clearfix'>
            ${metricsTemplate(details.metrics.statements, "Statements")}
            ${metricsTemplate(details.metrics.branches, "Branches")}
            ${metricsTemplate(details.metrics.functions, "Functions")}
            ${metricsTemplate(details.metrics.lines, "Lines")}${
              // without MC/DC data, the header is the same as before MC/DC
              details.metrics.mcdc
                ? `\n            ${metricsTemplate(details.metrics.mcdc, "MC/DC")}`
                : ""
            }
            ${skipTemplate(details.metrics)}
        </div>
        <p class="quiet">
            Press <em>n</em> or <em>j</em> to go to the next uncovered block, <em>b</em>, <em>p</em> or <em>k</em> for the previous block.
        </p>
        <template id="filterTemplate">
            <div class="quiet">
                Filter:
                <input type="search" id="fileSearch">
            </div>
        </template>
    </div>
    <div class='status-line ${details.reportClass}'></div>
    `;
}

/** the end of the page wrapper and the footer, shared by both report layouts */
function footerContent(details: TemplateData): string {
  return `
                <div class='push'></div><!-- for sticky footer -->
            </div><!-- /wrapper -->
            <div class='footer quiet pad2 space-top1 center small'>
                Code coverage generated by
                <a href="https://vitest.dev/" target="_blank" rel="noopener noreferrer">Vitest</a>
                at ${html.escape(details.datetime)}
            </div>
`;
}

function footerTemplate(details: TemplateData): string {
  return `${footerContent(details)}        <script src="${html.escape(details.prettify.js)}"></script>
        <script src="${html.escape(details.sorter.js)}"></script>
        <script src="${html.escape(details.blockNavigation.js)}"></script>
        <script src="${html.escape(details.tooltip.js)}"></script>
        <script src="${html.escape(details.init.js)}"></script>
    </body>
</html>
    `;
}

function detailTemplate(data: AnnotatedData, lineHref = (num: number) => `#L${num}`): string {
  const lineNumbers = new Array(data.maxLines).fill(undefined).map((_, i) => i + 1);
  const lineLink = (num: number) =>
    `<a name='L${num}'></a><a href='${html.escape(lineHref(num))}'>${num}</a>`;
  const lineCount = (line: { covered: string | null; hits: number | string }) =>
    `<span class="cline-any cline-${line.covered}">${line.hits}</span>`;

  /* This is rendered in a `<pre>`, need control of all whitespace. */
  return [
    "<tr>",
    `<td class="line-count quiet">${lineNumbers.map(lineLink).join("\n")}</td>`,
    `<td class="line-coverage quiet">${data.lineCoverage.map(lineCount).join("\n")}</td>`,
    `<td class="text"><pre class="prettyprint lang-js">${data.annotatedCode.join("\n")}</pre></td>`,
    "</tr>",
  ].join("");
}
const summaryTableHeader = (mcdc: boolean): string =>
  [
    '<div class="pad1">',
    '<table class="coverage-summary">',
    "<thead>",
    "<tr>",
    '   <th data-col="file" data-fmt="html" data-html="true" class="file">File</th>',
    '   <th data-col="pic" data-type="number" data-fmt="html" data-html="true" class="pic"></th>',
    '   <th data-col="statements" data-type="number" data-fmt="pct" class="pct">Statements</th>',
    '   <th data-col="statements_raw" data-type="number" data-fmt="html" class="abs"></th>',
    '   <th data-col="branches" data-type="number" data-fmt="pct" class="pct">Branches</th>',
    '   <th data-col="branches_raw" data-type="number" data-fmt="html" class="abs"></th>',
    '   <th data-col="functions" data-type="number" data-fmt="pct" class="pct">Functions</th>',
    '   <th data-col="functions_raw" data-type="number" data-fmt="html" class="abs"></th>',
    '   <th data-col="lines" data-type="number" data-fmt="pct" class="pct">Lines</th>',
    '   <th data-col="lines_raw" data-type="number" data-fmt="html" class="abs"></th>',
    ...(mcdc
      ? [
          '   <th data-col="mcdc" data-type="number" data-fmt="pct" class="pct">MC/DC</th>',
          '   <th data-col="mcdc_raw" data-type="number" data-fmt="html" class="abs"></th>',
        ]
      : []),
    "</tr>",
    "</thead>",
    "<tbody>",
  ].join("\n");

function summaryLineTemplate(details: SummaryLineData): string {
  const { reportClasses, metrics, file, output, mcdc } = details;
  const percentGraph = (pct: Totals["pct"]): string => {
    if (typeof pct !== "number" || !isFinite(pct)) {
      return "";
    }

    const cls = ["cover-fill"];
    if (pct === 100) {
      cls.push("cover-full");
    }

    pct = Math.floor(pct);
    return [
      `<div class="${cls.join(" ")}" style="width: ${pct}%"></div>`,
      `<div class="cover-empty" style="width: ${100 - pct}%"></div>`,
    ].join("");
  };
  const summaryType = (type: MetricKey | "mcdc", showGraph = false): string[] => {
    const info = metrics[type];
    const reportClass = reportClasses[type];
    if (!info) {
      // a file without MC/DC data, e.g. not instrumented with `mcdc`
      return [`<td data-value="" class="pct"></td>`, `<td data-value="" class="abs"></td>`];
    }
    const result = [
      `<td data-value="${info.pct}" class="pct ${reportClass}">${info.pct}%</td>`,
      `<td data-value="${info.total}" class="abs ${reportClass}">${info.covered}/${info.total}</td>`,
    ];
    if (showGraph) {
      result.unshift(
        `<td data-value="${info.pct}" class="pic ${reportClass}">`,
        `<div class="chart">${percentGraph(info.pct)}</div>`,
        `</td>`,
      );
    }

    return result;
  };

  return ([] as string[])
    .concat(
      "<tr>",
      `<td class="file ${
        reportClasses.statements
      }" data-value="${html.escape(file)}"><a href="${html.escape(
        output,
      )}">${html.escape(file)}</a></td>`,
      summaryType("statements", true),
      summaryType("branches"),
      summaryType("functions"),
      summaryType("lines"),
      mcdc ? summaryType("mcdc") : [],
      "</tr>\n",
    )
    .join("\n\t");
}

const summaryTableFooter = ["</tbody>", "</table>", "</div>"].join("\n");
const emptyClasses: Record<MetricKey, string> = {
  statements: "empty",
  lines: "empty",
  functions: "empty",
  branches: "empty",
};

const standardLinkMapper: LinkMapper = {
  getPath(node) {
    if (typeof node === "string") {
      return node;
    }
    let filePath = node.getQualifiedName();
    if (node.isSummary()) {
      if (filePath !== "") {
        filePath += "/index.html";
      } else {
        filePath = "index.html";
      }
    } else {
      filePath += ".html";
    }
    return filePath;
  },

  relativePath(source, target) {
    const targetPath = this.getPath(target);
    const sourcePath = path.dirname(this.getPath(source));
    return path.posix.relative(sourcePath, targetPath);
  },

  assetPath(node, name) {
    return this.relativePath(this.getPath(node), name);
  },
};

/** the route of a view in the single-file report, directories end in a slash */
function singleFileRoute(node: ReportNode): string {
  const name = node.getQualifiedName();
  return node.isSummary() && name !== "" ? `${name}/` : name;
}

/** links between the views of the single-file report, which are hash routes */
const singleFileLinkMapper: LinkMapper = {
  getPath(node) {
    const route = typeof node === "string" ? node : singleFileRoute(node);
    return `#/${route.split("/").map(encodeURIComponent).join("/")}`;
  },

  relativePath(_source, target) {
    return this.getPath(target);
  },

  assetPath(_node, name) {
    return name;
  },
};

const singleFileMimeTypes: Record<string, string> = {
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function readAsset(name: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, "assets", name), "utf8");
}

function assetDataUri(name: string): string {
  const content = fs.readFileSync(path.resolve(import.meta.dirname, "assets", name));
  const mimeType = singleFileMimeTypes[path.extname(name)];
  return `data:${mimeType};base64,${content.toString("base64")}`;
}

/** the inline stylesheet, whose `url()` references become data URIs */
function singleFileCss(): string {
  const css = [readAsset("vendor/prettify.css"), readAsset("base.css")]
    .join("\n")
    .replace(/url\(([\w.-]+\.(?:png|woff2))\)/g, (_, name: string) => `url(${assetDataUri(name)})`);

  return `/*\n${readAsset("readex-pro-license.txt")}\n*/\n${css}
.coverage-summary .sorter {
    background-image: url(${assetDataUri("sort-arrow-sprite.png")});
}
/* floats like the theme picker of the multi-file report, so the heading of the view wraps */
.single-file-theme {
    float: right;
    padding: 10px;
}
:root[data-single-file-pending] #view {
    visibility: hidden;
}
`;
}

/**
 * Starts the report's scripts where the report is inserted with `innerHTML`, which leaves its
 * `<script>` elements inert but still runs inline event handlers, like the HTML viewer of GitHub's
 * pull request artifacts. The scripts before it have already run when the page loads normally.
 * Only the scripts inserted with the report are started, not those of the page around it, and
 * the fixed theme on `<html>`, which `innerHTML` drops, is applied again.
 */
function singleFileScriptStarter(theme: HtmlTheme | undefined): string {
  return `
if (typeof addSorting !== "function") {
  ${theme ? `document.documentElement.dataset.theme = "${theme}";` : ""}
  for (const script of this.parentNode.querySelectorAll("script:not([type])")) {
    if (script.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING) {
      const copy = document.createElement("script");
      copy.textContent = script.textContent;
      script.replaceWith(copy);
    }
  }
}

this.remove();`;
}

/** a script's source, safe to place in an inline `<script>` */
function inlineScript(name: string): string {
  return `<script>\n${readAsset(name)
    .replace(/<!--/g, "<\\!--")
    .replace(/<\/script/gi, "<\\/script")}\n</script>`;
}

function singleFileHead(details: TemplateData): string {
  return `
<head>
    <title>Code coverage report for ${html.escape(details.entity)}</title>
    <meta charset="utf-8" />
    <style>${singleFileCss()}</style>
    <link rel="shortcut icon" type="image/png" href="${assetDataUri("favicon.png")}" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    ${details.fixedTheme ? "" : inlineScript("theme.js")}
    <script>
        /* hides the root view when opening a link to another view */
        if (location.hash.length > 2) {
            document.documentElement.dataset.singleFilePending = "";
        }
    </script>
</head>
    `;
}

function singleFileFooter(details: TemplateData): string {
  return `${footerContent(details)}        ${inlineScript("vendor/prettify.js")}
        ${inlineScript("sorter.js")}
        ${inlineScript("block-navigation.js")}
        ${inlineScript("tooltip.js")}
        ${inlineScript("single-file/router.js")}
    `;
}

function fixPct(metrics: CoverageSummary): CoverageSummary {
  (Object.keys(emptyClasses) as MetricKey[]).forEach((key) => {
    metrics[key].pct = 0;
  });
  // a file without statements can still have MC/DC conditions, e.g. `export default a && b`
  if (metrics.mcdc && metrics.mcdc.total === 0) {
    metrics.mcdc.pct = 0;
  }
  return metrics;
}

class HtmlReport extends ReportBase {
  declare verbose: boolean | undefined;
  declare linkMapper: LinkMapper;
  declare subdir: string;
  declare date: string;
  declare skipEmpty: boolean | undefined;
  declare theme: HtmlTheme | undefined;
  declare singleFile: boolean;
  declare singleFileWriter: ContentWriter | undefined;

  constructor(opts: HtmlOptions) {
    super();

    if (opts.singleFile && opts.linkMapper) {
      throw new Error("The `singleFile` and `linkMapper` html options can't be combined");
    }

    this.verbose = opts.verbose;
    this.singleFile = Boolean(opts.singleFile);
    this.linkMapper =
      opts.linkMapper || (this.singleFile ? singleFileLinkMapper : standardLinkMapper);
    this.subdir = opts.subdir || "";
    this.date = new Date().toISOString();
    this.skipEmpty = opts.skipEmpty;
    this.theme = ["light", "dark", "legacy"].includes(opts.theme!) ? opts.theme : undefined;
  }

  getBreadcrumbHtml(node: ReportNode): string {
    let parent = node.getParent();
    const nodePath: ReportNode[] = [];

    while (parent) {
      nodePath.push(parent);
      parent = parent.getParent();
    }

    const linkPath = nodePath.map((ancestor) => {
      const target = this.linkMapper.relativePath(node, ancestor);
      const name = ancestor.getRelativeName() || "All files";
      return '<a href="' + target + '">' + name + "</a>";
    });

    linkPath.reverse();
    return linkPath.length > 0 ? linkPath.join(" / ") + " " + node.getRelativeName() : "All files";
  }

  fillTemplate(node: ReportNode, templateData: TemplateData, context: Context): void {
    const linkMapper = this.linkMapper;
    const summary = node.getCoverageSummary()!;
    templateData.entity = node.getQualifiedName() || "All files";
    templateData.metrics = summary;
    templateData.reportClass = classForPercent(context, "statements", summary.statements.pct);
    templateData.pathHtml = this.getBreadcrumbHtml(node);
    templateData.base = {
      css: linkMapper.assetPath(node, "base.css"),
    };
    templateData.sorter = {
      js: linkMapper.assetPath(node, "sorter.js"),
      image: linkMapper.assetPath(node, "sort-arrow-sprite.png"),
    };
    templateData.blockNavigation = {
      js: linkMapper.assetPath(node, "block-navigation.js"),
    };
    templateData.tooltip = {
      js: linkMapper.assetPath(node, "tooltip.js"),
    };
    templateData.init = {
      js: linkMapper.assetPath(node, "init.js"),
    };
    templateData.theme = {
      js: linkMapper.assetPath(node, "theme.js"),
    };
    templateData.prettify = {
      js: linkMapper.assetPath(node, "prettify.js"),
      css: linkMapper.assetPath(node, "prettify.css"),
    };
    templateData.favicon = linkMapper.assetPath(node, "favicon.png");
  }

  getTemplateData(): TemplateData {
    return { datetime: this.date, fixedTheme: this.theme } as TemplateData;
  }

  getWriter(context: Context): FileWriter {
    if (!this.subdir) {
      return context.writer;
    }
    return context.writer.writerForDir(this.subdir);
  }

  onStart(root: ReportNode, context: Context): void {
    if (this.singleFile) {
      this.startSingleFile(root, context);
      return;
    }

    const assetHeaders: Record<string, string> = {
      ".js": "/* eslint-disable */\n",
    };

    [".", "vendor"].forEach((subdir) => {
      const writer = this.getWriter(context);
      const srcDir = path.resolve(import.meta.dirname, "assets", subdir);
      fs.readdirSync(srcDir).forEach((f) => {
        const resolvedSource = path.resolve(srcDir, f);
        const resolvedDestination = ".";
        const stat = fs.statSync(resolvedSource);
        let dest;

        if (stat.isFile()) {
          dest = resolvedDestination + "/" + f;
          if (this.verbose) {
            console.log("Write asset: " + dest);
          }
          writer.copyFile(resolvedSource, dest, assetHeaders[path.extname(f)]);
        }
      });
    });
  }

  /** writes everything but the view tags, so the root paints before they are parsed */
  startSingleFile(root: ReportNode, context: Context): void {
    const templateData = this.getTemplateData();
    this.fillTemplate(root, templateData, context);

    const cw = this.getWriter(context).writeFile("index.html");
    this.singleFileWriter = cw;

    const themePicker = this.theme
      ? ""
      : `<div class="single-file-theme">${themePickerTemplate}</div>
         <script>initThemePicker();</script>`;

    cw.write(`
<!doctype html>
<html ${htmlAttributes(templateData)}>
${singleFileHead(templateData)}
<body>
<div class='wrapper'>
    ${themePicker}
    <div id="view">${this.renderSummaryView(root, context, templateData)}</div>
`);
    cw.write(singleFileFooter(templateData));
  }

  writeViewTag(node: ReportNode, entity: string, view: string): void {
    const id = html.escape(`view:${singleFileRoute(node)}`);
    const title = html.escape(`Code coverage report for ${entity}`);
    const content = gzipSync(view).toString("base64");

    this.singleFileWriter!.write(
      `<script type="application/gzip+base64" id="${id}" data-title="${title}">${content}</script>\n`,
    );
  }

  renderSummaryView(node: ReportNode, context: Context, templateData: TemplateData): string {
    return viewHeaderTemplate(templateData) + this.renderSummaryTable(node, context);
  }

  renderSummaryTable(node: ReportNode, context: Context): string {
    const linkMapper = this.linkMapper;
    const children = node.getChildren();
    const skipEmpty = this.skipEmpty;
    // the MC/DC columns are only shown when there is MC/DC data
    const mcdc = !!node.getCoverageSummary()!.mcdc;
    let table = summaryTableHeader(mcdc);

    children.forEach((child) => {
      const metrics = child.getCoverageSummary()!;
      const isEmpty = metrics.isEmpty();
      // a file without statements can still have MC/DC conditions, e.g. `export default a && b`
      if (skipEmpty && isEmpty && !metrics.mcdc?.total) {
        return;
      }
      const reportClasses: ReportClasses = isEmpty
        ? {
            ...emptyClasses,
            mcdc: metrics.mcdc?.total
              ? classForPercent(context, "mcdc", metrics.mcdc.pct)
              : "empty",
          }
        : {
            statements: classForPercent(context, "statements", metrics.statements.pct),
            lines: classForPercent(context, "lines", metrics.lines.pct),
            functions: classForPercent(context, "functions", metrics.functions.pct),
            branches: classForPercent(context, "branches", metrics.branches.pct),
            mcdc: metrics.mcdc && classForPercent(context, "mcdc", metrics.mcdc.pct),
          };
      const data = {
        mcdc,
        metrics: isEmpty ? fixPct(metrics) : metrics,
        reportClasses,
        file: child.getRelativeName(),
        output: linkMapper.relativePath(node, child),
      };
      table += summaryLineTemplate(data) + "\n";
    });

    return table + summaryTableFooter;
  }

  renderDetailTable(node: ReportNode, context: Context): string {
    const annotated = annotator(node.getFileCoverage(), context);
    const lineHref = this.singleFile
      ? (num: number) => `${this.linkMapper.getPath(node)}:L${num}`
      : undefined;

    return `<pre><table class="coverage">\n${detailTemplate(annotated, lineHref)}</table></pre>\n`;
  }

  onSummary(node: ReportNode, context: Context): void {
    const templateData = this.getTemplateData();
    this.fillTemplate(node, templateData, context);

    if (this.singleFile) {
      const view = this.renderSummaryView(node, context, templateData);
      this.writeViewTag(node, templateData.entity, view);
      return;
    }

    const cw = this.getWriter(context).writeFile(this.linkMapper.getPath(node));
    cw.write(headerTemplate(templateData));
    cw.write(this.renderSummaryTable(node, context));
    cw.write(footerTemplate(templateData));
    cw.close();
  }

  onDetail(node: ReportNode, context: Context): void {
    const templateData = this.getTemplateData();
    this.fillTemplate(node, templateData, context);

    if (this.singleFile) {
      const view = viewHeaderTemplate(templateData) + this.renderDetailTable(node, context);
      this.writeViewTag(node, templateData.entity, view);
      return;
    }

    const cw = this.getWriter(context).writeFile(this.linkMapper.getPath(node));
    cw.write(headerTemplate(templateData));
    cw.write(this.renderDetailTable(node, context));
    cw.write(footerTemplate(templateData));
    cw.close();
  }

  onEnd(): void {
    this.singleFileWriter?.write(
      `<img hidden alt="" src="data:," onerror="${html.escape(singleFileScriptStarter(this.theme))}">\n</body>\n</html>\n`,
    );
    this.singleFileWriter?.close();
    this.singleFileWriter = undefined;
  }
}

export default HtmlReport;
