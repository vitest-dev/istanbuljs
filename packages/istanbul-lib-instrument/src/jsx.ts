/*
 * Recognizes JSX elements in transformed code for MC/DC. An element is always truthy, so in
 * `isOpen && <Modal />` only `isOpen` is a condition. The instrumented code has usually been
 * transformed already, and the element is a call to the JSX runtime:
 *
 *   import { jsxDEV as _jsxDEV } from "react/jsx-dev-runtime";
 *   isOpen && _jsxDEV(Modal, {});
 *
 * The calls are recognized by the module they are imported from, not by their names. The
 * compilers rename the imports, and the module is the one thing every compiler agrees on.
 */
import type { ESTree } from "rolldown/utils";

type Node = ESTree.Node;

/** a binding created by an `import` declaration */
interface ImportBinding {
  source: string;
  /** the imported name, `default` or `*` for a namespace import */
  imported: string;
}

/** the imports of a program that are not declared again anywhere in it */
type Imports = Map<string, ImportBinding>;

/** an entry of the `jsxSources` option */
interface JsxSource {
  source: string;
  /** the export that creates elements, every export of the module when undefined */
  imported?: string;
}

// the modules of the automatic JSX runtime, e.g. `react/jsx-runtime` or `preact/jsx-dev-runtime`
const JSX_RUNTIME_RE = /\/jsx-(?:dev-)?runtime$/;

const importsCache = new WeakMap<ESTree.Program, Imports>();
const sourcesCache = new Map<string, JsxSource>();

/**
 * Whether the node creates a JSX element, which is always truthy: a JSX element itself, or a
 * call to a function imported from a JSX runtime module, one whose name ends with
 * `/jsx-runtime` or `/jsx-dev-runtime`, or from one of `sources`.
 *
 * Each source is a module (`"my-ui/jsx-runtime"`), whose every export creates elements, or a
 * module and the export that creates elements (`"vue#createVNode"`). An export is also matched
 * when it's called through a default or namespace import, e.g. `React.createElement()` with
 * `"react#createElement"`.
 *
 * @param node - the node, its parentheses unwrapped
 * @param program - the program that contains the node
 * @param sources - the modules and exports that create elements, in addition to the JSX runtime
 */
export function isJsxElement(
  node: Node,
  program: ESTree.Program,
  sources: readonly string[] = [],
): boolean {
  if (node.type === "JSXElement" || node.type === "JSXFragment") {
    return true;
  }

  if (node.type !== "CallExpression") {
    return false;
  }

  let callee = unwrap(node.callee);

  // `(0, _jsxRuntime.jsx)()` calls without `this`
  if (callee.type === "SequenceExpression") {
    callee = unwrap(callee.expressions[callee.expressions.length - 1]);
  }

  let local: string;
  let property: string | undefined;

  if (callee.type === "Identifier") {
    local = callee.name;
  } else if (callee.type === "MemberExpression" && callee.object.type === "Identifier") {
    local = callee.object.name;
    property = memberName(callee);
    if (property === undefined) {
      return false;
    }
  } else {
    return false;
  }

  const binding = importsOf(program).get(local);

  if (!binding) {
    return false;
  }

  // a property of a namespace or default import, e.g. `React.createElement`
  if (property !== undefined) {
    if (binding.imported !== "*" && binding.imported !== "default") {
      return false;
    }
    return matches(binding.source, property, sources);
  }

  return matches(binding.source, binding.imported, sources);
}

function matches(source: string, imported: string, sources: readonly string[]): boolean {
  if (JSX_RUNTIME_RE.test(source)) {
    return true;
  }

  return sources.some((entry) => {
    const parsed = parseSource(entry);
    return (
      parsed.source === source && (parsed.imported === undefined || parsed.imported === imported)
    );
  });
}

// `module#export`, the `#` of subpath imports like `#ui/jsx` is part of the module
function parseSource(entry: string): JsxSource {
  let parsed = sourcesCache.get(entry);

  if (!parsed) {
    const index = entry.lastIndexOf("#");
    parsed =
      index > 0
        ? { source: entry.slice(0, index), imported: entry.slice(index + 1) }
        : { source: entry };
    sourcesCache.set(entry, parsed);
  }

  return parsed;
}

function memberName(node: ESTree.MemberExpression): string | undefined {
  if (!node.computed) {
    return node.property.type === "Identifier" ? node.property.name : undefined;
  }

  const property = unwrap(node.property);
  return property.type === "Literal" && typeof property.value === "string"
    ? property.value
    : undefined;
}

// The imports, except the ones whose names are declared again anywhere in the program. A
// declaration in an unrelated scope makes the import unrecognized too, but that only leaves
// its calls as conditions. The compilers generate unique names for the imports they add.
function importsOf(program: ESTree.Program): Imports {
  let imports = importsCache.get(program);

  if (imports) {
    return imports;
  }

  imports = new Map();

  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }

    for (const specifier of statement.specifiers) {
      let imported: string;

      if (specifier.type === "ImportNamespaceSpecifier") {
        imported = "*";
      } else if (specifier.type === "ImportDefaultSpecifier") {
        imported = "default";
      } else {
        imported =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : String(specifier.imported.value);
      }

      imports.set(specifier.local.name, { source: statement.source.value, imported });
    }
  }

  if (imports.size > 0) {
    for (const name of declaredNames(program)) {
      imports.delete(name);
    }
  }

  importsCache.set(program, imports);
  return imports;
}

// the names declared in the program, other than by `import` declarations
function declaredNames(program: ESTree.Program): Set<string> {
  const names = new Set<string>();

  const addPattern = (pattern: Node | null | undefined): void => {
    if (!pattern) {
      return;
    }
    switch (pattern.type) {
      case "Identifier":
        names.add(pattern.name);
        break;
      case "ObjectPattern":
        pattern.properties.forEach((p) => addPattern(p.type === "RestElement" ? p : p.value));
        break;
      case "ArrayPattern":
        pattern.elements.forEach(addPattern);
        break;
      case "AssignmentPattern":
        addPattern(pattern.left);
        break;
      case "RestElement":
        addPattern(pattern.argument);
        break;
    }
  };

  const visit = (node: Node): void => {
    switch (node.type) {
      case "ImportDeclaration":
        return;
      case "VariableDeclarator":
        addPattern(node.id);
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.type !== "ArrowFunctionExpression" && node.id) {
          names.add(node.id.name);
        }
        node.params.forEach(addPattern);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        if (node.id) {
          names.add(node.id.name);
        }
        break;
      case "CatchClause":
        addPattern(node.param);
        break;
    }

    for (const key in node) {
      const child = (node as any)[key];
      if (key === "parent" || !child || typeof child !== "object") {
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item.type === "string") {
            visit(item);
          }
        }
      } else if (typeof child.type === "string") {
        visit(child);
      }
    }
  };

  visit(program);
  return names;
}

// skip the non-standard `ParenthesizedExpression` nodes
function unwrap(node: Node): Node {
  while (node.type === "ParenthesizedExpression") {
    node = node.expression;
  }
  return node;
}
