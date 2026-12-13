import { type NodeArray, SyntaxKind } from "typescript/ast";
import {
  type Signature,
  type Symbol,
  SymbolFlags,
  type Type,
} from "typescript/sync";
import type { AnyNode, TypeNode } from "../../ast.ts";
import type { AST, Context } from "../../types.ts";
import { defineRule } from "../_utils/index.ts";
import { isSymbolFlagSet } from "../_utils/types.ts";

export const messages = {
  unnecessaryTypeParameter:
    "This is the default value for this type parameter, so it can be omitted.",
  removeTypeArgument: "Remove the type argument",
};

type ParameterCapableNode =
  | AST.CallExpression
  | AST.ExpressionWithTypeArguments
  | AST.ImportTypeNode
  | AST.JsxOpeningElement
  | AST.JsxSelfClosingElement
  | AST.NewExpression
  | AST.TaggedTemplateExpression
  | AST.TypeQueryNode
  | AST.TypeReferenceNode;

// https://typescript-eslint.io/rules/no-unnecessary-type-arguments
export const noUnnecessaryTypeArguments = defineRule(() => ({
  name: "core/noUnnecessaryTypeArguments",
  visitor: {
    CallExpression: checkParameters,
    ExpressionWithTypeArguments: checkParameters,
    ImportType: checkParameters,
    JsxOpeningElement: checkParameters,
    JsxSelfClosingElement: checkParameters,
    NewExpression: checkParameters,
    TaggedTemplateExpression: checkParameters,
    TypeQuery: checkParameters,
    TypeReference: checkParameters,
  },
}));

function checkParameters(context: Context, node: ParameterCapableNode) {
  const typeArguments = node.typeArguments;
  if (!typeArguments) return;
  const typeParameters = getTypeParametersFromNode(context, node);
  if (!typeParameters) return;
  checkTSArgsAndParameters(context, typeArguments, typeParameters);
}

function getTypeParametersFromNode(
  context: Context,
  node: ParameterCapableNode,
): readonly AST.TypeParameterDeclaration[] | undefined {
  if (node.kind === SyntaxKind.ExpressionWithTypeArguments) {
    return getTypeParametersFromType(context, node.expression);
  }

  if (node.kind === SyntaxKind.TypeReference) {
    return getTypeParametersFromType(context, node.typeName);
  }

  if (
    node.kind === SyntaxKind.CallExpression
    || node.kind === SyntaxKind.JsxOpeningElement
    || node.kind === SyntaxKind.JsxSelfClosingElement
    || node.kind === SyntaxKind.NewExpression
    || node.kind === SyntaxKind.TaggedTemplateExpression
  ) {
    return getTypeParametersFromCall(context, node);
  }

  return undefined;
}

function checkTSArgsAndParameters(
  context: Context,
  typeArguments: NodeArray<TypeNode>,
  typeParameters: readonly AST.TypeParameterDeclaration[],
): void {
  // Just check the last one. Must specify previous type parameters if the last one is specified.
  const i = typeArguments.length - 1;
  const arg = typeArguments[i];
  const param = typeParameters.at(i);
  if (!param?.defaultType) return;

  const argType = context.checker.getTypeAtLocation(arg);
  const defaultType = context.checker.getTypeAtLocation(param.defaultType);

  if (defaultType !== argType) {
    // For more complex types (like aliases to generic object types) - TS won't always create a
    // global shared type object for the type - so we need to resort to manually comparing the
    // reference type and the passed type arguments.
    // Also - in case there are aliases - we need to resolve them before we do checks
    const defaultTypeResolved = getTypeForComparison(context, defaultType);
    const argTypeResolved = getTypeForComparison(context, argType);
    if (
      // ensure the resolved type AND all the parameters are the same
      defaultTypeResolved.type !== argTypeResolved.type
      || defaultTypeResolved.typeArguments.length
        !== argTypeResolved.typeArguments.length
      || defaultTypeResolved.typeArguments.some(
        (t, i) => t !== argTypeResolved.typeArguments[i],
      )
    ) {
      return;
    }
  }

  context.report({
    node: arg,
    message: messages.unnecessaryTypeParameter,
    suggestions: [
      {
        message: messages.removeTypeArgument,
        changes: [
          {
            // Remove the preceding comma or angle bracket
            start: arg.getFullStart() - 1,
            // If only one type argument, remove the closing angle bracket
            end: i === 0 ? arg.getEnd() + 1 : arg.getEnd(),
            newText: "",
          },
        ],
      },
    ],
  });
}

function getTypeParametersFromType(
  context: Context,
  type: AST.ClassDeclaration | AST.EntityName | AST.Expression,
) {
  const symAtLocation = context.checker.getSymbolAtLocation(type);
  if (!symAtLocation) return;

  const sym = getAliasedSymbol(context, symAtLocation);
  const declarations = sym.declarations
    .map((d) => d.resolve() as AnyNode | undefined)
    .filter((d) => d !== undefined);

  const isInTypeContent =
    type.parent.kind === SyntaxKind.HeritageClause
    // In TS 7, `implements Foo<T>` elements are TypeReference nodes (they were
    // ExpressionWithTypeArguments in TS 6): keep treating them like `extends`
    || (type.parent.kind === SyntaxKind.TypeReference
      && type.parent.parent.kind !== SyntaxKind.HeritageClause);

  const isTypeContextDeclaration = (decl: AnyNode) =>
    decl.kind === SyntaxKind.TypeAliasDeclaration
    || decl.kind === SyntaxKind.InterfaceDeclaration
      ? 1
      : 0;

  let typeParameters: readonly AST.TypeParameterDeclaration[] | undefined;

  for (const decl of declarations.sort((a, b) =>
    isInTypeContent
      ? isTypeContextDeclaration(a) - isTypeContextDeclaration(b)
      : isTypeContextDeclaration(b) - isTypeContextDeclaration(a),
  )) {
    if (
      decl.kind === SyntaxKind.TypeAliasDeclaration
      || decl.kind === SyntaxKind.InterfaceDeclaration
      || decl.kind === SyntaxKind.ClassDeclaration
      || decl.kind === SyntaxKind.ClassExpression
    ) {
      typeParameters = decl.typeParameters;
    }
    if (decl.kind === SyntaxKind.VariableDeclaration) {
      const type = context.checker.getTypeOfSymbol(symAtLocation);
      const sig = type.getConstructSignatures();
      typeParameters = getSignatureTypeParameters(sig.at(0));
    }
    if (typeParameters) break;
  }
  return typeParameters;
}

function getTypeParametersFromCall(
  context: Context,
  node:
    | AST.CallExpression
    | AST.JsxOpeningElement
    | AST.JsxSelfClosingElement
    | AST.NewExpression
    | AST.TaggedTemplateExpression,
): readonly AST.TypeParameterDeclaration[] | undefined {
  const sig = context.checker.getResolvedSignature(node);
  if (!(sig as Signature | undefined)?.declaration) {
    return node.kind === SyntaxKind.NewExpression
      ? getTypeParametersFromType(context, node.expression)
      : undefined;
  }

  return getSignatureTypeParameters(sig);
}

function getSignatureTypeParameters(
  sig: Signature | undefined,
): readonly AST.TypeParameterDeclaration[] | undefined {
  // Signature declarations are SignatureDeclaration nodes, typed as Declaration in the TS 7 API
  const decl = sig?.declaration?.resolve() as
    | { typeParameters?: NodeArray<AST.TypeParameterDeclaration> }
    | undefined;
  return decl?.typeParameters;
}

function getAliasedSymbol(context: Context, symbol: Symbol): Symbol {
  return isSymbolFlagSet(symbol, SymbolFlags.Alias)
    ? context.checker.getAliasedSymbol(symbol)
    : symbol;
}

function getTypeForComparison(
  context: Context,
  type: Type,
): {
  type: Type;
  typeArguments: readonly Type[];
} {
  if (type.isTypeReference()) {
    return {
      type: type.getTarget(),
      typeArguments: context.checker.getTypeArguments(type),
    };
  }
  return { type, typeArguments: [] };
}
