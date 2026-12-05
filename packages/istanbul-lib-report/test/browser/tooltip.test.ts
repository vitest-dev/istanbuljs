import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import tooltipSource from "../../src/reports/html/assets/tooltip.js?raw";

let code: HTMLElement;

function popover(): HTMLElement {
  return document.getElementById("coverage-tooltip")!;
}

function isOpen(): boolean {
  return popover().matches(":popover-open");
}

function items(): string[] {
  return [...popover().querySelectorAll("li")].map((item) => item.textContent!);
}

function span(className: string): HTMLElement {
  return code.querySelector(`.${className}`)!;
}

describe("tooltip.js", () => {
  beforeEach(() => {
    // the markup of annotator.ts: an uncovered function nested in an uncovered statement
    document.body.insertAdjacentHTML(
      "beforeend",
      '<pre class="prettyprint lang-js">' +
        'const a = <span class="cstat-no" title="statement not covered" >' +
        'run(<span class="fstat-no" title="function not covered" >() =&gt;</span> 1);</span>\n' +
        '<span class="missing-if-branch" title="else path not taken" >E</span>if (b) {}\n' +
        "const c = 2;" +
        "</pre>",
    );
    code = document.querySelector("pre")!;
    new Function(`${tooltipSource}\naddTooltips();`)();
  });

  afterEach(() => {
    code.remove();
    popover().remove();
  });

  it("moves the titles into the popover and makes the outermost annotations buttons", () => {
    expect(code.querySelectorAll("[title]")).toHaveLength(0);
    expect(span("cstat-no").dataset.tooltip).toBe("statement not covered");
    expect(span("fstat-no").dataset.tooltip).toBe("function not covered");

    for (const name of ["cstat-no", "missing-if-branch"]) {
      expect(span(name).tabIndex).toBe(0);
      expect(span(name).getAttribute("role")).toBe("button");
      expect(span(name).getAttribute("aria-expanded")).toBe("false");
    }

    // buttons can't nest
    expect(span("fstat-no").hasAttribute("tabindex")).toBe(false);
    expect(span("fstat-no").hasAttribute("role")).toBe(false);
  });

  it("opens on click, listing the annotations under the pointer, and closes on a second click", async () => {
    await userEvent.click(span("fstat-no"));

    expect(isOpen()).toBe(true);
    expect(items()).toEqual(["function not covered", "statement not covered"]);
    expect(span("cstat-no").getAttribute("aria-expanded")).toBe("true");

    await userEvent.click(span("fstat-no"));

    expect(isOpen()).toBe(false);
    expect(span("cstat-no").getAttribute("aria-expanded")).toBe("false");
  });

  it("moves to another annotation when clicked", async () => {
    await userEvent.click(span("fstat-no"));
    await userEvent.click(span("missing-if-branch"));

    expect(isOpen()).toBe(true);
    expect(items()).toEqual(["else path not taken"]);
    expect(span("cstat-no").getAttribute("aria-expanded")).toBe("false");
    expect(span("missing-if-branch").getAttribute("aria-expanded")).toBe("true");
  });

  it("opens with Enter and Space on a focused annotation, listing the nested ones", async () => {
    span("cstat-no").focus();
    await userEvent.keyboard("{Enter}");

    expect(isOpen()).toBe(true);
    expect(items()).toEqual(["statement not covered", "function not covered"]);

    await userEvent.keyboard(" ");
    expect(isOpen()).toBe(false);

    await userEvent.keyboard(" ");
    expect(isOpen()).toBe(true);
  });

  it("closes with Escape", async () => {
    span("missing-if-branch").focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Escape}");

    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(span("missing-if-branch"));
  });

  it("closes with its close button, returning the focus to the annotation", async () => {
    await userEvent.click(span("missing-if-branch"));
    await page.getByRole("button", { name: "Close" }).click();

    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(span("missing-if-branch"));
  });

  it("closes on a click outside", async () => {
    await userEvent.click(span("missing-if-branch"));
    await userEvent.click(document.body, { position: { x: 1, y: 1 } });

    expect(isOpen()).toBe(false);
  });

  it("closes when the focus moves to another annotation", async () => {
    span("cstat-no").focus();
    await userEvent.keyboard("{Enter}");
    span("missing-if-branch").focus();

    expect(isOpen()).toBe(false);
  });

  it("escapes the tooltip text", async () => {
    code.remove();
    popover().remove();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<pre class="prettyprint"><span class="cstat-no" title="&lt;b&gt;x&lt;/b&gt;" >x</span></pre>',
    );
    code = document.querySelector("pre")!;
    new Function(`${tooltipSource}\naddTooltips();`)();

    await userEvent.click(span("cstat-no"));

    expect(items()).toEqual(["<b>x</b>"]);
    expect(popover().querySelector("b")).toBeNull();
  });
});
