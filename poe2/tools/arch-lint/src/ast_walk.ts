// SPDX-License-Identifier: GPL-3.0-only
import { type Node, VISITOR_KEYS } from "@babel/types";

/**
 * A node with where it sits: its parent, the parent's key holding it, and
 * whether it is part of a declaration's binding pattern (`const { a } = x`).
 */
export interface Visit {
  readonly node: Node;
  readonly parent: Node | null;
  readonly key: string;
  readonly inBinding: boolean;
}

// Where a declaration's binding pattern starts. Babel uses the same pattern
// nodes for assignment targets, which read and write existing names.
const BINDING_ROOT_KEYS: Readonly<Record<string, readonly string[]>> = {
  VariableDeclarator: ["id"],
  FunctionDeclaration: ["params"],
  FunctionExpression: ["params"],
  ArrowFunctionExpression: ["params"],
  ObjectMethod: ["params"],
  ClassMethod: ["params"],
  ClassPrivateMethod: ["params"],
  TSDeclareFunction: ["params"],
  TSDeclareMethod: ["params"],
  TSMethodSignature: ["params"],
  TSFunctionType: ["params"],
  TSConstructorType: ["params"],
  TSCallSignatureDeclaration: ["params"],
  TSConstructSignatureDeclaration: ["params"],
  TSIndexSignature: ["parameters"],
  CatchClause: ["param"],
  TSParameterProperty: ["parameter"],
};

// Pattern children that stay inside the binding; a default value does not.
const BINDING_PATTERN_KEYS: Readonly<Record<string, string>> = {
  ObjectPattern: "properties",
  ArrayPattern: "elements",
  ObjectProperty: "value",
  AssignmentPattern: "left",
  RestElement: "argument",
};

function childInBinding(parent: Visit, key: string): boolean {
  const type = parent.node.type;
  if (BINDING_ROOT_KEYS[type]?.includes(key) === true) {
    return true;
  }
  return parent.inBinding && BINDING_PATTERN_KEYS[type] === key;
}

// Keys whose Identifier children name a declaration, label or property rather
// than read a variable (binding patterns are tracked by Visit.inBinding).
const BINDING_KEYS: Readonly<Record<string, readonly string[]>> = {
  FunctionDeclaration: ["id"],
  FunctionExpression: ["id"],
  TSDeclareFunction: ["id"],
  ClassDeclaration: ["id"],
  ClassExpression: ["id"],
  TSInterfaceDeclaration: ["id"],
  TSTypeAliasDeclaration: ["id"],
  TSEnumDeclaration: ["id"],
  TSEnumMember: ["id"],
  TSModuleDeclaration: ["id"],
  TSTypeParameter: ["name"],
  TSImportEqualsDeclaration: ["id"],
  TSQualifiedName: ["right"],
  LabeledStatement: ["label"],
  BreakStatement: ["label"],
  ContinueStatement: ["label"],
  PrivateName: ["id"],
  TSMappedType: ["key"],
  TSNamedTupleMember: ["label"],
  TSImportType: ["qualifier"],
  ImportSpecifier: ["imported", "local"],
  ImportDefaultSpecifier: ["local"],
  ImportNamespaceSpecifier: ["local"],
  ExportSpecifier: ["local", "exported"],
  ExportNamespaceSpecifier: ["exported"],
  ExportDefaultSpecifier: ["exported"],
};

// Member-like nodes whose non-computed `key` is a property name.
const KEYED_MEMBER_TYPES: ReadonlySet<string> = new Set([
  "ObjectMethod",
  "ClassMethod",
  "ClassPrivateMethod",
  "ClassProperty",
  "ClassPrivateProperty",
  "ClassAccessorProperty",
  "TSPropertySignature",
  "TSMethodSignature",
  "TSDeclareMethod",
]);

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string"
  );
}

export function walk(root: Node, onNode: (visit: Visit) => void): void {
  const stack: Visit[] = [{ node: root, parent: null, key: "", inBinding: false }];
  for (let visit = stack.pop(); visit !== undefined; visit = stack.pop()) {
    onNode(visit);
    const { node } = visit;
    for (const key of VISITOR_KEYS[node.type] ?? []) {
      const child: unknown = Reflect.get(node, key);
      const children: readonly unknown[] = Array.isArray(child) ? child : [child];
      for (const item of children) {
        if (isNode(item)) {
          stack.push({ node: item, parent: node, key, inBinding: childInBinding(visit, key) });
        }
      }
    }
  }
}

function isComputed(node: Node): boolean {
  return Reflect.get(node, "computed") === true;
}

export function isNonReferenceIdentifier({ parent, key, inBinding }: Visit): boolean {
  if (inBinding) {
    return true;
  }
  if (parent === null) {
    return false;
  }
  if (
    (parent.type === "MemberExpression" || parent.type === "OptionalMemberExpression") &&
    key === "property"
  ) {
    return !isComputed(parent);
  }
  if (parent.type === "ObjectProperty") {
    return key === "key" && !isComputed(parent);
  }
  if (KEYED_MEMBER_TYPES.has(parent.type) && key === "key") {
    return !isComputed(parent);
  }
  return BINDING_KEYS[parent.type]?.includes(key) === true;
}
