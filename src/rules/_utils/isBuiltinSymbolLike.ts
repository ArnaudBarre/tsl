import { SymbolFlags, type Symbol, type Type } from "typescript/sync";
import type { AST, Context } from "../../types.ts";
import { typeHasSymbolFlag } from "./index.ts";

type ProgramAndChecker = Pick<Context, "program" | "checker">;

export function isBuiltinSymbolLike(
  context: ProgramAndChecker,
  type: Type,
  symbolName: string | string[],
): boolean {
  return isBuiltinSymbolLikeRecurser(context, type, (subType) => {
    const symbol = subType.getSymbol();
    if (!symbol) {
      return false;
    }

    const actualSymbolName = symbol.name;

    if (
      (Array.isArray(symbolName)
        ? symbolName.some((name) => actualSymbolName === name)
        : actualSymbolName === symbolName)
      && isSymbolFromDefaultLibrary(context, symbol)
    ) {
      return true;
    }

    return null;
  });
}

function isBuiltinSymbolLikeRecurser(
  context: ProgramAndChecker,
  type: Type,
  predicate: (subType: Type) => boolean | null,
): boolean {
  if (type.isIntersectionType()) {
    return type
      .getTypes()
      .some((t) => isBuiltinSymbolLikeRecurser(context, t, predicate));
  }
  if (type.isUnionType()) {
    return type
      .getTypes()
      .every((t) => isBuiltinSymbolLikeRecurser(context, t, predicate));
  }
  if (type.isTypeParameter()) {
    const t = type.getConstraint();

    if (t) {
      return isBuiltinSymbolLikeRecurser(context, t, predicate);
    }

    return false;
  }

  const predicateResult = predicate(type);
  if (typeof predicateResult === "boolean") {
    return predicateResult;
  }

  if (typeHasSymbolFlag(type, SymbolFlags.Class | SymbolFlags.Interface)) {
    // TS 7 returns no base types for an instantiated reference (MyPromise<number>),
    // they are on its target (MyPromise<T>)
    const target = type.isTypeReference() ? type.getTarget() : type;
    for (const baseType of target.getBaseTypes() ?? []) {
      if (isBuiltinSymbolLikeRecurser(context, baseType, predicate)) {
        return true;
      }
    }
  }
  return false;
}

export function isIdentifierFromDefaultLibrary(
  context: Context,
  node: AST.Identifier,
): boolean {
  return isSymbolFromDefaultLibrary(
    context,
    context.checker.getSymbolAtLocation(node),
  );
}

export function isSymbolFromDefaultLibrary(
  context: Pick<Context, "program">,
  symbol: Symbol | undefined,
): boolean {
  if (!symbol) {
    return false;
  }

  // Declarations are handles: their path is enough, no need to resolve the node
  for (const declaration of symbol.declarations) {
    if (
      context.program.getSourceFileMetadataByPath(declaration.path)
        ?.isDefaultLibrary
    ) {
      return true;
    }
  }

  return false;
}
