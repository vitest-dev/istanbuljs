/*
 * Instruments the `&&` and `||` expressions for modified condition/decision coverage (MC/DC).
 * A decision is the outermost `&&`/`||` expression, its operands are the conditions:
 *
 *   if (isAdmin || (isOwner && !isLocked)) {}
 *
 * Each possible evaluation of a decision, a path through its conditions, is a test vector.
 * The instrumented code counts the vectors that were evaluated, and the reports find an
 * independence pair for each condition from them: two vectors where only the condition and
 * the outcome change.
 */
import type { Range } from "@vitest/istanbul-lib-coverage";
import type MagicString from "magic-string";
import type { ESTree } from "rolldown/utils";

import { isFunction, unwrap } from "./ast";
import { bindingValue, isDeclared } from "./bindings";
import { isJsxElement } from "./jsx";
import type { SourceCoverage } from "./source-coverage";

type Node = ESTree.Node;

// decisions with more test vectors than this are not instrumented for MC/DC
const MCDC_MAX_VECTORS = 128;
// Negative edges end the decision. Keep the outcomes distinct when folding constants.
const DECISION_TRUE = -1;
const DECISION_FALSE = -2;

/** what the MC/DC instrumentation uses of the visitor */
export interface DecisionHost {
  s: MagicString;
  cov: SourceCoverage;
  varName: string;
  parents: WeakMap<Node, { parent: Node | null; key: string }>;
  loc(node: { start: number; end: number }): Range;
  hintFor(node: Node): string | null;
  isOnIgnoredLine(node: Node): boolean;
  increase(type: string, id: number, index: number | string | null): string;
  bodyStart(body: ESTree.BlockStatement | ESTree.FunctionBody | ESTree.Program): number;
  wrapExpression(node: Node, prefix: string, suffix?: string): void;
}

/** the options of {@link DecisionCoverage} */
export interface DecisionCoverageOptions {
  program: ESTree.Program;
  /** see `InstrumenterOptions.jsxSources` */
  jsxSources?: string[];
}

/** a condition of an MC/DC decision, see {@link DecisionCoverage#coverDecision} */
interface Condition {
  node: Node;
  /** index of the condition evaluated next when this one is truthy, or a terminal outcome */
  whenTrue: number;
  /** index of the condition evaluated next when this one is falsy, or a terminal outcome */
  whenFalse: number;
  /**
   * whether the decision ends only after operands that are not conditions, e.g. `[f()]`
   * after the truthy `b` of `a && b && [f()]`, see {@link DecisionCoverage#coverDecision}
   */
  endsLater?: boolean;
}

/** the variables declared at the start of a function, static block or program for MC/DC */
interface ScopeVariables {
  pos: number;
  names: Set<string>;
}

/** instruments the decisions of a program for MC/DC */
export class DecisionCoverage {
  host: DecisionHost;
  program: ESTree.Program;
  jsxSources: string[];
  // the truthiness of the `const` initializers that were resolved, see `constantTruthiness`
  initializerTruthiness: Map<Node, boolean | undefined>;
  scopeVariables: Map<Node, ScopeVariables>;

  constructor(host: DecisionHost, { program, jsxSources = [] }: DecisionCoverageOptions) {
    this.host = host;
    this.program = program;
    this.jsxSources = jsxSources;
    this.initializerTruthiness = new Map();
    this.scopeVariables = new Map();
  }

  // Instruments the logical expression when it's a decision, see `coverDecision`. The
  // operands of `??` are not conditions, but can be decisions of their own.
  cover(node: ESTree.LogicalExpression): (() => void) | undefined {
    const { parent } = this.host.parents.get(node)!;
    return isDecisionOperator(node) && !isDecisionOperator(parent)
      ? this.coverDecision(node)
      : undefined;
  }

  // the function, static block or program whose `var` declarations `node` can use.
  // Parameters and instance field initializers share the enclosing scope across calls.
  varScopeFor(node: Node): { scope: Node; shared: boolean } {
    let info = this.host.parents.get(node);
    let shared = false;

    while (info && info.parent) {
      const { parent, key } = info;
      if (
        parent.type === "Program" ||
        parent.type === "StaticBlock" ||
        (isFunction(parent) && key === "body")
      ) {
        return { scope: parent, shared };
      }

      if (
        (isFunction(parent) && key === "params") ||
        ((parent.type === "PropertyDefinition" || parent.type === "AccessorProperty") &&
          key === "value" &&
          !parent.static)
      ) {
        shared = true;
      }

      info = this.host.parents.get(parent);
    }

    /* istanbul ignore next: paranoid check */
    throw new Error("Unable to find the scope of " + node.type);
  }

  // declares a `var` at the start of the scope, see `insertScopeVariables`
  declareVariable(scope: Node, name: string): void {
    let variables = this.scopeVariables.get(scope);

    if (!variables) {
      let pos: number;

      if (scope.type === "Program") {
        pos = this.host.bodyStart(scope);
      } else if (scope.type === "StaticBlock") {
        // a static block with a decision is never empty
        pos = scope.body[0].start;
      } else {
        const fn = scope as ESTree.Function | ESTree.ArrowFunctionExpression;

        const body = fn.body!;
        pos = body.type === "BlockStatement" ? this.host.bodyStart(body) : body.start;
      }

      variables = { pos, names: new Set() };
      this.scopeVariables.set(scope, variables);
    }

    variables.names.add(name);
  }

  // the declarations go before any counters, so they are inserted when the whole program is visited
  insertScopeVariables(): void {
    for (const { pos, names } of this.scopeVariables.values()) {
      this.host.s.prependRight(pos, `var ${[...names].join(",")};`);
    }
  }

  // The truthiness of an operand that is the same on every evaluation, see `constantTruthiness`.
  // JSX elements are truthy, and so are variables that are known functions and classes, like
  // `defaultLookup` in `options.lookup || defaultLookup`. A `const` has the truthiness of its
  // initializer. `resolving` has the initializers being resolved, which can't refer to
  // themselves, a variable can be used several times in one.
  constantTruthiness(node: Node, resolving = new Set<Node>()): boolean | undefined {
    return constantTruthiness(node, (expression) => {
      if (expression.type !== "Identifier") {
        return isJsxElement(expression, this.program, this.jsxSources) ? true : undefined;
      }
      // unless a variable named `undefined` is declared, e.g. `function f(undefined) {}`
      if (expression.name === "undefined") {
        return isDeclared(expression.name, this.program) ? undefined : false;
      }

      const value = bindingValue(expression, this.program);
      if (value === "truthy") {
        return true;
      }
      if (!value || resolving.has(value)) {
        return undefined;
      }
      if (!this.initializerTruthiness.has(value)) {
        resolving.add(value);
        this.initializerTruthiness.set(value, this.constantTruthiness(unwrap(value), resolving));
        resolving.delete(value);
      }
      return this.initializerTruthiness.get(value);
    });
  }

  // whether the value of the expression is discarded, e.g. `callback && callback();`
  isValueUnused(node: Node): boolean {
    const { parent, key } = this.host.parents.get(node)!;

    switch (parent?.type) {
      case "ExpressionStatement":
        return true;
      case "ForStatement":
        return key === "init" || key === "update";
      case "UnaryExpression":
        return parent.operator === "void";
      case "SequenceExpression": {
        const last = parent.expressions[parent.expressions.length - 1];
        return unwrap(last) !== node || this.isValueUnused(parent);
      }
      case "ConditionalExpression":
        return key !== "test" && this.isValueUnused(parent);
      // e.g. `value ?? (a && b && update());` or `a && (b, c && update());`
      case "LogicalExpression":
        return key === "right" && this.isValueUnused(parent);
      default:
        return false;
    }
  }

  // the conditions of the decision in evaluation order. The `&&` and `||` operands
  // are linked to the condition evaluated after them, like a binary decision diagram.
  // Operands with a constant truthiness, like literals and JSX elements, are skipped,
  // see `removeConstants`. So is the last operand of a decision whose value is not used:
  // it's only evaluated for its side effects, like the call in `callback && callback();`.
  // The conditions before it decide whether it's evaluated, which is the outcome of such
  // a decision: `c` being falsy is the true outcome of `(a || b) && (c || update());`.
  // `operands` are the ones that were linked, the removed ones included.
  findConditions(node: Node): {
    conditions: Condition[];
    operands: Node[];
    effect: Node | null;
  } {
    const operands: Condition[] = [];
    let effect: Node | null = null;
    const counts = new Map<Node, number>();

    const isOperator = (n: Node) =>
      isDecisionOperator(unwrap(n)) && this.host.hintFor(n) !== "next";

    const count = (n: Node): number => {
      if (!isOperator(n)) {
        return 1;
      }

      let c = counts.get(n);

      if (c === undefined) {
        const inner = unwrap(n) as ESTree.LogicalExpression;
        c = count(inner.left) + count(inner.right);
        counts.set(n, c);
      }

      return c;
    };

    const link = (n: Node, whenTrue: number, whenFalse: number, unused = false): void => {
      if (!isOperator(n)) {
        operands.push({ node: n, whenTrue, whenFalse });
        return;
      }

      const inner = unwrap(n) as ESTree.LogicalExpression;
      // For a discarded result, reaching the final side effect ends the decision as true.
      const isEffect = unused && !isOperator(inner.right);
      const right = isEffect ? DECISION_TRUE : operands.length + count(inner.left);

      if (inner.operator === "&&") {
        link(inner.left, right, whenFalse);
      } else {
        link(inner.left, whenTrue, right);
      }

      if (isEffect) {
        effect = inner.right;
      } else {
        link(inner.right, whenTrue, whenFalse, unused);
      }
    };

    // every short-circuit that skips the final side effect is the false outcome
    const unused = this.isValueUnused(node);
    link(node, unused ? DECISION_FALSE : DECISION_TRUE, DECISION_FALSE, unused);

    const conditions = removeConstants(
      operands,
      (n) => this.constantTruthiness(n),
      (name) => isDeclared(name, this.program),
    );

    return { conditions, operands: operands.map((operand) => operand.node), effect };
  }

  // Instruments the `&&`/`||` expression for modified condition/decision coverage.
  //
  // Each test vector has a unique index, see `countPaths`. The conditions accumulate the
  // index to a variable local to the function, so that recursive and concurrent async calls
  // do not mix their vectors, and the condition ending the decision increments the hit
  // count of the vector.
  // Returns the function that wraps the conditions, which is called after the branch
  // counters of the operands are inserted, so that the conditions are inside them.
  coverDecision(node: Node): (() => void) | undefined {
    const { s, varName } = this.host;
    const { conditions, operands, effect } = this.findConditions(node);
    // the conditions with an ignore hint are still evaluated and part of the test vectors,
    // so that the other conditions can find their independence pairs, but are not counted
    const ignored = conditions.flatMap((c, i) =>
      this.host.hintFor(c.node) === "next" || this.host.isOnIgnoredLine(c.node) ? [i] : [],
    );

    if (conditions.length < 2 || ignored.length === conditions.length) {
      return;
    }

    const pathsFrom = countPaths(conditions);

    if (pathsFrom(0) > MCDC_MAX_VECTORS) {
      return;
    }

    const { vectors, outcomes } = enumerateVectors(conditions, pathsFrom);

    const d = this.host.cov.newDecision(
      this.host.loc(unwrap(node)),
      conditions.map((c) => this.host.loc(unwrap(c.node))),
      vectors,
      ignored,
      outcomes,
    );

    const { scope, shared } = this.varScopeFor(node);
    const index = `${varName}_d${d}`;
    const value = `${varName}_v`;

    this.declareVariable(scope, index);
    this.declareVariable(scope, value);

    // When operands that are not conditions are evaluated after the decision is decided,
    // like `[yield]` in `a && b && [yield]`, the vector is counted after them: they can
    // throw or suspend. It's counted when the whole expression is evaluated, or before the
    // final side effect of a decision whose value is not used. The index is -1 once counted.
    const endsLater = conditions.some((c) => c.endsLater);

    if (endsLater) {
      const count = `${index}>=0&&(${this.host.increase("d", d, index)},${index}=-1)`;
      const prefix = `(${value}=(`;
      const suffix = `),${count},${value})`;
      // The outermost wrapper of the decision, the conditions are wrapped inside it. The
      // operands of `??` are visited after the branch counters of all leaves of the logical
      // expression are inserted, e.g. of `b` and `[c]` in `a ?? (b && [c])`, so the wrapper
      // is inserted outside of the code that is already there. A decision in `??` is always
      // in parentheses, nothing else starts or ends at its ends.
      if (this.host.parents.get(node)?.parent?.type === "LogicalExpression") {
        s.prependRight(node.start, prefix);
        s.appendLeft(node.end, suffix);
      } else {
        this.host.wrapExpression(node, prefix, suffix);
      }
      if (effect) {
        this.host.wrapExpression(effect, `(${count},`);
      }
    }

    return () => {
      conditions.forEach(({ node: condition, whenTrue, whenFalse }, i) => {
        const edge = (next: number, weight: number): string => {
          if (next < 0 && !endsLater) {
            const vector = i === 0 ? weight : weight === 0 ? index : `${index}+${weight}`;
            return this.host.increase("d", d, vector);
          }

          if (i === 0) {
            return `${index}=${weight}`;
          }

          return weight === 0 ? "0" : `${index}+=${weight}`;
        };

        const whenTrueCode = edge(whenTrue, pathsFrom(whenFalse));
        const whenFalseCode = edge(whenFalse, 0);

        // a comma expression prevents inferring the name of the variable for functions and classes
        const comma = isAnonymousDefinition(unwrap(condition));

        this.host.wrapExpression(
          condition,
          `(${value}=${comma ? "(0," : ""}`,
          `${comma ? ")" : ""},${value}?(${whenTrueCode}):(${whenFalseCode}),${value})`,
        );
      });

      if (shared) {
        // Save the partial vector before evaluating an operand that may re-enter this
        // initializer, and restore it for the conditions after the operand. That includes
        // the operands that are not conditions, e.g. `[f()]` of `a && [f()] && b`.
        // Passing the operand as an argument keeps it in its own scope.
        // When the vector is counted later, the operands after the last condition and the
        // final side effect are included.
        const first = operands.indexOf(conditions[0].node);
        const last = endsLater
          ? operands.length
          : operands.indexOf(conditions[conditions.length - 1].node) + 1;
        const reentering = operands.slice(first + 1, last);
        if (endsLater && effect) {
          reentering.push(effect);
        }

        for (const operand of reentering) {
          this.host.wrapExpression(operand, `((i,v)=>(${index}=i,v))(${index},`);
        }
      }
    };
  }
}

// the `&&` and `||` expressions form MC/DC decisions, `??` is not a boolean operator
function isDecisionOperator(node: Node | null): node is ESTree.LogicalExpression {
  return node?.type === "LogicalExpression" && node.operator !== "??";
}

// The number of test vectors from a condition, or a terminal outcome, to the end of the
// decision. The index of a vector is the sum of its edges: the falsy edge of a condition adds
// nothing, the truthy edge adds the number of paths after the falsy edge.
function countPaths(conditions: Condition[]): (next: number) => number {
  const paths: number[] = Array.from({ length: conditions.length });
  const pathsFrom = (next: number) => (next < 0 ? 1 : paths[next]);

  for (let i = conditions.length - 1; i >= 0; i--) {
    paths[i] = pathsFrom(conditions[i].whenTrue) + pathsFrom(conditions[i].whenFalse);
  }

  return pathsFrom;
}

// The test vectors of the decision in the order of their indexes, see `countPaths`. Only a
// decision whose value is not used has outcomes that are not the value of the last
// evaluated condition, the outcomes are undefined otherwise.
function enumerateVectors(
  conditions: Condition[],
  pathsFrom: (next: number) => number,
): { vectors: string[]; outcomes: string[] | undefined } {
  const vectors: string[] = Array.from({ length: pathsFrom(0) });
  const outcomes: string[] = Array.from({ length: pathsFrom(0) });
  const values: string[] = conditions.map(() => "-");
  let hasOutcomes = false;

  const walk = (i: number, index: number, last = ""): void => {
    if (i < 0) {
      vectors[index] = values.join("");
      outcomes[index] = i === DECISION_TRUE ? "T" : "F";
      hasOutcomes ||= outcomes[index] !== last;
      return;
    }

    const { whenTrue, whenFalse } = conditions[i];
    values[i] = "F";
    walk(whenFalse, index, "F");
    values[i] = "T";
    walk(whenTrue, index + pathsFrom(whenFalse), "T");
    values[i] = "-";
  };

  walk(0, 0);

  return { vectors, outcomes: hasOutcomes ? outcomes : undefined };
}

// The truthiness of an operand that is the same on every evaluation, like the class name
// in `isWide && "wide"` or the fallback in `options || {}`. Such operands are not conditions.
// `resolve` gives the truthiness of the variables and the other expressions that need more
// than their syntax, like JSX elements, see `DecisionCoverage#constantTruthiness`.
function constantTruthiness(
  node: Node,
  resolve: (node: Node) => boolean | undefined,
): boolean | undefined {
  switch (node.type) {
    case "Literal":
      // a regular expression is an object even when the runtime doesn't support its flags
      return "regex" in node && node.regex ? true : Boolean(node.value);
    case "TemplateLiteral":
      // any text makes the string truthy, e.g. `btn-${size}`
      if (node.quasis.some((quasi) => quasi.value.cooked)) {
        return true;
      }
      return node.expressions.length === 0 ? false : undefined;
    case "Identifier":
      return resolve(node);
    case "ArrayExpression":
    case "ObjectExpression":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassExpression":
    // `new` always returns an object, `import()` a promise
    case "NewExpression":
    case "ImportExpression":
      return true;
    // the value of `a = b` is `b`, e.g. the cached event handler of Vue templates
    // `_cache[0] || (_cache[0] = () => {})`
    case "AssignmentExpression":
      return node.operator === "=" ? constantTruthiness(unwrap(node.right), resolve) : undefined;
    case "SequenceExpression":
      return constantTruthiness(unwrap(node.expressions[node.expressions.length - 1]), resolve);
    // e.g. the initializer of `const options = userOptions || {}`. The value of `??` is its
    // left operand when it's not nullish, which can still be falsy.
    case "LogicalExpression": {
      if (node.operator === "??") {
        return undefined;
      }
      const left = constantTruthiness(unwrap(node.left), resolve);
      const right = constantTruthiness(unwrap(node.right), resolve);
      // `||` is truthy when either operand is, `&&` is falsy when either operand is
      const decided = node.operator === "||";
      if (left === decided || right === decided) {
        return decided;
      }
      return left === !decided && right === !decided ? !decided : undefined;
    }
    case "UnaryExpression": {
      if (node.operator === "void") {
        return false;
      }
      // the name of a type is never empty
      if (node.operator === "typeof") {
        return true;
      }
      // a signed number keeps its truthiness, e.g. `-1`, but not other values like `-"0"`
      if (node.operator === "-" || node.operator === "+") {
        const value = signedNumber(node);
        return value === undefined ? undefined : Boolean(value);
      }
      if (node.operator === "!") {
        const truthiness = constantTruthiness(unwrap(node.argument), resolve);
        return truthiness === undefined ? undefined : !truthiness;
      }
      return undefined;
    }
    default:
      return resolve(node);
  }
}

// the value of a number literal with a sign, e.g. `-1` or `-1n`, but not `+1n`, which throws
function signedNumber(node: ESTree.UnaryExpression): number | bigint | undefined {
  const argument = unwrap(node.argument);
  if (argument.type !== "Literal") {
    return undefined;
  }
  const { value } = argument;
  return typeof value === "number" || (typeof value === "bigint" && node.operator === "-")
    ? value
    : undefined;
}

// Links the conditions past the operands with a constant truthiness, which can't change
// the outcome, and removes them. Conditions that can no longer be reached are removed too,
// e.g. `a` in `true || a`, and so are the ones followed by the same condition whether
// they are truthy or falsy, e.g. `a` in `(a || true) && b`.
function removeConstants(
  operands: Condition[],
  truthinessOf: (node: Node) => boolean | undefined,
  isDeclared: (name: string) => boolean,
): Condition[] {
  // the operand evaluated after the ones that can't change the outcome
  const skipTo: (number | undefined)[] = operands.map(() => undefined);
  const resolve = (i: number): number => skipTo[i] ?? i;

  const truthiness = operands.map(({ node }) => truthinessOf(unwrap(node)));

  // the operands only link to later operands, which are resolved first
  for (let i = operands.length - 1; i >= 0; i--) {
    const whenTrue = resolve(operands[i].whenTrue);
    const whenFalse = resolve(operands[i].whenFalse);

    if (truthiness[i] !== undefined) {
      skipTo[i] = truthiness[i] ? whenTrue : whenFalse;
    } else if (whenTrue === whenFalse) {
      skipTo[i] = whenTrue;
    }
  }

  if (skipTo.every((next) => next === undefined)) {
    return operands;
  }

  const reachable = new Set<number>();
  const visit = (next: number): void => {
    const i = resolve(next);
    if (i >= 0 && !reachable.has(i)) {
      reachable.add(i);
      visit(operands[i].whenTrue);
      visit(operands[i].whenFalse);
    }
  };
  visit(0);

  const kept = [...reachable].sort((a, b) => a - b);
  const indexes = new Map(kept.map((i, index) => [i, index]));
  const indexOf = (next: number): number => {
    const i = resolve(next);
    return i < 0 ? i : indexes.get(i)!;
  };

  // whether the removed operands evaluated before the end can throw or suspend
  const endsLater = (next: number): boolean => {
    while (next >= 0 && resolve(next) < 0) {
      if (truthiness[next] === undefined || !isInert(unwrap(operands[next].node), isDeclared)) {
        return true;
      }
      next = truthiness[next] ? operands[next].whenTrue : operands[next].whenFalse;
    }
    return false;
  };

  return kept.map((i) => ({
    node: operands[i].node,
    whenTrue: indexOf(operands[i].whenTrue),
    whenFalse: indexOf(operands[i].whenFalse),
    endsLater: endsLater(operands[i].whenTrue) || endsLater(operands[i].whenFalse),
  }));
}

// whether evaluating the expression can't throw or suspend, e.g. `'wide'` or `() => {}`.
// `isDeclared` tells whether a variable named `undefined` may be declared, which could be
// read before its initialization.
function isInert(node: Node, isDeclared: (name: string) => boolean): boolean {
  switch (node.type) {
    case "Literal":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return true;
    case "TemplateLiteral":
      return node.expressions.length === 0;
    case "Identifier":
      return node.name === "undefined" && !isDeclared(node.name);
    case "UnaryExpression":
      if (node.operator === "-" || node.operator === "+") {
        return signedNumber(node) !== undefined;
      }
      return (
        node.operator !== "typeof" &&
        node.operator !== "delete" &&
        isInert(unwrap(node.argument), isDeclared)
      );
    default:
      return false;
  }
}

function isAnonymousDefinition(node: Node): boolean {
  if (node.type === "ArrowFunctionExpression") {
    return true;
  }

  if (node.type === "FunctionExpression" || node.type === "ClassExpression") {
    return !node.id;
  }

  return false;
}
