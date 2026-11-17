import type { ESTree } from "rolldown/utils";
import { describe, expect, it } from "vitest";

import { isJsxElement } from "../src/jsx";
import { parse } from "../src/parse";

// the right operands of the `&&` expressions, unwrapped from their parentheses
function operands(code: string): { program: ESTree.Program; nodes: ESTree.Node[] } {
  const { program } = parse(code, "file.js", { esModules: true, autoWrap: false });
  const nodes: ESTree.Node[] = [];

  const visit = (node: any): void => {
    if (node.type === "LogicalExpression" && node.operator === "&&") {
      let right = node.right;
      while (right.type === "ParenthesizedExpression") {
        right = right.expression;
      }
      nodes.push(right);
    }
    for (const key in node) {
      const child = node[key];
      if (Array.isArray(child)) {
        child.forEach((c) => c && typeof c.type === "string" && visit(c));
      } else if (child && typeof child.type === "string") {
        visit(child);
      }
    }
  };
  visit(program);

  return { program, nodes };
}

// whether the right operand of each `&&` expression is a JSX element
function check(code: string, sources?: string[]): boolean[] {
  const { program, nodes } = operands(code);
  return nodes.map((node) => isJsxElement(node, program, sources));
}

describe("isJsxElement", () => {
  // the outputs of `isOpen && <Modal />`, `wide && <><b>hi</b></>` and a call that is not JSX
  describe("compiler outputs", () => {
    it("oxc (Vite)", () => {
      const code = `
        import { useState } from "react";
        import { jsxDEV as _jsxDEV, Fragment as _Fragment } from "react/jsx-dev-runtime";
        export function Panel({ isOpen, wide }) {
          const [x] = useState(0);
          return /* @__PURE__ */ _jsxDEV("div", { children: [
            isOpen && /* @__PURE__ */ _jsxDEV(Modal, {}, void 0, false, { fileName: _jsxFileName, lineNumber: 8, columnNumber: 18 }, this),
            wide && /* @__PURE__ */ _jsxDEV(_Fragment, { children: /* @__PURE__ */ _jsxDEV("b", { children: "hi" }) }),
            isOpen && useState(x),
          ] }, void 0, true);
        }
      `;
      expect(check(code)).toEqual([true, true, false]);
    });

    it("esbuild", () => {
      const code = `
        import { Fragment, jsx, jsxs } from "react/jsx-runtime";
        import { h } from "vue";
        function Panel({ isOpen, wide }) {
          return /* @__PURE__ */ jsxs("div", { children: [
            isOpen && /* @__PURE__ */ jsx(Modal, {}),
            wide && /* @__PURE__ */ jsx(Fragment, { children: /* @__PURE__ */ jsx("b", { children: "hi" }) }),
            isOpen && h("span")
          ] });
        }
      `;
      expect(check(code)).toEqual([true, true, false]);
    });

    it("esbuild, CommonJS output", () => {
      const code = `
        var import_jsx_runtime = require("react/jsx-runtime");
        function Panel({ isOpen }) {
          return isOpen && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Modal, {});
        }
      `;
      // `require` calls are not followed
      expect(check(code)).toEqual([false]);
    });

    it("swc and Babel", () => {
      const code = `
        import { h } from "vue";
        import { jsxDEV as _jsxDEV, Fragment as _Fragment } from "react/jsx-dev-runtime";
        export function Panel({ isOpen, wide }) {
          return /*#__PURE__*/_jsxDEV("div", {
            children: [isOpen && /*#__PURE__*/_jsxDEV(Modal, {}, void 0, false), wide && /*#__PURE__*/_jsxDEV(_Fragment, {
              children: /*#__PURE__*/_jsxDEV("b", { children: "hi" }, void 0, false)
            }, void 0, false), isOpen && h("span")]
          }, void 0, true);
        }
      `;
      expect(check(code)).toEqual([true, true, false]);
    });

    it("Babel with Preact", () => {
      const code = `
        import { jsxDEV as _jsxDEV } from "preact/jsx-dev-runtime";
        export const Panel = ({ isOpen }) => isOpen && _jsxDEV(Modal, {}, void 0, false);
      `;
      expect(check(code)).toEqual([true]);
    });

    it("React Compiler", () => {
      const code = `
        import { c as _c } from "react/compiler-runtime";
        import { jsxDEV as _jsxDEV } from "react/jsx-dev-runtime";
        export function Panel(t0) {
          const $ = _c(3);
          const { isOpen, title } = t0;
          let t2;
          if ($[0] !== isOpen || $[1] !== title) {
            t2 = isOpen && /*#__PURE__*/_jsxDEV(Modal, { title: title }, void 0, false);
            $[0] = isOpen;
            $[1] = title;
            $[2] = t2;
          } else {
            t2 = $[2];
          }
          return t2 && _c(1);
        }
      `;
      expect(check(code)).toEqual([true, false]);
    });

    it("classic runtime", () => {
      const code = `
        import React from "react";
        import * as R from "react";
        function Panel({ isOpen }) {
          return [
            isOpen && React.createElement(Modal, null),
            isOpen && R.createElement(Modal, null),
            isOpen && React["createElement"](Modal, null),
            isOpen && React.cloneElement(element),
          ];
        }
      `;
      expect(check(code)).toEqual([false, false, false, false]);
      expect(check(code, ["react#createElement"])).toEqual([true, true, true, false]);
    });

    it("Vue JSX", () => {
      const code = `
        import { h, resolveComponent as _resolveComponent, createVNode as _createVNode } from "vue";
        export function Panel({ isOpen }) {
          return _createVNode("div", null, [
            isOpen && _createVNode(_resolveComponent("Modal"), null, null),
            isOpen && h("span"),
            isOpen && _resolveComponent("Modal"),
          ]);
        }
      `;
      expect(check(code)).toEqual([false, false, false]);
      expect(check(code, ["vue#createVNode", "vue#h"])).toEqual([true, true, false]);
    });

    it("Solid", () => {
      const code = `
        import { template as _$template } from "solid-js/web";
        import { createComponent as _$createComponent } from "solid-js/web";
        import { insert as _$insert } from "solid-js/web";
        var _tmpl$ = /*#__PURE__*/_$template(\`<div>\`),
          _tmpl$2 = /*#__PURE__*/_$template(\`<b>hi\`);
        export function Panel({ isOpen, wide }) {
          return (() => {
            var _el$ = _tmpl$();
            _$insert(_el$, isOpen && _$createComponent(Modal, {}), null);
            _$insert(_el$, wide && _tmpl$2(), null);
            return _el$;
          })();
        }
      `;
      // the native elements are created by calls to templates, which are not recognized
      expect(check(code, ["solid-js/web#createComponent"])).toEqual([true, false]);
    });
  });

  it("recognizes JSX that is not transformed", () => {
    expect(check("a && <div />; a && <></>; a && (<Modal />);")).toEqual([true, true, true]);
  });

  it("recognizes the JSX runtime modules by their names", () => {
    const code = `
      import { jsx as a } from "@emotion/react/jsx-runtime";
      import { jsx as b } from "hono/jsx/jsx-dev-runtime";
      import * as c from "vue/jsx-runtime";
      import d from "my-ui/jsx-runtime";
      import { jsx as e } from "jsx-runtime";
      import { jsx as f } from "react/jsx-runtime.js";
      import { jsx as g } from "react/jsx-runtime-extra";
      x && a(); x && b(); x && c.jsx(); x && d.jsx(); x && e(); x && f(); x && g();
    `;
    expect(check(code)).toEqual([true, true, true, true, false, false, false]);
  });

  it("matches the modules and exports of the sources", () => {
    const code = `
      import { createElement, other } from "my-ui";
      import ui, * as all from "my-ui";
      import { create } from "#ui/jsx";
      import { make } from "other-ui";
      x && createElement(); x && other(); x && ui.createElement(); x && all.other();
      x && create(); x && make();
    `;
    expect(check(code)).toEqual([false, false, false, false, false, false]);
    expect(check(code, ["my-ui#createElement"])).toEqual([true, false, true, false, false, false]);
    expect(check(code, ["my-ui", "#ui/jsx"])).toEqual([true, true, true, true, true, false]);
    expect(check(code, ["#ui/jsx#create", "other-ui#other"])).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it("recognizes string imports", () => {
    expect(check(`import { "jsx" as j } from "my-ui"; x && j();`, ["my-ui#jsx"])).toEqual([true]);
  });

  it("does not recognize calls that are not direct", () => {
    const code = `
      import { jsx } from "react/jsx-runtime";
      import * as runtime from "react/jsx-runtime";
      x && jsx; x && jsx.call(null); x && runtime.jsx.call(null); x && runtime[key]();
      x && new jsx(); x && jsx?.(); x && (0, jsx)(); x && (jsx)(); x && runtime["jsx"]();
    `;
    expect(check(code)).toEqual([false, false, false, false, false, false, true, true, true]);
  });

  it("does not recognize imports that are declared again", () => {
    const declarations = [
      "var jsx = other;",
      "let { jsx } = other;",
      "const [jsx] = other;",
      "function jsx() {}",
      "class jsx {}",
      "(function jsx() {});",
      "(class jsx {});",
      "function f(jsx) {}",
      "function f({ a: [jsx = 1] }) {}",
      "const f = (...jsx) => {};",
      "try {} catch (jsx) {}",
      "try {} catch ({ jsx }) {}",
      "for (const jsx of []) {}",
      "{ let { ...jsx } = other; }",
    ];
    for (const declaration of declarations) {
      // in a function, an import can't be declared again in the same scope
      const code = `import { jsx } from "react/jsx-runtime";\nfunction scope() { ${declaration} }\nx && jsx();`;
      expect(check(code), declaration).toEqual([false]);
    }

    // other names don't matter
    const code = `import { jsx } from "react/jsx-runtime"; function f(jsx2) {} x && jsx();`;
    expect(check(code)).toEqual([true]);
  });

  it("does not recognize calls of names that are not imported", () => {
    expect(check("const jsx = () => ({}); x && jsx(); x && React.createElement();")).toEqual([
      false,
      false,
    ]);
  });
});
