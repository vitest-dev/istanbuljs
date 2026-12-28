/* the helpers for the AST nodes shared by the instrumenter modules */
import type { ESTree } from "rolldown/utils";

type Node = ESTree.Node;

/** skips the non-standard `ParenthesizedExpression` nodes, Babel's AST has none of them */
export function unwrap(node: Node): Node {
  while (node.type === "ParenthesizedExpression") {
    node = node.expression;
  }
  return node;
}

export function isFunction(
  node: Node | undefined,
): node is ESTree.Function | ESTree.ArrowFunctionExpression {
  return (
    node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  );
}
