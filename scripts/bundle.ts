import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { build } from "tsdown";
import packageJSON from "../package.json" with { type: "json" };

await build({
  entry: ["src/index.ts", "src/ruleTester.ts"],
  dts: { dtsOnly: true },
  fixedExtension: false,
});

await build({
  clean: false,
  define: { __VERSION__: `"${packageJSON.version}"` },
  fixedExtension: false,
  entry: [
    "src/index.ts",
    "src/ruleTester.ts",
    "src/cli-entrypoint.ts",
    "src/cli.ts",
  ],
});

execSync("cp -r LICENSE README.md src/patches dist/");

writeFileSync(
  "dist/package.json",
  JSON.stringify(
    {
      name: packageJSON.name,
      description: packageJSON.description,
      version: packageJSON.version,
      author: packageJSON.author,
      license: packageJSON.license,
      repository: "github:ArnaudBarre/tsl",
      keywords: ["typescript", "linter"],
      type: "module",
      exports: {
        ".": { types: "./index.d.ts", import: "./index.js" },
        "./patches": { types: "./patches/all.d.ts" },
        "./patches/*": { types: "./patches/*.d.ts" },
        "./ruleTester": {
          types: "./ruleTester.d.ts",
          import: "./ruleTester.js",
        },
      },
      bin: { tsl: "cli-entrypoint.js" },
      peerDependencies: packageJSON.peerDependencies,
      dependencies: packageJSON.dependencies,
    },
    null,
    2,
  ),
);
