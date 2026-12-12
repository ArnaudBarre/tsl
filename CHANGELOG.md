# Changelog

## 2.0.0 (unreleased)

### Breaking changes

- tsl now runs on the TypeScript 7 API (peer dependency `typescript@~7.1.0-rc || ~7.1.1-rc`). TypeScript 5.8 to 6.0 are not supported anymore, use tsl 1 for them. [tsrs](https://github.com/oxc-project/tsrs) 7.1.0-rc versions are supported by installing it as `typescript` (`"typescript": "npm:tsrs@7.1.0-rc.4"`).
- The TypeScript plugin (`tsl/plugin`) is removed: TypeScript 7 doesn't support TS server plugins. tsl is now CLI only, and the `diagnosticCategory` option is removed.
- Custom rules use the TypeScript 7 API: import enums from `typescript/ast` (`SyntaxKind`) and `typescript/sync` (`TypeFlags`, `SymbolFlags`, ...). Types, symbols and signatures use the TS 7 methods (`type.isUnionType()`, `type.getTypes()`, `symbol.declarations` are node handles, ...).
- AST types (`AST.*`) are generated from the TypeScript 7 declarations. Some nodes are renamed (`AST.MethodSignatureDeclaration`, `AST.PropertySignatureDeclaration`), some properties changed (`Identifier.escapedText` is removed, `TypeParameterDeclaration.defaultType`, ...) and some are typed more loosely (`CallExpression.expression` is an `Expression`).
- `context.rawChecker` is removed, use `context.checker`.
- `ruleTester` cases use tsconfig-style compiler options (`{ target: "esnext" }`), and is meant to run with `node:test`.

## 1.1.0

### Project-wide rules (experimental)

Rules can now implement an `aggregate` function that will be called once for all files that have been linted. This allows to implement rules that require cross-file analysis, like detecting circular dependencies.

```ts
import { type AST, core, defineConfig } from "tsl";

type ImportsData = {
  imports: { path: string; node: AST.ImportDeclaration }[];
};

export default defineConfig({
  rules: [
    ...core.all(),
    {
      name: "org/noCircularDependencies",
      createData: (): ImportsData => ({ imports: [] }),
      visitor: {
        ImportDeclaration(context, node) {
          context.data.imports.push({ path: toAbsolutePath(node), node });
        },
      },
      aggregate(context, files) {
        //                ^ { sourceFile: AST.SourceFile; data: ImportsData }[]
        for (const circularEntry of getCircularDependencies(files)) {
          context.report({
            message: "Circular dependency detected",
            sourceFile: circularEntry.sourceFile,
            node: circularEntry.data.imports[circularEntry.importIndex].node,
          });
        }
      },
    },
  ],
});
```

Project-wide rules only run in the CLI, they are not reported in the IDE. When using TS config references, `aggregate` is called once per project.

### Other

- Add esbuild@0.28 to dependency range
- `noBaseToString`: Warn when using Symbol's default stringification format ('Symbol()')

## 1.0.30

- Add TS v6 to peer dependencies range
- Initial support for TS config references ([#6](https://github.com/ArnaudBarre/tsl/pull/6)). TS config solutions will work fine, but more complex graph may not work.
- Fix `--version` CLI flag
- Port fixes from typescript-eslint up to v8.57.2

## 1.0.29

- Deprecate `context.rawChecker`. Types overrides from `context.checker` have been updated so it can be passed to other libraries. Thanks @JoshuaKGoldberg for challenging this!
- Port fixes from typescript-eslint up to v8.54.0

## 1.0.28

- Add `noUselessDefaultAssignment` rule
- `noUnnecessaryCondition`: Catch useless `?? null` and `?? undefined` coalescing and add "Remove unnecessary nullish coalescing" suggestion
- Port fixes from typescript-eslint up to v8.51.0

## 1.0.27

- `preferOptionalChain`: fix chain analysis when the chain ends with `=== null`

## 1.0.26

- Port fixes from typescript-eslint up to v8.46.2

## 1.0.25

- Port fixes from typescript-eslint up to v8.44.1

## 1.0.24

- Port fixes from typescript-eslint up to v8.44.0

## 1.0.23

- Port fixes from typescript-eslint up to v8.43.0

## 1.0.22

- Support TS 5.9 ([#7](https://github.com/ArnaudBarre/tsl/pull/7))

## 1.0.21

- `noBaseToString`: add checkUnknown option ([#8](https://github.com/ArnaudBarre/tsl/pull/8))
- `strictBooleanExpressions`: fix unary operator analysis for strict boolean expression ([#11](https://github.com/ArnaudBarre/tsl/pull/11))

## 1.0.20

- Display number of supported rules in `tsl --migrate`.

## 1.0.19

- Change `tsl/migrate` command to `tsl --migrate`.

## 1.0.18

- Add support for workspaces.
- Add `tsl/migrate` command to migrate from typescript-eslint to tsl.

## 1.0.17

Beta release
