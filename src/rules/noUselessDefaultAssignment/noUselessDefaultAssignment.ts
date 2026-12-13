import { SyntaxKind } from "typescript/ast";
import { SymbolFlags, type Type, TypeFlags } from "typescript/sync";
import type { AST, Context, Suggestion } from "../../types.ts";
import {
  defineRule,
  isFunction,
  isLogicalExpression,
} from "../_utils/index.ts";

export const messages = {
  preferOptionalSyntax:
    "Using `= undefined` to make a parameter optional adds unnecessary runtime logic. Use the `?` optional syntax instead.",
  uselessDefaultProperty:
    "Default value is useless because the property is not optional.",
  uselessDefaultParameter:
    "Default value is useless because the parameter is not optional.",
  uselessUndefined:
    "Default value is useless because optional properties are already undefined by default.",
  fix: "Fix",
};

// https://typescript-eslint.io/rules/no-useless-default-assignment
export const noUselessDefaultAssignment = defineRule(() => ({
  name: "core/noUselessDefaultAssignment",
  visitor: {
    BindingElement(context, node) {
      if (!node.initializer) return;
      if (
        node.initializer.kind === SyntaxKind.Identifier
        && node.initializer.text === "undefined"
      ) {
        report(context, node, messages.uselessUndefined);
        return;
      }
      if (node.parent.kind === SyntaxKind.ArrayBindingPattern) {
        const sourceType = getSourceTypeForPattern(context, node.parent);
        if (!sourceType) return;
        if (!context.checker.isTupleType(sourceType)) return;
        const tupleArgs = context.checker.getTypeArguments(sourceType);
        const elementIndex = node.parent.elements.indexOf(node);
        if (elementIndex < 0 || elementIndex >= tupleArgs.length) return;
        const elementType = tupleArgs[elementIndex];
        if (!canBeUndefined(context, elementType)) {
          report(context, node, messages.uselessDefaultProperty);
        }
      }
      if (node.parent.kind === SyntaxKind.ObjectBindingPattern) {
        const propertyType = getTypeOfProperty(context, node);
        if (!propertyType) return;
        if (!canBeUndefined(context, propertyType)) {
          report(context, node, messages.uselessDefaultProperty);
        }
      }
    },
    Parameter(context, node) {
      if (!node.initializer) return;
      if (
        node.initializer.kind === SyntaxKind.Identifier
        && node.initializer.text === "undefined"
      ) {
        context.report({
          node: node.initializer,
          message: messages.preferOptionalSyntax,
          suggestions: () => {
            const changes: Suggestion["changes"] = [removeInitializer(node)];
            if (node.type && !node.dotDotDotToken) {
              changes.push({ start: node.name.end, length: 0, newText: "?" });
            }
            return [{ message: messages.fix, changes }];
          },
        });
        return;
      }
      if (
        node.parent.kind === SyntaxKind.ArrowFunction
        || node.parent.kind === SyntaxKind.FunctionExpression
      ) {
        const paramIndex = node.parent.parameters.indexOf(node);
        const contextualType = context.checker.getContextualType(node.parent);
        if (!contextualType) return;
        const signatures = contextualType.getCallSignatures();
        if (
          signatures.length === 0
          || signatures[0].declaration?.resolve() === node.parent
        ) {
          return;
        }
        const params = signatures[0].getParameters();
        const paramSymbol = params.at(paramIndex);
        if (!paramSymbol) return;
        const paramDeclaration = paramSymbol.valueDeclaration;
        if (
          paramDeclaration?.kind === SyntaxKind.Parameter
          // the handle kind guarantees the resolved node is a parameter
          && (
            paramDeclaration.resolve() as AST.ParameterDeclaration | undefined
          )?.dotDotDotToken != null
        ) {
          return;
        }
        if ((paramSymbol.flags & SymbolFlags.Optional) === 0) {
          const paramType = context.checker.getTypeOfSymbol(paramSymbol);
          if (
            !paramType.isTypeParameter()
            && !canBeUndefined(context, paramType)
          ) {
            report(context, node, messages.uselessDefaultParameter);
          }
        }
      }
    },
  },
}));

function getPropertyName(key: AST.PropertyName): string | null {
  switch (key.kind) {
    case SyntaxKind.Identifier:
    case SyntaxKind.StringLiteral:
    case SyntaxKind.NumericLiteral:
    case SyntaxKind.NoSubstitutionTemplateLiteral:
      return key.text;
    case SyntaxKind.ComputedPropertyName:
      if (
        key.expression.kind === SyntaxKind.StringLiteral
        || key.expression.kind === SyntaxKind.NoSubstitutionTemplateLiteral
      ) {
        return key.expression.text;
      }
      return null;
    default:
      return null;
  }
}

function getTypeOfProperty(
  context: Context,
  node: AST.BindingElement,
): Type | null {
  const objectPattern = node.parent;
  const sourceType = getSourceTypeForPattern(context, objectPattern);
  if (!sourceType) return null;
  const nameNode = node.propertyName ?? node.name;
  if (
    nameNode === undefined
    || nameNode.kind === SyntaxKind.ObjectBindingPattern
    || nameNode.kind === SyntaxKind.ArrayBindingPattern
  ) {
    return null;
  }
  const propertyName = getPropertyName(nameNode);
  if (!propertyName) return null;
  const symbol = sourceType.getProperty(propertyName);
  if (!symbol) return null;
  if (symbol.flags & SymbolFlags.Optional) {
    const parent = objectPattern.parent;
    if (
      parent.kind === SyntaxKind.VariableDeclaration
      && parent.initializer
      && hasConditionalInitializer(objectPattern)
    ) {
      if (!hasPropertyInAllBranches(parent.initializer, propertyName)) {
        return null;
      }
    }
  }
  return context.checker.getTypeOfSymbol(symbol);
}

function canBeUndefined(context: Context, type: Type): boolean {
  return context.utils.typeOrUnionHasFlag(
    type,
    TypeFlags.Undefined | TypeFlags.Any | TypeFlags.Unknown,
  );
}

function getSourceTypeForPattern(
  context: Context,
  pattern: AST.ArrayBindingPattern | AST.ObjectBindingPattern,
): Type | null {
  const parent = pattern.parent;
  if (parent.kind === SyntaxKind.VariableDeclaration && parent.initializer) {
    return context.checker.getTypeAtLocation(parent.initializer);
  }

  if (
    parent.kind === SyntaxKind.Parameter
    && (isFunction(parent.parent)
      || parent.parent.kind === SyntaxKind.MethodDeclaration)
  ) {
    const paramIndex = parent.parent.parameters
      .filter((p) => p.name.getText() !== "this")
      .indexOf(parent);
    const signature = context.checker.getSignatureFromDeclaration(
      parent.parent,
    );
    const params = signature.getParameters();
    return context.checker.getTypeOfSymbol(params[paramIndex]);
  }

  if (parent.kind === SyntaxKind.BindingElement) {
    const sourceType = getSourceTypeForPattern(context, parent.parent);
    if (!sourceType) return null;
    if (parent.parent.kind === SyntaxKind.ObjectBindingPattern) {
      const propertyType = getTypeOfProperty(context, parent);
      if (!propertyType) return null;
      return propertyType;
    } else {
      if (context.checker.isTupleType(sourceType)) {
        const elementIndex = parent.parent.elements.indexOf(parent);
        const tupleArgs = context.checker.getTypeArguments(sourceType);
        if (elementIndex < tupleArgs.length) {
          return tupleArgs[elementIndex];
        }
      }
      return sourceType.getNumberIndexType() ?? null;
    }
  }

  return null;
}

function hasConditionalInitializer(node: AST.AnyNode): boolean {
  if (node.kind === SyntaxKind.SourceFile) return false;
  const parent = node.parent;
  if (parent.kind === SyntaxKind.VariableDeclaration && parent.initializer) {
    return (
      parent.initializer.kind === SyntaxKind.ConditionalExpression
      || (parent.initializer.kind === SyntaxKind.BinaryExpression
        && isLogicalExpression(parent.initializer.operatorToken))
    );
  }
  return hasConditionalInitializer(parent);
}

function hasPropertyInAllBranches(
  expression: AST.Expression,
  propertyName: string,
): boolean {
  if (expression.kind === SyntaxKind.ObjectLiteralExpression) {
    return expression.properties.some((prop) => {
      switch (prop.kind) {
        case SyntaxKind.PropertyAssignment:
        case SyntaxKind.MethodDeclaration:
        case SyntaxKind.GetAccessor:
          return getPropertyName(prop.name) === propertyName;
        case SyntaxKind.ShorthandPropertyAssignment:
          return getPropertyName(prop.name) === propertyName;
        case SyntaxKind.SetAccessor: // Werdily, as the typelevel it's enough, but not at runtime: https://bsky.app/profile/arnaud-barre.bsky.social/post/3mfwxv3ufa22j
        case SyntaxKind.SpreadAssignment:
          return false;
      }
    });
  }
  if (expression.kind === SyntaxKind.ConditionalExpression) {
    return (
      hasPropertyInAllBranches(expression.whenTrue, propertyName)
      && hasPropertyInAllBranches(expression.whenFalse, propertyName)
    );
  }
  return false;
}

function report(
  context: Context,
  node: AST.BindingElement | AST.ParameterDeclaration,
  message: string,
): void {
  context.report({
    node: node.initializer!,
    message,
    suggestions: [
      { message: messages.fix, changes: [removeInitializer(node)] },
    ],
  });
}

const removeInitializer = (
  node: AST.BindingElement | AST.ParameterDeclaration,
): Suggestion["changes"][number] => ({
  start:
    node.kind === SyntaxKind.BindingElement
      ? // name is typed as optional in the TS 7 AST, but is always set on binding elements
        node.name!.end
      : (node.type ?? node.name).end,
  end: node.initializer!.end,
  newText: "",
});
