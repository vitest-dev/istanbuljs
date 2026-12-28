import { describe, expect, it } from "vitest";

import Instrumenter from "../src/instrumenter";

const coverageVariable = "__optional_chain_coverage__";

// instruments `code`, runs it once for each of `args` and returns the outputs and the coverage
function run(code: string, ...args: unknown[]) {
  const instrumenter = new Instrumenter({ coverageVariable, reportOptionalChain: true });
  const generated = instrumenter.instrumentSync(code, "/optional-chain.js");
  const fn = new Function("args", `{ var output;\n${generated}\nreturn output;\n}`);

  delete (globalThis as any)[coverageVariable];
  const outputs = args.map((arg) => fn(arg));
  const coverage = (globalThis as any)[coverageVariable]["/optional-chain.js"];
  delete (globalThis as any)[coverageVariable];

  const branches = Object.entries(coverage.branchMap as Record<string, any>).map(
    ([key, branch]) => ({
      type: branch.type,
      // the source of the location of the branch and its paths
      loc: slice(code, branch.loc),
      locations: branch.locations.map((location: any) => slice(code, location)),
      hits: coverage.b[key],
    }),
  );

  return { outputs, branches, generated };
}

function slice(code: string, { start, end }: any): string {
  const lines = code.split("\n");
  const offset = (line: number, column: number) =>
    lines.slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0) + column;
  return code.slice(offset(start.line, start.column), offset(end.line, end.column));
}

describe("optional chain branches", () => {
  it("are not reported by default", () => {
    const instrumenter = new Instrumenter({ coverageVariable });
    instrumenter.instrumentSync("output = args?.a;", "/optional-chain.js");
    const coverage = instrumenter.lastFileCoverage();

    expect(coverage.branchMap).toEqual({});
    expect(coverage.b).toEqual({});
  });

  it("counts the continuation and the short-circuit of a member", () => {
    const { outputs, branches } = run("output = args?.a;", { a: 1 }, null, undefined);

    expect(outputs).toEqual([1, undefined, undefined]);
    expect(branches).toEqual([
      { type: "optional-chain", loc: "args?.a", locations: ["?.a", "?."], hits: [1, 2] },
    ]);
  });

  it("counts computed members", () => {
    const { outputs, branches } = run('output = args?.["a"];', { a: 1 }, null);

    expect(outputs).toEqual([1, undefined]);
    expect(branches).toMatchObject([{ locations: ['?.["a"]', "?."], hits: [1, 1] }]);
  });

  it("counts calls", () => {
    const { outputs, branches } = run("output = args?.(1, 2);", (a: number, b: number) => a + b);

    expect(outputs).toEqual([3]);
    expect(branches).toMatchObject([{ locations: ["?.(1, 2)", "?."], hits: [1, 0] }]);
  });

  it("counts each link of a chain", () => {
    const { outputs, branches } = run(
      "output = args?.a.b?.c;",
      { a: { b: { c: 1 } } },
      { a: { b: null } },
      null,
    );

    expect(outputs).toEqual([1, undefined, undefined]);
    expect(branches).toEqual([
      {
        type: "optional-chain",
        loc: "args?.a.b?.c",
        locations: ["?.c", "?."],
        // the chain short-circuited by the first link doesn't continue at the second either
        hits: [1, 2],
      },
      { type: "optional-chain", loc: "args?.a", locations: ["?.a", "?."], hits: [2, 1] },
    ]);
  });

  it("finds the `?.` token after comments and whitespace", () => {
    const { branches } = run("output = args /* ?. */ // ?.\n  ?.a;", null);

    expect(branches).toMatchObject([{ locations: ["?.a", "?."], hits: [0, 1] }]);
  });

  it("does not break the short-circuit of the rest of the chain", () => {
    const { outputs } = run("output = args?.a.b.c();", null);

    expect(outputs).toEqual([undefined]);
  });

  it("keeps `this` of method calls", () => {
    const code = `
      const counter = { count: 1, get() { return this.count; } };
      output = [counter.get?.(), counter?.get(), counter?.get?.(), counter["get"]?.(), (counter.get)?.()];
    `;
    const { outputs, branches } = run(code, null);

    expect(outputs).toEqual([[1, 1, 1, 1, 1]]);
    expect(branches.map((b) => [b.loc, b.hits])).toEqual([
      ["counter.get?.()", [1, 0]],
      ["counter?.get", [1, 0]],
      ["counter?.get?.()", [1, 0]],
      ["counter?.get", [1, 0]],
      ['counter["get"]?.()', [1, 0]],
      ["(counter.get)?.()", [1, 0]],
    ]);
  });

  it("counts short-circuited method calls", () => {
    const get = (value: number) => value;
    const member = run("output = args.get?.(1);", {}, { get });
    const chain = run("output = args?.get?.(...[1]);", null, {}, { get });

    expect(member.outputs).toEqual([undefined, 1]);
    expect(member.branches.map((b) => [b.loc, b.hits])).toEqual([["args.get?.(1)", [1, 1]]]);

    expect(chain.outputs).toEqual([undefined, undefined, 1]);
    expect(chain.branches.map((b) => [b.loc, b.hits])).toEqual([
      ["args?.get?.(...[1])", [1, 2]],
      ["args?.get", [2, 1]],
    ]);
  });

  it("evaluates the arguments of method calls once", () => {
    const code = `
      let calls = 0;
      const object = { sum(...values) { return values.reduce((a, b) => a + b, 0); } };
      output = [object.sum?.(++calls, ...[++calls, ++calls]), object.sum?.(...[++calls]), calls];
    `;
    const { outputs, branches } = run(code, null);

    expect(outputs).toEqual([[6, 4, 4]]);
    expect(branches.map((b) => b.hits)).toEqual([
      [1, 0],
      [1, 0],
    ]);
  });

  it("does not pass the arguments of method calls without arguments", () => {
    const code = `
      const object = { count() { return arguments.length; } };
      output = object.count?.();
    `;
    expect(run(code, null).outputs).toEqual([0]);
  });

  it("calls getters once", () => {
    const code = `
      let reads = 0;
      const object = { get method() { reads++; return function () { return this === object; }; } };
      output = [object.method?.(), object?.method?.(), reads];
    `;
    expect(run(code, null).outputs).toEqual([[true, true, 2]]);
  });

  it("keeps `this` of super and private method calls", () => {
    const code = `
      class Base { get() { return this.value; } }
      class Child extends Base {
        value = 1;
        #get() { return this.value; }
        run() { return [super.get?.(), super["get"]?.(), this.#get?.(), this?.#get?.()]; }
      }
      output = new Child().run();
    `;
    const { outputs, branches } = run(code, null);

    expect(outputs).toEqual([[1, 1, 1, 1]]);
    expect(branches.map((b) => [b.loc, b.hits])).toEqual([
      ["super.get?.()", [1, 0]],
      ['super["get"]?.()', [1, 0]],
      ["this.#get?.()", [1, 0]],
      ["this?.#get?.()", [1, 0]],
      ["this?.#get", [1, 0]],
    ]);
  });

  it("keeps the result of `delete`", () => {
    const code = `
      const object = { a: 1 };
      output = [delete args?.a, delete object?.a, object];
    `;
    expect(run(code, null).outputs).toEqual([[true, true, {}]]);
  });

  it("counts nested chains separately", () => {
    const { outputs, branches } = run("output = args?.[args?.key];", { key: "a", a: 1 }, null);

    expect(outputs).toEqual([1, undefined]);
    expect(branches.map((b) => [b.loc, b.hits])).toEqual([
      ["args?.[args?.key]", [1, 1]],
      ["args?.key", [1, 0]],
    ]);
  });

  it("does not count chains with an ignore hint", () => {
    const { branches } = run("output = /* istanbul ignore next */ args?.a;", null);

    expect(branches).toEqual([]);
  });

  it("works with the other branch types", () => {
    const { outputs, branches } = run("output = args?.a || (args?.b ? 1 : 2);", { b: 1 }, null);

    expect(outputs).toEqual([1, 2]);
    expect(branches.map((b) => [b.type, b.loc, b.hits])).toEqual([
      ["binary-expr", "args?.a || (args?.b ? 1 : 2)", [2, 2]],
      ["optional-chain", "args?.a", [1, 1]],
      ["cond-expr", "args?.b ? 1 : 2", [1, 1]],
      ["optional-chain", "args?.b", [1, 1]],
    ]);
  });
});
