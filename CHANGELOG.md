# Changelog

## Unreleased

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

`enableProjectWideRulesInIDE` is an experimental new option to enable project-wide reports in the IDE (default to false). The IDE implementation is still a work in progress, and memory leaks or performance issues may occur.

`core/unusedExport` is a new project-wide rule available with this release.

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
