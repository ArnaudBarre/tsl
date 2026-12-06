import { defineConfig } from "oxfmt";

export default defineConfig({
  printWidth: 80,
  experimentalOperatorPosition: "start",
  ignorePatterns: ["/src/ast.ts", "/src/visitorEntries.ts"],
  sortImports: {
    newlinesBetween: false,
    partitionByNewline: true, // Add a line after side effect imports that need to run first (https://github.com/oxc-project/oxc/issues/21689)
    customGroups: [{ groupName: "bun", elementNamePattern: ["bun:**"] }],
    groups: [
      "bun",
      "builtin",
      "external",
      "internal",
      ["parent", "sibling", "index"],
      "unknown",
    ],
  },
});
