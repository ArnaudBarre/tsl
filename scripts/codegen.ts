/**
 * Generates src/ast.ts and src/visitorEntries.ts from the AST declarations of
 * the TypeScript package (node_modules/typescript/dist/ast/*.d.ts).
 *
 * TS 7 declares broad categories as base interfaces (`Expression = ExpressionBase`).
 * The generated types turn every base interface into the union of the nodes that
 * extend it, and give every node a `parent` typed as the union of the nodes that
 * can contain it, so that narrowing on `node.kind` and `node.parent.kind` works.
 *
 * Run with node: `node scripts/codegen.ts [--check]`
 */
import assert from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { format } from "oxfmt";
import {
  type InterfaceDeclaration,
  isArrayTypeNode,
  isIdentifier,
  isInterfaceDeclaration,
  isMethodSignatureDeclaration,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isQualifiedName,
  isTypeAliasDeclaration,
  isTypeOperatorNode,
  isTypeReferenceNode,
  isUnionTypeNode,
  type PropertySignatureDeclaration,
  type TypeAliasDeclaration,
  type TypeElement,
  type TypeNode,
  type TypeReferenceNode,
} from "typescript/ast";
import { API } from "typescript/sync";

const api = new API({ cwd: process.cwd() });
const interfaces = new Map<string, InterfaceDeclaration>();
const aliases = new Map<string, TypeAliasDeclaration>();
for (const file of ["ast.generated.d.ts", "ast.d.ts"]) {
  const path = `node_modules/typescript/dist/ast/${file}`;
  const { sourceFile } = api.createSourceFile(
    path,
    readFileSync(path, "utf-8"),
  );
  for (const s of sourceFile.statements) {
    if (isInterfaceDeclaration(s)) {
      assert(!interfaces.has(s.name.text), `Duplicate ${s.name.text}`);
      interfaces.set(s.name.text, s);
    } else if (isTypeAliasDeclaration(s)) {
      aliases.set(s.name.text, s);
    }
  }
}

/* Helpers on declarations */

const heritageOf = (i: InterfaceDeclaration) =>
  (i.heritageClauses ?? []).flatMap((h) =>
    h.types.map((t) => t.getText().replace(/<.*/s, "")),
  );

const memberNameOf = (m: TypeElement) =>
  isPropertySignatureDeclaration(m) || isMethodSignatureDeclaration(m)
    ? m.name.getText()
    : undefined;

/** Own + inherited members, without the base Node API */
const membersOf = (
  name: string,
  acc = new Map<string, TypeElement>(),
): Map<string, TypeElement> => {
  const i = interfaces.get(name);
  if (!i || name === "Node") return acc;
  for (const m of i.members) {
    const memberName = memberNameOf(m);
    if (memberName === undefined || acc.has(memberName)) continue;
    acc.set(memberName, m);
  }
  for (const parent of heritageOf(i)) membersOf(parent, acc);
  return acc;
};

const skippedMembers = new Set(["kind", "parent", "flags", "jsDoc"]);

/** `kind` type text of an interface, undefined for base interfaces */
const kindOf = (name: string): string | undefined => {
  const kind = membersOf(name).get("kind");
  if (!kind) return undefined;
  assert(isPropertySignatureDeclaration(kind) && kind.type, `kind of ${name}`);
  return kind.type.getText();
};

/** Expand a pure SyntaxKind union alias (like KeywordTypeSyntaxKind) */
const expandKinds = (text: string): string[] => {
  if (text.startsWith("SyntaxKind.")) return [text];
  const alias = aliases.get(text);
  assert(alias, `Unknown kind alias ${text}`);
  const types = isUnionTypeNode(alias.type) ? alias.type.types : [alias.type];
  return types.flatMap((t) => expandKinds(t.getText()));
};

/** Aliases like `NullLiteral = KeywordExpression<SyntaxKind.NullKeyword>` */
const instanceAliases = new Map<string, string>(); // "G<SyntaxKind.K>" -> alias
for (const [name, alias] of aliases) {
  if (
    isTypeReferenceNode(alias.type)
    && alias.type.typeArguments !== undefined
  ) {
    instanceAliases.set(alias.type.getText(), name);
  }
}

/* Walk */

type NodePart = { type: "node"; name: string; kind: string };
type UnionPart = { type: "union"; name: string; values: string[] };
const outputParts: (NodePart | UnionPart)[] = [];
const visited = new Set<string>();
/** [container, contained]: contained can be a direct child of container */
const allLinks: [string, string][] = [];
const nodes = new Set<string>();
const unions: UnionPart[] = [];
const nodeMembers = new Map<string, string[]>();

const addUnion = (name: string, values: string[]) => {
  const part: UnionPart = { type: "union", name, values };
  outputParts.push(part);
  unions.push(part);
  for (const value of values) {
    allLinks.push([name, value]);
    visitType(value);
  }
};

/** Name of the node for an instance of a generic node interface */
const instanceName = (generic: string, kind: string) =>
  instanceAliases.get(`${generic}<${kind}>`) ?? kind.replace("SyntaxKind.", "");

const addNode = (name: string, kind: string, generic?: string) => {
  outputParts.push({ type: "node", name, kind });
  nodes.add(name);
  const members: string[] = [];
  for (const [memberName, m] of membersOf(generic ?? name)) {
    // Brands (_expressionBrand) are kept so that nodes are assignable to typescript/ast types
    if (skippedMembers.has(memberName)) continue;
    members.push(m.getText());
    if (isPropertySignatureDeclaration(m)) {
      assert(m.type, `${name}.${memberName} has no type`);
      for (const ref of getTypeRefs(m)) {
        allLinks.push([name, ref]);
        visitType(ref);
      }
    } else {
      assert(isMethodSignatureDeclaration(m), `${name}.${memberName}`);
    }
  }
  nodeMembers.set(name, members);
};

/** Names of the AST types referenced by a property, through NodeArray, unions, arrays */
const getTypeRefs = (m: PropertySignatureDeclaration): string[] => {
  const refs: string[] = [];
  const handleRef = (ref: TypeReferenceNode) => {
    if (isQualifiedName(ref.typeName)) return; // SyntaxKind.X
    const name = ref.typeName.text;
    if (name === "NodeArray") {
      assert(ref.typeArguments?.length === 1);
      handleType(ref.typeArguments[0]);
    } else if (isAstType(name)) {
      refs.push(name);
    }
  };
  const handleType = (typeNode: TypeNode) => {
    if (isTypeReferenceNode(typeNode)) handleRef(typeNode);
    else if (isUnionTypeNode(typeNode)) typeNode.types.forEach(handleType);
    else if (isParenthesizedTypeNode(typeNode)) handleType(typeNode.type);
    else if (isTypeOperatorNode(typeNode)) handleType(typeNode.type);
    else if (isArrayTypeNode(typeNode)) handleType(typeNode.elementType);
  };
  handleType(m.type!);
  return refs;
};

/** Whether a declared type name resolves (at least partly) to AST nodes */
const astTypeCache = new Map<string, boolean>();
const isAstType = (name: string): boolean => {
  if (name === "Node" || name === "NodeArray") return false;
  if (genericInstances.has(name)) return true;
  const cached = astTypeCache.get(name);
  if (cached !== undefined) return cached;
  astTypeCache.set(name, false); // cycles
  let result = false;
  if (interfaces.has(name)) {
    result = kindOf(name) !== undefined || subtypesOf(name).length > 0;
  } else {
    const alias = aliases.get(name);
    if (alias) {
      const types = isUnionTypeNode(alias.type)
        ? alias.type.types
        : [alias.type];
      result = types.some(
        (t) =>
          isTypeReferenceNode(t)
          && isIdentifier(t.typeName)
          && (isAstType(t.typeName.text)
            || (interfaces.has(t.typeName.text)
              && kindOf(t.typeName.text) !== undefined)),
      );
    }
  }
  astTypeCache.set(name, result);
  return result;
};

/** Interfaces declared in ast.d.ts that refine a generated node with brands */
const isRefinement = (name: string) => {
  const i = interfaces.get(name);
  if (!i) return false;
  const kind = kindOf(name);
  return (
    kind !== undefined
    && !i.members.some((m) => memberNameOf(m) === "kind")
    && heritageOf(i).some((h) => kindOf(h) === kind)
  );
};

/** Direct sub-types of a base interface, generic node interfaces expanded */
const subtypesOf = (base: string): string[] =>
  [...interfaces]
    .filter(([name, i]) => heritageOf(i).includes(base) && !isRefinement(name))
    .flatMap(([name, i]) => {
      if (i.typeParameters === undefined) return [name];
      // KeywordTypeNode<TKind extends KeywordTypeSyntaxKind = ...>
      const param = i.typeParameters[0];
      assert(param.constraint, `${name} type parameter`);
      return expandKinds(param.constraint.getText()).map((kind) =>
        instanceName(name, kind),
      );
    });

/** Generic instances reachable by name, e.g. AnyKeyword -> KeywordTypeNode */
const genericInstances = new Map<string, { generic: string; kind: string }>();
for (const [name, i] of interfaces) {
  if (i.typeParameters === undefined || name === "Token") continue;
  const param = i.typeParameters[0];
  if (!param.constraint || kindOf(name) !== param.name.text) continue;
  for (const kind of expandKinds(param.constraint.getText())) {
    genericInstances.set(instanceName(name, kind), { generic: name, kind });
  }
}

function visitType(name: string): void {
  if (visited.has(name)) return;
  visited.add(name);

  const instance = genericInstances.get(name);
  if (instance) {
    addNode(name, instance.kind, instance.generic);
    return;
  }

  const alias = aliases.get(name);
  if (alias) {
    const t = alias.type;
    if (isUnionTypeNode(t)) {
      addUnion(
        name,
        t.types.map((el) => {
          assert(isTypeReferenceNode(el), `${name}: ${el.getText()}`);
          return el.getText();
        }),
      );
    } else if (isTypeReferenceNode(t) && t.typeArguments !== undefined) {
      // Token<SyntaxKind.AsteriskToken>, Token<BinaryOperator>
      assert(t.typeArguments.length === 1, name);
      addNode(name, t.typeArguments[0].getText(), t.typeName.getText());
    } else if (isTypeReferenceNode(t)) {
      addUnion(name, [t.getText()]);
    } else {
      throw new Error(`Unexpected alias ${name} = ${t.getText()}`);
    }
    return;
  }

  assert(interfaces.has(name), `Unknown type ${name}`);
  const kind = kindOf(name);
  if (kind === undefined) {
    const values = subtypesOf(name);
    assert(values.length > 0, `${name} has no subtypes`);
    addUnion(name, values);
  } else {
    addNode(name, kind);
  }
}

visitType("SourceFile");

/* Visitor entries: one node per SyntaxKind */

const kindToNode = new Map<string, string>();
const nodeParts = outputParts.filter((p): p is NodePart => p.type === "node");
for (const part of nodeParts) {
  if (!part.kind.startsWith("SyntaxKind.")) continue; // Token<BinaryOperator>
  const existing = kindToNode.get(part.kind);
  // Refinements from ast.d.ts (JsxTagNamePropertyAccess) share the kind of a node
  if (existing === undefined || isRefinement(existing)) {
    kindToNode.set(part.kind, part.name);
  } else {
    assert(isRefinement(part.name), `${part.kind}: ${existing}, ${part.name}`);
  }
}
const visitorNodes = [...kindToNode]
  .map(([kind, node]) => ({ kind: kind.replace("SyntaxKind.", ""), node }))
  .sort((a, b) => a.node.localeCompare(b.node));

/* Parents */

const getParents = (name: string, seen = new Set<string>()): Set<string> => {
  const parents = new Set<string>();
  for (const [container, contained] of allLinks) {
    if (contained !== name) continue;
    if (nodes.has(container)) {
      parents.add(container);
    } else if (!seen.has(container)) {
      seen.add(container);
      getParents(container, seen).forEach((p) => parents.add(p));
    }
  }
  return parents;
};

/** Flattened node names of a union */
const unionNodes = (name: string, acc = new Set<string>()): Set<string> => {
  if (nodes.has(name)) {
    acc.add(name);
    return acc;
  }
  const union = unions.find((u) => u.name === name);
  if (union && !acc.has(`#${name}`)) {
    acc.add(`#${name}`);
    for (const v of union.values) unionNodes(v, acc);
  }
  return acc;
};
const unionNodeSets = unions
  .map((u) => ({
    name: u.name,
    nodes: [...unionNodes(u.name)].filter((n) => !n.startsWith("#")),
  }))
  .filter((u) => u.nodes.length > 1)
  // Biggest first, so that parents use the broadest category available
  .sort((a, b) => b.nodes.length - a.nodes.length);

/** Replace sets of parents by the unions that cover them */
const compressParents = (parents: Set<string>): string[] => {
  const remaining = new Set(parents);
  const result: string[] = [];
  for (const union of unionNodeSets) {
    if (union.nodes.every((n) => remaining.has(n))) {
      result.push(union.name);
      for (const n of union.nodes) remaining.delete(n);
    }
  }
  return [...result, ...[...remaining].sort()];
};

const factorisedParents = new Map<string, string>(); // joined parents -> alias
const factorisationOutput: string[] = [];
for (const name of ["Expression", "TypeNode", "Statement"]) {
  const joined = compressParents(getParents(name)).join(" | ");
  factorisedParents.set(joined, `${name}Parent`);
  factorisationOutput.push(`export type ${name}Parent = ${joined};`);
}
const getParentType = (name: string): string => {
  const parents = compressParents(getParents(name));
  assert(parents.length > 0, `${name} has no parent`);
  const joined = parents.join(" | ");
  return factorisedParents.get(joined) ?? joined;
};

/* Output */

let body = "";
for (const part of outputParts) {
  if (part.type === "union") {
    body += `export type ${part.name} = ${part.values.join(" | ")};\n`;
  } else {
    const parent =
      part.name === "SourceFile"
        ? "// parent is actually undefined, see comment for NullNode\nreadonly parent: NullNode;"
        : `readonly parent: ${getParentType(part.name)};`;
    body += `export interface ${part.name} extends Node {
  readonly kind: ${part.kind};
  ${parent}
  ${nodeMembers.get(part.name)!.join("\n  ")}
}\n`;
  }
}
body += `
/*
 * This node doesn't exist, it just here so that SourceFile.parent is
 * defined for compatibility with base types and is not Node to keep
 * narrowing working on node.parent.kind
 */
export interface NullNode extends Node {
  readonly kind: SyntaxKind.NullKeyword;
  readonly parent: NullNode;
}

export type AnyNode = ${[...nodes].sort().join(" | ")};

/* Unions here just for factorisation */
${factorisationOutput.join("\n")}

export type Visitor<Data = undefined> = {
${visitorNodes
  .flatMap((n) => [
    `  ${n.kind}?(context: Context<Data>, node: ${n.node}): void`,
    `  ${n.kind}_exit?(context: Context<Data>, node: ${n.node}): void`,
  ])
  .join("\n")}
};
`;

// Types used in members that are not AST nodes, imported from the TS package
const declared = new Set([
  ...outputParts.map((p) => p.name),
  ...factorisedParents.values(),
  "NullNode",
  "AnyNode",
  "Visitor",
]);
const typesText = [...nodeMembers.values(), nodeParts.map((p) => p.kind)]
  .flat()
  .join("\n");
const used = new Set(
  typesText
    .replaceAll(/\/\/.*|\/\*[^]*?\*\//g, "")
    .replaceAll(/SyntaxKind\.\w+/g, "SyntaxKind")
    .match(/\b[A-Z_]\w*\b/g),
);
const builtins = new Set(["Generator", "Readonly", "ReadonlyArray", "Record"]);
const imported = [...used]
  .filter((n) => !declared.has(n) && !builtins.has(n) && !/^_\w+Brand$/.test(n))
  .concat("Node", "NodeArray", "SyntaxKind")
  .sort();

const header = `/* Generated by scripts/codegen.ts from typescript/ast declarations */
/\* tsl-ignore */
import type { ${[...new Set(imported)].join(", ")} } from "typescript/ast";
import type { Context } from "./types.ts";

`;

const writeOrCheck = (path: string, content: string) => {
  if (process.argv.includes("--check")) {
    if (readFileSync(path, "utf-8") !== content) {
      console.error(`File ${path} is not up to date. Run codegen to update`);
      process.exitCode = 1;
    } else {
      console.log(`File ${path} is up to date`);
    }
  } else {
    writeFileSync(path, content);
  }
};

writeOrCheck(
  "src/ast.ts",
  (
    await format("src/ast.ts", header + body, {
      parser: "typescript",
      printWidth: 125,
    })
  ).code,
);

writeOrCheck(
  "src/visitorEntries.ts",
  `/* Generated */
import { SyntaxKind } from "typescript/ast";
import type { AST } from "./types.ts";

export const visitorEntries: [number, keyof AST.Visitor][] = [
${visitorNodes.map((n) => `  [SyntaxKind.${n.kind}, "${n.kind}"],`).join("\n")}
];
`,
);

api.close();
