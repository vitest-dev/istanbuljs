/*
 * Resolves the variables whose value is known for MC/DC, so that a fallback like
 * `defaultLookup` in `options.lookup || defaultLookup` is not a condition when it's a function
 * declaration, like a function expression in its place would not be. A condition that can
 * never be falsy can't have an independence pair.
 *
 * Only the names declared once in the program and never assigned are resolved, and only in
 * the scope of their declaration. A declaration in an unrelated scope leaves the name
 * unresolved too, but that only keeps the variable as a condition. Resolving a variable to a
 * wrong value would remove a real condition, so anything unclear is left unresolved.
 */
import type { ESTree } from "rolldown/utils";

import { isFunction, unwrap } from "./ast";

type Node = ESTree.Node;

/**
 * the known value of a variable: `"truthy"` for functions and classes, or the initializer of
 * a `const` declaration, whose truthiness may be known
 */
export type BindingValue = "truthy" | Node;

/** an identifier node, a reference to a variable when it's an expression */
export type Identifier = Extract<Node, { type: "Identifier" }>;

interface Declaration {
  /** the node that contains the references to the declaration */
  scope: Node;
  value: BindingValue | null;
}

interface Bindings {
  declarations: Map<string, Declaration[]>;
  /** the names that are assigned anywhere in the program */
  assigned: Set<string>;
  parents: WeakMap<Node, Node>;
  /** `with` statements and direct `eval()` calls can create and change any variable */
  dynamic: boolean;
}

const bindingsCache = new WeakMap<ESTree.Program, Bindings>();

/**
 * The known value of the variable that `identifier` refers to, or `undefined` when the
 * variable can have any value.
 *
 * @param identifier - a reference to a variable in `program`
 */
export function bindingValue(
  identifier: Identifier,
  program: ESTree.Program,
): BindingValue | undefined {
  const { declarations, assigned, parents, dynamic } = bindingsOf(program);
  const candidates = declarations.get(identifier.name);

  // `arguments` is the arguments object in functions, whatever is declared outside of them
  if (
    dynamic ||
    candidates?.length !== 1 ||
    assigned.has(identifier.name) ||
    identifier.name === "arguments"
  ) {
    return undefined;
  }

  const [{ scope, value }] = candidates;

  let child: Node = identifier;
  for (let node = parents.get(identifier); node; child = node, node = parents.get(node)) {
    // the discriminant of a `switch` is outside the scope of its cases
    if (node === scope && !(node.type === "SwitchStatement" && node.discriminant === child)) {
      return value ?? undefined;
    }
  }

  // a global variable with the same name
  return undefined;
}

/** the number of declarations of variables named `name` in `program`, in any scope */
export function declarationCount(name: string, program: ESTree.Program): number {
  return bindingsOf(program).declarations.get(name)?.length ?? 0;
}

/**
 * Whether a variable named `name` may be declared in `program`, in any scope, or created by
 * `with` or `eval()`.
 */
export function isDeclared(name: string, program: ESTree.Program): boolean {
  const { declarations, dynamic } = bindingsOf(program);
  return dynamic || declarations.has(name);
}

function bindingsOf(program: ESTree.Program): Bindings {
  let bindings = bindingsCache.get(program);

  if (!bindings) {
    bindings = collectBindings(program);
    bindingsCache.set(program, bindings);
  }

  return bindings;
}

function collectBindings(program: ESTree.Program): Bindings {
  const bindings: Bindings = {
    declarations: new Map(),
    assigned: new Set(),
    parents: new WeakMap(),
    dynamic: false,
  };
  const ancestors: Node[] = [];

  const declare = (name: string, scope: Node, value: BindingValue | null = null): void => {
    const declarations = bindings.declarations.get(name);
    if (declarations) {
      declarations.push({ scope, value });
    } else {
      bindings.declarations.set(name, [{ scope, value }]);
    }
  };

  const namesOf = (pattern: Node | null | undefined, add: (name: string) => void): void => {
    switch (pattern?.type) {
      case "Identifier":
        add(pattern.name);
        break;
      case "ObjectPattern":
        pattern.properties.forEach((p) => namesOf(p.type === "RestElement" ? p : p.value, add));
        break;
      case "ArrayPattern":
        pattern.elements.forEach((element) => namesOf(element, add));
        break;
      case "AssignmentPattern":
        namesOf(pattern.left, add);
        break;
      case "RestElement":
        namesOf(pattern.argument, add);
        break;
    }
  };

  const assign = (pattern: Node | null | undefined): void =>
    namesOf(pattern, (name) => bindings.assigned.add(name));

  // the ancestor whose `let`, `const` and `class` declarations the node can see
  const blockScope = (): Node => {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const type = ancestors[i].type;
      if (
        type === "Program" ||
        type === "BlockStatement" ||
        type === "StaticBlock" ||
        type === "SwitchStatement" ||
        type === "ForStatement" ||
        type === "ForInStatement" ||
        type === "ForOfStatement"
      ) {
        return ancestors[i];
      }
    }
    return program;
  };

  // the ancestor whose `var` declarations the node can see
  const varScope = (): Node => {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const node = ancestors[i];
      if (node.type === "Program" || node.type === "StaticBlock" || isFunction(node)) {
        return node;
      }
    }
    return program;
  };

  const visit = (node: Node): void => {
    const parent = ancestors[ancestors.length - 1];

    switch (node.type) {
      case "ImportDeclaration":
        node.specifiers.forEach((specifier) => declare(specifier.local.name, program));
        return;
      case "VariableDeclaration": {
        const isLexical = node.kind !== "var";
        // a declaration in the head of a `for` loop is in the scope of the loop
        const scope = isLexical ? blockScope() : varScope();
        for (const declarator of node.declarations) {
          const value =
            node.kind === "const" && declarator.id.type === "Identifier" ? declarator.init : null;
          namesOf(declarator.id, (name) => declare(name, scope, value ?? null));
        }
        break;
      }
      case "FunctionDeclaration": {
        if (node.id) {
          // `export function f() {}` and `export default function f() {}`
          const container =
            parent?.type === "ExportNamedDeclaration" || parent?.type === "ExportDefaultDeclaration"
              ? ancestors[ancestors.length - 2]
              : parent;
          const scope = blockScope();
          // A function declared in a block is also assigned to a `var` of the function
          // around it in scripts, when the block runs. Only the declarations at the top of
          // a function or the program are always initialized. The ones at the top of a
          // script are properties of the global object, which other scripts can assign.
          const isTopLevel =
            (container?.type === "Program" && program.sourceType === "module") ||
            (container?.type === "BlockStatement" && isFunction(ancestors[ancestors.length - 2]));
          declare(node.id.name, scope, isTopLevel ? "truthy" : null);
        }
        node.params.forEach((param) => namesOf(param, (name) => declare(name, node)));
        break;
      }
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        // the name of a function expression is read-only, and visible only in it
        if (node.type === "FunctionExpression" && node.id) {
          declare(node.id.name, node, "truthy");
        }
        node.params.forEach((param) => namesOf(param, (name) => declare(name, node)));
        break;
      case "ClassDeclaration":
        if (node.id) {
          // A class at the top of a script is a global variable, which other scripts can
          // assign. Only its name in the class itself is always the class.
          const isGlobal = parent?.type === "Program" && program.sourceType !== "module";
          declare(node.id.name, isGlobal ? node : blockScope(), "truthy");
        }
        break;
      case "ClassExpression":
        if (node.id) {
          declare(node.id.name, node, "truthy");
        }
        break;
      case "CatchClause":
        namesOf(node.param, (name) => declare(name, node));
        break;
      case "AssignmentExpression":
        assign(node.left);
        break;
      case "UpdateExpression":
        assign(node.argument);
        break;
      case "ForInStatement":
      case "ForOfStatement":
        if (node.left.type !== "VariableDeclaration") {
          assign(node.left);
        }
        break;
      case "WithStatement":
        bindings.dynamic = true;
        break;
      case "CallExpression": {
        const callee = unwrap(node.callee);
        if (callee.type === "Identifier" && callee.name === "eval") {
          bindings.dynamic = true;
        }
        break;
      }
    }

    ancestors.push(node);

    for (const key in node) {
      const child = (node as any)[key];
      if (key === "parent" || !child || typeof child !== "object") {
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item.type === "string") {
            bindings.parents.set(item, node);
            visit(item);
          }
        }
      } else if (typeof child.type === "string") {
        bindings.parents.set(child, node);
        visit(child);
      }
    }

    ancestors.pop();
  };

  visit(program);
  return bindings;
}
