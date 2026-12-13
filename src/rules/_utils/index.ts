import {
  type AssignmentOperator,
  type BinaryOperator,
  isTypeParameterDeclaration,
  type Node,
  type NodeArray,
  SyntaxKind,
} from "typescript/ast";
import {
  type LiteralType,
  type SymbolFlags,
  type Type,
  TypeFlags,
} from "typescript/sync";
import type { AnyNode, BinaryOperatorToken, ModifierLike } from "../../ast.ts";
import type { AST, Checker, Context, Rule, Suggestion } from "../../types.ts";
import {
  getOperatorPrecedence,
  OperatorPrecedence,
} from "./getOperatorPrecedence.ts";
import { isBuiltinSymbolLike } from "./isBuiltinSymbolLike.ts";

export const run = <T>(cb: () => T) => cb();

export const defineRule =
  <
    Options extends Record<string, unknown> | undefined = undefined,
    Data = undefined,
  >(
    fn: (options?: Options) => Rule<Data>,
  ) =>
  (options?: Options | "off") => {
    if (options === "off") {
      return { name: fn().name, visitor: {} } as Rule<unknown>;
    }
    return fn(options) as Rule<unknown>;
  };

const estreeLogicalOperator = [
  SyntaxKind.BarBarToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.QuestionQuestionToken,
];
export const isLogicalExpression = (token: BinaryOperatorToken) =>
  estreeLogicalOperator.includes(token.kind);

const estreeLiteral = [
  SyntaxKind.StringLiteral,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.RegularExpressionLiteral,
];
export const isLiteralKind = (kind: SyntaxKind) => estreeLiteral.includes(kind);

const functionTypes = [
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
];
export const isFunction = (
  node: AnyNode,
): node is
  | AST.ArrowFunction
  | AST.FunctionDeclaration
  | AST.FunctionExpression => functionTypes.includes(node.kind);

// Map to check exhaustiveness
const assignmentOperatorsMap: Record<AssignmentOperator, AssignmentOperator> = {
  [SyntaxKind.EqualsToken]: SyntaxKind.EqualsToken,
  [SyntaxKind.PlusEqualsToken]: SyntaxKind.PlusEqualsToken,
  [SyntaxKind.MinusEqualsToken]: SyntaxKind.MinusEqualsToken,
  [SyntaxKind.AsteriskAsteriskEqualsToken]:
    SyntaxKind.AsteriskAsteriskEqualsToken,
  [SyntaxKind.AsteriskEqualsToken]: SyntaxKind.AsteriskEqualsToken,
  [SyntaxKind.SlashEqualsToken]: SyntaxKind.SlashEqualsToken,
  [SyntaxKind.PercentEqualsToken]: SyntaxKind.PercentEqualsToken,
  [SyntaxKind.AmpersandEqualsToken]: SyntaxKind.AmpersandEqualsToken,
  [SyntaxKind.BarEqualsToken]: SyntaxKind.BarEqualsToken,
  [SyntaxKind.CaretEqualsToken]: SyntaxKind.CaretEqualsToken,
  [SyntaxKind.LessThanLessThanEqualsToken]:
    SyntaxKind.LessThanLessThanEqualsToken,
  [SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken]:
    SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  [SyntaxKind.GreaterThanGreaterThanEqualsToken]:
    SyntaxKind.GreaterThanGreaterThanEqualsToken,
  [SyntaxKind.BarBarEqualsToken]: SyntaxKind.BarBarEqualsToken,
  [SyntaxKind.AmpersandAmpersandEqualsToken]:
    SyntaxKind.AmpersandAmpersandEqualsToken,
  [SyntaxKind.QuestionQuestionEqualsToken]:
    SyntaxKind.QuestionQuestionEqualsToken,
};
const assignmentOperators = Object.values(
  assignmentOperatorsMap,
) as BinaryOperator[];
export const isAssignmentExpression = (token: BinaryOperatorToken) =>
  assignmentOperators.includes(token.kind);

export function getParentFunctionNode(
  node: AST.AnyNode,
):
  | AST.ArrowFunction
  | AST.FunctionDeclaration
  | AST.FunctionExpression
  | AST.MethodDeclaration
  | null {
  let current = node.parent;
  // tsl-ignore core/noUnnecessaryCondition, core/strictBooleanExpressions
  while (current) {
    if (
      current.kind === SyntaxKind.ArrowFunction
      || current.kind === SyntaxKind.FunctionDeclaration
      || current.kind === SyntaxKind.MethodDeclaration
      || current.kind === SyntaxKind.FunctionExpression
    ) {
      return current;
    }

    current = current.parent;
  }

  // this shouldn't happen in correct code, but someone may attempt to parse bad code
  // the parser won't error, so we shouldn't throw here
  return null;
}

const ARRAY_PREDICATE_FUNCTIONS = [
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "some",
];
export function isArrayMethodCallWithPredicate(
  context: Context,
  node: AST.CallExpression,
): boolean {
  if (node.expression.kind !== SyntaxKind.PropertyAccessExpression) {
    return false;
  }

  if (node.expression.name.kind !== SyntaxKind.Identifier) {
    return false;
  }

  if (!ARRAY_PREDICATE_FUNCTIONS.includes(node.expression.name.text)) {
    return false;
  }

  const type = context.utils.getConstrainedTypeAtLocation(
    node.expression.expression,
  );
  return context.utils
    .unionConstituents(type)
    .flatMap((part) => context.utils.intersectionConstituents(part))
    .some(
      (t) => context.checker.isArrayType(t) || context.checker.isTupleType(t),
    );
}

export const hasModifier = (
  node: { readonly modifiers?: NodeArray<ModifierLike> },
  modifier: ModifierLike["kind"],
) => node.modifiers?.some((m) => m.kind === modifier) ?? false;

/**
 * Get the type name of a given type.
 * @param typeChecker The context sensitive TypeScript TypeChecker.
 * @param type The type to get the name of.
 */
export function getTypeName(typeChecker: Checker, type: Type): string {
  // It handles `string` and string literal types as string.
  if ((type.flags & TypeFlags.StringLike) !== 0) {
    return "string";
  }

  // If the type is a type parameter which extends primitive string types,
  // but it was not recognized as a string like. So check the constraint
  // type of the type parameter.
  if ((type.flags & TypeFlags.TypeParameter) !== 0) {
    // `type.getConstraint()` method doesn't return the constraint type of
    // the type parameter for some reason. So this gets the constraint type
    // via AST.
    const typeParamDecl = type.getSymbol()?.declarations.at(0)?.resolve();
    if (
      typeParamDecl != null
      && isTypeParameterDeclaration(typeParamDecl)
      && typeParamDecl.constraint != null
    ) {
      return getTypeName(
        typeChecker,
        typeChecker.getTypeFromTypeNode(typeParamDecl.constraint),
      );
    }
  }

  // If the type is a union and all types in the union are string like,
  // return `string`. For example:
  // - `"a" | "b"` is string.
  // - `string | string[]` is not string.
  if (
    type.isUnionType()
    && type
      .getTypes()
      .map((value) => getTypeName(typeChecker, value))
      .every((t) => t === "string")
  ) {
    return "string";
  }

  // If the type is an intersection and a type in the intersection is string
  // like, return `string`. For example: `string & {__htmlEscaped: void}`
  if (
    type.isIntersectionType()
    && type
      .getTypes()
      .map((value) => getTypeName(typeChecker, value))
      .some((t) => t === "string")
  ) {
    return "string";
  }

  return typeChecker.typeToString(type);
}

export function isConstAssertion(node: AST.TypeNode): boolean {
  return (
    node.kind === SyntaxKind.TypeReference
    && node.typeName.kind === SyntaxKind.Identifier
    && node.typeName.text === "const"
  );
}

/**
 * Returns the contextual type of a given node.
 * Contextual type is the type of the target the node is going into.
 * i.e. the type of a called function's parameter, or the defined type of a variable declaration
 */
export function getContextualType(
  context: Context,
  node: AST.Expression,
): Type | undefined {
  const parent = node.parent;

  if (
    parent.kind === SyntaxKind.CallExpression
    || parent.kind === SyntaxKind.NewExpression
  ) {
    if (node === parent.expression) {
      // is the callee, so has no contextual type
      return;
    }
  } else if (
    parent.kind === SyntaxKind.VariableDeclaration
    || parent.kind === SyntaxKind.PropertyDeclaration
    || parent.kind === SyntaxKind.Parameter
  ) {
    return parent.type
      ? context.checker.getTypeFromTypeNode(parent.type)
      : undefined;
  } else if (parent.kind === SyntaxKind.JsxExpression) {
    return context.checker.getContextualType(parent);
  } else if (
    parent.kind === SyntaxKind.PropertyAssignment
    && node.kind === SyntaxKind.Identifier
  ) {
    return context.checker.getContextualType(node);
  } else if (
    parent.kind === SyntaxKind.BinaryExpression
    && parent.operatorToken.kind === SyntaxKind.EqualsToken
    && parent.right === node
  ) {
    // is RHS of assignment
    return context.checker.getTypeAtLocation(parent.left);
  } else if (
    ![SyntaxKind.TemplateSpan, SyntaxKind.JsxExpression].includes(parent.kind)
  ) {
    // parent is not something we know we can get the contextual type of
    return;
  }
  // TODO - support return statement checking

  return context.checker.getContextualType(node);
}

export function isReferenceToGlobalFunction(
  context: Context,
  node: AnyNode,
): boolean {
  const symbol = context.checker.getSymbolAtLocation(node);

  // If we can't find a symbol, assume it's global
  if (!symbol) return true;

  // If there are no declarations, it's likely global
  if (symbol.declarations.length === 0) return true;

  return symbol.declarations.some((decl) => isDeclarationFile(decl.path));
}

export function isHigherPrecedenceThanUnary(node: AST.AnyNode): boolean {
  const operator =
    node.kind === SyntaxKind.BinaryExpression
      ? node.operatorToken.kind
      : SyntaxKind.Unknown;
  return getOperatorPrecedence(node.kind, operator) > OperatorPrecedence.Unary;
}

export function addAwait(node: AST.AnyNode): Suggestion["changes"] {
  const changes: Suggestion["changes"] = [];
  if (isHigherPrecedenceThanUnary(node)) {
    changes.push({ start: node.getStart(), length: 0, newText: "await " });
  } else {
    changes.push({ start: node.getStart(), length: 0, newText: "await (" });
    changes.push({ start: node.getEnd(), length: 0, newText: ")" });
  }
  return changes;
}

export const isDeclarationFile = (path: string) =>
  /\.d\.([cm]?ts|[^./]+\.ts)$/.test(path);

const identifierRE = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u;
/*** Indicates whether identifiers require the use of quotation marks when accessing property definitions and dot notation. */
export const requiresQuoting = (name: string): boolean =>
  !identifierRE.test(name);

export function typeHasFlag(type: Type, flag: TypeFlags): boolean {
  return (type.flags & flag) !== 0;
}
export function typeOrUnionHasFlag(type: Type, flag: TypeFlags): boolean {
  if (!type.isUnionType()) return (type.flags & flag) !== 0;
  let flags: TypeFlags = TypeFlags.None;
  for (const t of type.getTypes()) flags |= t.flags;
  return (flags & flag) !== 0;
}
export function typeHasSymbolFlag(type: Type, flag: SymbolFlags): boolean {
  const symbol = type.getSymbol();
  if (!symbol) return false;
  return (symbol.flags & flag) !== 0;
}

export function isTypeRecurser(
  type: Type,
  predicate: (t: Type) => boolean,
): boolean {
  if (type.isUnionType() || type.isIntersectionType()) {
    return type.getTypes().some((t) => isTypeRecurser(t, predicate));
  }

  return predicate(type);
}

export const getValueOfLiteralType = (
  type: LiteralType,
): bigint | number | string | boolean => type.value;

export function isPromiseLike(
  context: Context,
  node: Node,
  type?: Type,
): boolean {
  type ??= context.checker.getTypeAtLocation(node);

  return context.utils
    .unionConstituents(context.checker.getApparentType(type))
    .some((typePart) => isBuiltinSymbolLike(context, typePart, "Promise"));
}
