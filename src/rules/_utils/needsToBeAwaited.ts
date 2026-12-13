import type { Node } from "typescript/ast";
import type { Symbol, Type } from "typescript/sync";
import type { AST, Context } from "../../types.ts";
import { isIntrinsicAnyType, isIntrinsicUnknownType } from "./types.ts";

export function needsToBeAwaited(
  context: Context,
  node: AST.AnyNode,
  type: Type,
): "Always" | "Never" | "May" {
  // can't use `getConstrainedTypeAtLocation` directly since it's bugged for
  // unconstrained generics.
  const constrainedType = !type.isTypeParameter()
    ? type
    : context.checker.getBaseConstraintOfType(type);

  // unconstrained generic types should be treated as unknown
  if (constrainedType == null) {
    return "May";
  }

  // `any` and `unknown` types may need to be awaited
  if (
    isIntrinsicAnyType(constrainedType)
    || isIntrinsicUnknownType(constrainedType)
  ) {
    return "May";
  }

  // 'thenable' values should always be awaited
  if (isThenableType(context, node, constrainedType)) {
    return "Always";
  }

  // anything else should not be awaited
  return "Never";
}

/**
 * Port of ts-api-utils isThenableType: a type with a callable `then`
 * property whose first parameter is a callback.
 */
export function isThenableType(
  context: Context,
  node: Node,
  type: Type = context.checker.getTypeAtLocation(node),
): boolean {
  for (const typePart of context.utils.unionConstituents(
    context.checker.getApparentType(type),
  )) {
    const then = typePart.getProperty("then");
    if (then === undefined) continue;
    const thenType = context.checker.getTypeOfSymbolAtLocation(then, node);
    for (const subTypePart of context.utils.unionConstituents(thenType)) {
      for (const signature of subTypePart.getCallSignatures()) {
        const firstParameter = signature.getParameters().at(0);
        if (
          firstParameter !== undefined
          && isCallback(context, firstParameter, node)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function isCallback(context: Context, parameter: Symbol, node: Node): boolean {
  let type: Type | undefined = context.checker.getApparentType(
    context.checker.getTypeOfSymbolAtLocation(parameter, node),
  );
  const declaration = parameter.valueDeclaration?.resolve();
  if (
    declaration !== undefined
    && "dotDotDotToken" in declaration
    && declaration.dotDotDotToken !== undefined
  ) {
    // unwrap array type of rest parameter
    type = type.getNumberIndexType();
    if (type === undefined) return false;
  }
  for (const subType of context.utils.unionConstituents(type)) {
    if (subType.getCallSignatures().length !== 0) return true;
  }
  return false;
}
