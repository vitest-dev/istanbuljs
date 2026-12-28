/*
 * Reports the optional links of optional chains as branches, with the `reportOptionalChain`
 * option. Each link (`?.b`, `?.[key]` or `?.(args)`) is an `optional-chain` branch with two
 * paths: the chain continues at the link, or it doesn't. A chain that is short-circuited by an
 * earlier link doesn't continue at the later links either:
 *
 *   a?.b?.c   // with `a` nullish, both links are short-circuited
 *
 * The value tested by a link is passed through a helper function, that counts the paths:
 *
 *   cov_oc(cov_oc(a, 0)?.b, 1)?.c
 *
 * The callee of an optional call can't be passed through a function when it's a member
 * expression, as the call would lose its `this`. The link is counted as short-circuited when
 * the chain is evaluated, and moved to the continuation in the arguments of the call:
 *
 *   cov_oc(obj, 0, 1).method?.((cov().b[0][1]--, cov().b[0][0]++, arg))
 */
import type { Range } from "@vitest/istanbul-lib-coverage";
import type MagicString from "magic-string";
import type { ESTree } from "rolldown/utils";

import { unwrap } from "./ast";
import type { SourceCoverage } from "./source-coverage";

type Node = ESTree.Node;
type Link = ESTree.MemberExpression | ESTree.CallExpression;

// whitespace and comments between the object or the callee of a link and its `?.`
const GAP_RE = /(?:\s|\/\*[\s\S]*?\*\/|\/\/.*)*/y;

/** the parts of the visitor's state used for the optional chains */
export interface OptionalChainHost {
  code: string;
  s: MagicString;
  cov: SourceCoverage;
  varName: string;
  /** set when the helper function is used, see {@link optionalChainHelper} */
  usesOptionalChainHelper: boolean;
  loc(node: { start: number; end: number }): Range;
}

/** adds the branches of the optional links of `chain` and inserts their counters */
export function coverOptionalChain(host: OptionalChainHost, chain: ESTree.ChainExpression): void {
  // from the outermost link to the innermost, so that the inner wrappers are inserted last
  const links: Link[] = [];
  for (let node: Node = chain.expression; ;) {
    if (node.type === "MemberExpression") {
      if (node.optional) links.push(node);
      node = node.object;
    } else if (node.type === "CallExpression") {
      if (node.optional) links.push(node);
      node = node.callee;
    } else {
      break;
    }
  }

  /* istanbul ignore if: a chain has at least one optional link */
  if (links.length === 0) {
    return;
  }

  host.usesOptionalChainHelper = true;
  const reached: number[] = [];

  for (const link of links) {
    const tested = link.type === "MemberExpression" ? link.object : link.callee;
    const operator = operatorStart(host.code, tested.end);
    const branch = host.cov.newBranch("optional-chain", host.loc(link));
    host.cov.addBranchPath(branch, host.loc({ start: operator, end: link.end }));
    host.cov.addBranchPath(branch, host.loc({ start: operator, end: operator + 2 }));

    if (link.type === "CallExpression" && isMemberCallee(link)) {
      reached.push(branch);
      insertContinuation(host, link, branch);
    } else {
      wrap(host, tested, `, ${branch})`);
    }
  }

  if (reached.length > 0) {
    insertReached(host, links[links.length - 1], reached);
  }
}

/**
 * the helper function that counts the paths of a link: the continuation when `value` is not
 * nullish, otherwise the short-circuit. With `reached`, always the short-circuit.
 */
export function optionalChainHelper(varName: string): string {
  return (
    `function ${varName}_oc(value,branch,reached){` +
    `${varName}().b[branch][reached||value===null||value===void 0?1:0]++;` +
    "return value;}"
  );
}

function isMemberCallee(call: ESTree.CallExpression): boolean {
  return unwrap(call.callee).type === "MemberExpression";
}

// the start of the `?.` token after the object or the callee of a link
function operatorStart(code: string, end: number): number {
  GAP_RE.lastIndex = end;
  GAP_RE.exec(code);
  return GAP_RE.lastIndex;
}

// passes the value of `node` through the helper function
function wrap(host: OptionalChainHost, node: Node, suffix: string): void {
  host.s.appendRight(node.start, `${host.varName}_oc(`);
  host.s.prependLeft(node.end, suffix);
}

// moves the link from the short-circuit to the continuation, before the arguments are evaluated
function insertContinuation(
  host: OptionalChainHost,
  call: ESTree.CallExpression,
  branch: number,
): void {
  const counter = `${host.varName}().b[${branch}]`;
  const move = `${counter}[1]--, ${counter}[0]++`;
  const [first] = call.arguments;

  if (!first) {
    // before the closing parenthesis
    host.s.appendLeft(call.end - 1, `...(${move}, [])`);
    return;
  }

  const argument = first.type === "SpreadElement" ? first.argument : first;
  host.s.appendRight(argument.start, `(${move}, `);
  host.s.prependLeft(argument.end, ")");
}

/**
 * counts the links of `reached` as short-circuited when the chain is evaluated: when the
 * value tested by the innermost link is. It contains none of the links, so passing it through
 * the helper function doesn't break the chain.
 */
function insertReached(host: OptionalChainHost, innermost: Link, reached: number[]): void {
  let node = innermost.type === "MemberExpression" ? innermost.object : innermost.callee;

  if (innermost.type === "CallExpression" && isMemberCallee(innermost)) {
    const member = unwrap(innermost.callee) as ESTree.MemberExpression;

    if (member.object.type === "Super") {
      return insertReachedSuper(host, member, reached);
    }
    node = member.object;
  }

  for (const branch of reached) {
    wrap(host, node, `, ${branch}, 1)`);
  }
}

// `super` can't be passed through a function, so its property key is
function insertReachedSuper(
  host: OptionalChainHost,
  member: ESTree.MemberExpression,
  reached: number[],
): void {
  if (member.computed) {
    for (const branch of reached) {
      wrap(host, member.property, `, ${branch}, 1)`);
    }
    return;
  }

  let key = JSON.stringify((member.property as ESTree.IdentifierName).name);
  for (const branch of reached) {
    key = `${host.varName}_oc(${key}, ${branch}, 1)`;
  }
  host.s.overwrite(member.object.end, member.end, `[${key}]`);
}
