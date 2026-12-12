import { SyntaxKind } from "typescript/ast";
import {
  type IntersectionType,
  type NodeHandle,
  ObjectFlags,
  type Type,
  TypeFlags,
  type TypeReference,
  type UnionType,
} from "typescript/sync";
import type { AST, Context } from "../../types.ts";
import { defineRule, getTypeName } from "../_utils/index.ts";
import {
  isIdentifierFromDefaultLibrary,
  isSymbolFromDefaultLibrary,
} from "../_utils/isBuiltinSymbolLike.ts";
import { isObjectFlagSet } from "../_utils/types.ts";

const defaultStringifications = {
  object: "Object's default stringification format ('[object Object]')",
  symbol: "Symbol's default stringification format ('Symbol()')",
};

export const messages = {
  baseArrayJoin: (params: {
    name: string;
    certainty: Exclude<Certainty, { kind: "always" }>;
  }) =>
    `Using \`join()\` for ${params.name} ${params.certainty.kind} use ${defaultStringifications[params.certainty.on]} when stringified.`,
  baseToString: (params: {
    name: string;
    certainty: Exclude<Certainty, { kind: "always" }>;
  }) =>
    `'${params.name}' ${params.certainty.kind} use ${defaultStringifications[params.certainty.on]} when stringified.`,
};

type Certainty =
  | { kind: "always" }
  | { kind: "will" | "may"; on: keyof typeof defaultStringifications };

export type NoBaseToStringOptions = {
  /**
   * Whether to also check values of type `unknown`
   * @default false
   */
  checkUnknown?: boolean;
  /**
   * List of type names to ignore.
   * @default ["Error", "RegExp", "URL", "URLSearchParams"]
   */
  ignoredTypeNames?: string[];
};
type ParsedOptions = {
  checkUnknown: boolean;
  ignoredTypeNames: string[];
};

// https://typescript-eslint.io/rules/no-base-to-string
export const noBaseToString = defineRule((_options?: NoBaseToStringOptions) => {
  const options: ParsedOptions = {
    checkUnknown: false,
    ignoredTypeNames: ["Error", "RegExp", "URL", "URLSearchParams"],
    ..._options,
  };
  return {
    name: "core/noBaseToString",
    visitor: {
      CallExpression(context, node) {
        if (
          isBuiltInStringCall(context, node)
          && node.arguments.length === 1
          && node.arguments[0].kind !== SyntaxKind.SpreadElement
        ) {
          checkExpression(context, options, node.arguments[0]);
        }
        if (
          node.expression.kind === SyntaxKind.PropertyAccessExpression
          && node.expression.name.kind === SyntaxKind.Identifier
        ) {
          if (node.expression.name.text === "join") {
            const type = context.utils.getConstrainedTypeAtLocation(
              node.expression.expression,
            );
            checkExpressionForArrayJoin(
              context,
              options,
              node.expression.expression,
              type,
            );
          }
          if (
            node.expression.name.text === "toString"
            || node.expression.name.text === "toLocaleString"
          ) {
            checkExpression(context, options, node.expression.expression);
          }
        }
      },
    },
  };
});

function checkExpression(
  context: Context,
  options: ParsedOptions,
  node: AST.Expression,
  type?: Type,
): void {
  if (node.kind === SyntaxKind.StringLiteral) {
    return;
  }
  const certainty = collectToStringCertainty(
    context,
    options,
    type ?? context.checker.getTypeAtLocation(node),
    new Set(),
  );
  if (certainty.kind === "always") {
    return;
  }

  context.report({
    node,
    message: messages.baseToString({
      name:
        node.kind === SyntaxKind.ParenthesizedExpression
          ? node.expression.getText()
          : node.getText(),
      certainty,
    }),
  });
}

function checkExpressionForArrayJoin(
  context: Context,
  options: ParsedOptions,
  node: AST.AnyNode,
  type: Type,
): void {
  const certainty = collectJoinCertainty(context, options, type, new Set());
  if (certainty.kind === "always") return;
  context.report({
    node,
    message: messages.baseArrayJoin({ name: node.getText(), certainty }),
  });
}

function collectUnionTypeCertainty(
  type: UnionType,
  collectSubTypeCertainty: (type: Type) => Certainty,
): Certainty {
  const certainties = type.getTypes().map((t) => collectSubTypeCertainty(t));
  let mixed = false;
  let warn = false;
  let hasObject = false;

  for (const certainty of certainties) {
    if (certainty.kind !== "will") mixed = true;
    if (certainty.kind !== "always") {
      warn = true;
      hasObject = certainty.on === "object";
    }
  }

  if (!warn) return { kind: "always" };

  return { kind: mixed ? "may" : "will", on: hasObject ? "object" : "symbol" };
}

function collectIntersectionTypeCertainty(
  type: IntersectionType,
  collectSubTypeCertainty: (type: Type) => Certainty,
): Certainty {
  let hasObject = false;
  for (const subType of type.getTypes()) {
    const subtypeUsefulness = collectSubTypeCertainty(subType);
    if (subtypeUsefulness.kind === "always") {
      return { kind: "always" };
    }
    if (subtypeUsefulness.on === "object") hasObject = true;
  }
  return { kind: "will", on: hasObject ? "object" : "symbol" };
}

function collectTupleCertainty(
  context: Context,
  options: ParsedOptions,
  type: TypeReference,
  visited: Set<Type>,
): Certainty {
  const typeArgs = context.checker.getTypeArguments(type);
  const certainties = typeArgs.map((t) =>
    collectToStringCertainty(context, options, t, visited),
  );
  const willCertaintiy = certainties.find(
    (certainty) => certainty.kind === "will",
  );
  if (willCertaintiy) return willCertaintiy;
  const mayCertainty = certainties.find(
    (certainty) => certainty.kind === "may",
  );
  if (mayCertainty) return mayCertainty;

  return { kind: "always" };
}

function collectArrayCertainty(
  context: Context,
  options: ParsedOptions,
  type: Type,
  visited: Set<Type>,
): Certainty {
  return collectToStringCertainty(
    context,
    options,
    type.getNumberIndexType()!,
    visited,
  );
}

function collectJoinCertainty(
  context: Context,
  options: ParsedOptions,
  type: Type,
  visited: Set<Type>,
): Certainty {
  if (type.isUnionType()) {
    return collectUnionTypeCertainty(type, (t) =>
      collectJoinCertainty(context, options, t, visited),
    );
  }

  if (type.isIntersectionType()) {
    return collectIntersectionTypeCertainty(type, (t) =>
      collectJoinCertainty(context, options, t, visited),
    );
  }

  if (context.checker.isTupleType(type)) {
    return collectTupleCertainty(context, options, type, visited);
  }

  if (context.checker.isArrayType(type)) {
    return collectArrayCertainty(context, options, type, visited);
  }

  return { kind: "always" };
}

function getBaseTypesForType(type: Type): readonly Type[] {
  if (!type.isObjectType()) return [];

  const interfaceTarget = type.isTypeReference() ? type.getTarget() : type;

  if (
    !isObjectFlagSet(interfaceTarget, ObjectFlags.Interface | ObjectFlags.Class)
  ) {
    return [];
  }

  return interfaceTarget.getBaseTypes() ?? [];
}

function isIgnoredTypeOrBase(
  context: Context,
  options: ParsedOptions,
  type: Type,
  seen = new Set<Type>(),
): boolean {
  if (seen.has(type)) return false; // Prevent infinite recursion on circular references
  seen.add(type);

  let typeName = getTypeName(context.checker, type);
  const genericIndex = typeName.indexOf("<");
  if (genericIndex !== -1) typeName = typeName.slice(0, genericIndex);
  return (
    options.ignoredTypeNames.includes(typeName)
    || getBaseTypesForType(type).some((base) =>
      isIgnoredTypeOrBase(context, options, base, seen),
    )
  );
}

function collectToStringCertainty(
  context: Context,
  options: ParsedOptions,
  type: Type,
  visited: Set<Type>,
): Certainty {
  if (visited.has(type)) {
    // don't report if this is a self referencing array or tuple type
    return { kind: "always" };
  }

  if (type.isTypeParameter()) {
    const constraint = type.getConstraint();
    if (constraint) {
      return collectToStringCertainty(context, options, constraint, visited);
    }
    // unconstrained generic means `unknown`
    return options.checkUnknown
      ? { kind: "may", on: "object" }
      : { kind: "always" };
  }

  // the Boolean type definition missing toString()
  if (type.flags & TypeFlags.Boolean || type.flags & TypeFlags.BooleanLiteral) {
    return { kind: "always" };
  }

  if (type.flags & TypeFlags.ESSymbolLike) {
    return { kind: "will", on: "symbol" };
  }

  if (isIgnoredTypeOrBase(context, options, type)) {
    return { kind: "always" };
  }

  if (type.isIntersectionType()) {
    return collectIntersectionTypeCertainty(type, (t) =>
      collectToStringCertainty(context, options, t, visited),
    );
  }

  if (type.isUnionType()) {
    return collectUnionTypeCertainty(type, (t) =>
      collectToStringCertainty(context, options, t, visited),
    );
  }

  if (context.checker.isTupleType(type)) {
    return collectTupleCertainty(
      context,
      options,
      type,
      new Set([...visited, type]),
    );
  }

  if (context.checker.isArrayType(type)) {
    return collectArrayCertainty(
      context,
      options,
      type,
      new Set([...visited, type]),
    );
  }

  switch (isToStringLikeFromObject(context, type)) {
    case undefined:
      // unknown
      if (options.checkUnknown && type.flags === TypeFlags.Unknown) {
        return { kind: "may", on: "object" };
      }
      // e.g. any
      return { kind: "always" };

    case true:
      return { kind: "will", on: "object" };

    case false:
      return { kind: "always" };
  }
}

function isToStringLikeFromObject(context: Context, type: Type) {
  // An explicit [Symbol.toPrimitive] declaration is always user-defined
  if (
    type
      .getProperties()
      .some(
        (property) =>
          property.valueDeclaration
          && isSymbolToPrimitiveMethod(context, property.valueDeclaration),
      )
  ) {
    return false;
  }

  // Otherwise, we check for known methods used in type coercion.
  // We'll try to find one that's not declared on Object itself.
  // Failing that, we'll fall back to one that is.
  let foundFallbackOnObject = false;

  for (const propertyName of ["toLocaleString", "toString", "valueOf"]) {
    const candidate = context.checker.getPropertyOfType(type, propertyName);
    if (!candidate) {
      continue;
    }

    const declarations = candidate.declarations;

    if (declarations.length === 0) {
      continue;
    }

    // If any declaration is not from the Object interface, this is
    // user-defined (e.g. overloaded toString on a class or module).
    // see https://github.com/typescript-eslint/typescript-eslint/issues/8585
    // see https://github.com/typescript-eslint/typescript-eslint/issues/11945
    if (
      declarations.some((handle) => {
        const parent = (handle.resolve() as AST.AnyNode | undefined)?.parent;
        return !(
          parent?.kind === SyntaxKind.InterfaceDeclaration
          && parent.name.text === "Object"
        );
      })
    ) {
      return false;
    }

    foundFallbackOnObject = true;
  }

  return foundFallbackOnObject ? true : undefined;
}

function isSymbolToPrimitiveMethod(context: Context, handle: NodeHandle) {
  // Check the handle kind first to avoid resolving every property declaration
  if (handle.kind !== SyntaxKind.MethodSignature) return false;
  const node = handle.resolve() as AST.AnyNode | undefined;
  return (
    node?.kind === SyntaxKind.MethodSignature
    && node.name.kind === SyntaxKind.ComputedPropertyName
    && node.name.expression.kind === SyntaxKind.PropertyAccessExpression
    && node.name.expression.expression.kind === SyntaxKind.Identifier
    && node.name.expression.expression.text === "Symbol"
    && node.name.expression.name.kind === SyntaxKind.Identifier
    && node.name.expression.name.text === "toPrimitive"
    && isSymbolFromDefaultLibrary(
      context,
      context.checker.getSymbolAtLocation(node.name.expression.expression),
    )
  );
}

function isBuiltInStringCall(
  context: Context,
  node: AST.CallExpression,
): boolean {
  return (
    node.expression.kind === SyntaxKind.Identifier
    && node.expression.text === "String"
    && isIdentifierFromDefaultLibrary(context, node.expression)
  );
}
