/**
 * Replacements for the ts-api-utils helpers, on top of the TS 7 API types.
 */
import { SyntaxKind } from "typescript/ast";
import {
  ObjectFlags,
  type Signature,
  type Symbol,
  SymbolFlags,
  type Type,
  TypeFlags,
} from "typescript/sync";

export const isTypeFlagSet = (type: Type, flag: TypeFlags): boolean =>
  (type.flags & flag) !== 0;
export const isSymbolFlagSet = (symbol: Symbol, flag: SymbolFlags): boolean =>
  (symbol.flags & flag) !== 0;
export const isObjectFlagSet = (type: Type, flag: ObjectFlags): boolean =>
  type.isObjectType() && (type.objectFlags & flag) !== 0;

export const isIntrinsicAnyType = (type: Type) =>
  isTypeFlagSet(type, TypeFlags.Any);
export const isIntrinsicUnknownType = (type: Type) =>
  isTypeFlagSet(type, TypeFlags.Unknown);
export const isIntrinsicNeverType = (type: Type) =>
  isTypeFlagSet(type, TypeFlags.Never);
export const isIntrinsicVoidType = (type: Type) =>
  isTypeFlagSet(type, TypeFlags.Void);
export const isIntrinsicNullType = (type: Type) =>
  isTypeFlagSet(type, TypeFlags.Null);
export const isIntrinsicUndefinedType = (type: Type) =>
  isTypeFlagSet(type, TypeFlags.Undefined);

export const isTrueLiteralType = (type: Type) =>
  type.isBooleanLiteralType() && type.value;
export const isFalseLiteralType = (type: Type) =>
  type.isBooleanLiteralType() && !type.value;

/** Whether the type is always falsy: undefined, null, void, false, "", 0, 0n */
export const isFalsyType = (type: Type): boolean => {
  if (
    isTypeFlagSet(type, TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void)
  ) {
    return true;
  }
  if (type.isLiteralType()) {
    const value = type.value;
    return value === false || value === "" || value === 0 || value === 0n;
  }
  return false;
};

export const unionConstituents = (type: Type): readonly Type[] =>
  type.isUnionType() ? type.getTypes() : [type];
export const intersectionConstituents = (type: Type): readonly Type[] =>
  type.isIntersectionType() ? type.getTypes() : [type];
/** Union or intersection constituents */
export const typeConstituents = (type: Type): readonly Type[] =>
  type.isUnionType() || type.isIntersectionType() ? type.getTypes() : [type];

/**
 * Call signatures of a type. For an intersection, only usable when a single
 * constituent has call signatures.
 */
export function getCallSignaturesOfType(type: Type): readonly Signature[] {
  if (type.isUnionType()) {
    return type.getTypes().flatMap(getCallSignaturesOfType);
  }
  if (type.isIntersectionType()) {
    let signatures: readonly Signature[] | undefined;
    for (const subType of type.getTypes()) {
      const sig = getCallSignaturesOfType(subType);
      if (sig.length !== 0) {
        if (signatures !== undefined) return [];
        signatures = sig;
      }
    }
    return signatures ?? [];
  }
  return type.getCallSignatures();
}

export const getPropertyOfType = (
  type: Type,
  name: string,
): Symbol | undefined => type.getProperty(name);

/**
 * Property keyed by a well-known symbol, like `[Symbol.iterator]`.
 * Their names are `__@iterator@<symbol id>`.
 */
export function getWellKnownSymbolPropertyOfType(
  type: Type,
  wellKnownSymbolName: string,
): Symbol | undefined {
  const prefix = `__@${wellKnownSymbolName}@`;
  for (const prop of type.getProperties()) {
    if (!prop.name.startsWith(prefix)) continue;
    const declaration = (
      prop.valueDeclaration ?? prop.declarations.at(0)
    )?.resolve();
    if (declaration === undefined) return prop;
    if (
      "name" in declaration
      && declaration.name !== undefined
      && (declaration.name as { kind: SyntaxKind }).kind
        === SyntaxKind.ComputedPropertyName
      && (declaration.name as { getText(): string })
        .getText()
        .replaceAll(/\s/g, "") === `[Symbol.${wellKnownSymbolName}]`
    ) {
      return prop;
    }
  }
  return undefined;
}
