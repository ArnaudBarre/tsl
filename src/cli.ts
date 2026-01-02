import fs from "node:fs";
import { parseArgs } from "node:util";
import ts from "typescript";
import type { SourceFile } from "./ast.ts";
import {
  displayFilename,
  formatDiagnostics,
  type TSLDiagnostic,
} from "./formatDiagnostic.ts";
import { core } from "./index.ts";
import { initRules, type Report } from "./initRules.ts";
import { loadConfig } from "./loadConfig.ts";

const { values } = parseArgs({
  options: {
    project: { type: "string", short: "p" },
    timing: { type: "boolean", short: "t", default: false },
    "lint-only": { type: "boolean", default: false },
    profile: { type: "boolean", default: false },
  },
});

const displayTiming = (start: number) => {
  const ms = performance.now() - start;
  return ms > 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`;
};

if (values.timing) {
  console.log(`Booted in ${displayTiming(globalThis.__type_lint_start)}`);
}

const programStart = performance.now();
const formatErrorDiagnostics = (diagnostics: ts.Diagnostic[]) =>
  ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (f) => f,
    getCurrentDirectory: process.cwd,
    getNewLine: () => "\n",
  });
const cwd = process.cwd();
const fileParsingDiagnostics: ts.Diagnostic[] = [];

const programs: {
  program: ts.Program;
  host: { getNewLine: () => string };
  configFile: string;
}[] = [];

function addProject(configFile: string) {
  const result = ts.getParsedCommandLineOfConfigFile(configFile, undefined, {
    onUnRecoverableConfigFileDiagnostic: (diag) => {
      fileParsingDiagnostics.push(diag);
    },
    fileExists: fs.existsSync,
    getCurrentDirectory: () => cwd,
    readDirectory: ts.sys.readDirectory,
    readFile: (file) => fs.readFileSync(file, "utf-8"),
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  });
  if (!result) {
    console.log(formatErrorDiagnostics(fileParsingDiagnostics));
    process.exit(1);
  }
  if (result.errors.length) {
    console.log(formatErrorDiagnostics(result.errors));
    process.exit(1);
  }
  const host = ts.createCompilerHost(result.options, true);
  programs.push({
    program: ts.createProgram({
      rootNames: result.fileNames,
      options: result.options,
      projectReferences: result.projectReferences,
      host,
    }),
    host,
    configFile,
  });
  if (result.projectReferences !== undefined) {
    for (const projectReference of result.projectReferences) {
      addProject(projectReference.path);
    }
  }
}

addProject(values.project ?? "./tsconfig.json");

let diagnostics: TSLDiagnostic[] = [];
let allTimingMaps:
  | { Rule: Record<string, number>; File: Record<string, number> }
  | undefined;

if (values.timing) {
  if (programs.length > 1) {
    console.log(
      `${programs.length} TS programs created in ${displayTiming(programStart)}`,
    );
  } else {
    console.log(`TS program created in ${displayTiming(programStart)}`);
  }
}

for (const { program, configFile, host } of programs) {
  if (values.timing && programs.length > 1) {
    console.log(`Linting ${configFile}`);
  }
  const configStart = performance.now();
  const { config } = await loadConfig(program.getCurrentDirectory());
  const { lint, allRules, aggregate, getUnusedIgnoreComments, timingMaps } =
    await initRules(
      () => program,
      config ?? { rules: core.all() },
      values.timing,
    );
  if (values.timing) {
    console.log(
      `Config with ${allRules.size} ${
        allRules.size === 1 ? "rule" : "rules"
      } loaded in ${displayTiming(configStart)}`,
    );
  }

  const typecheckStart = performance.now();
  if (!values["lint-only"]) {
    diagnostics.push(
      ...ts.getPreEmitDiagnostics(program).map((d): TSLDiagnostic => {
        const message = ts.flattenDiagnosticMessageText(
          d.messageText,
          host.getNewLine(),
        );
        const name = `TS${d.code}`;
        if (!d.file) {
          return { file: undefined, name, message };
        }
        return {
          file: d.file,
          name,
          message,
          start: d.start!,
          length: d.length!,
        };
      }),
    );

    if (values.timing) {
      console.log(`Typecheck: ${displayTiming(typecheckStart)}`);
    }
  }

  const lintStart = performance.now();

  const files = program.getSourceFiles();

  const onReport = (
    sourceFile: ts.SourceFile,
    r: Report,
    currentIdx: number | undefined,
  ) => {
    if (currentIdx === undefined) {
      const lastTsDiagnostic = diagnostics.findLastIndex(
        (d) => d.file === sourceFile,
      );
      if (lastTsDiagnostic !== -1) {
        currentIdx = lastTsDiagnostic + 1;
      } else {
        const sortIdx = diagnostics.findIndex((d, i) => {
          const previousFile = i === 0 ? undefined : diagnostics[i - 1].file;
          return (
            d.file !== undefined
            && sourceFile.fileName < d.file.fileName
            && (previousFile === undefined
              || sourceFile.fileName > previousFile.fileName)
          );
        });
        currentIdx = sortIdx === -1 ? diagnostics.length : sortIdx;
      }
    } else {
      currentIdx++;
    }
    diagnostics.splice(currentIdx, 0, {
      file: sourceFile,
      name: r.type === "rule" ? r.rule.name : "tsl-unused-ignore",
      message: r.message,
      start: "node" in r ? r.node.getStart() : r.start,
      length:
        "node" in r ? r.node.getEnd() - r.node.getStart() : r.end - r.start,
    });
    return currentIdx;
  };

  for (const it of files) {
    let currentIdx: number | undefined = undefined;
    lint(it as unknown as SourceFile, (r) => {
      currentIdx = onReport(it, r, currentIdx);
    });
  }

  for (const [sourceFile, reports] of aggregate()) {
    for (const report of reports) {
      onReport(sourceFile, report, undefined);
    }
  }

  for (const [sourceFile, reports] of getUnusedIgnoreComments({
    includeProjectWideRules: true,
  })) {
    for (const report of reports) {
      onReport(sourceFile, report, undefined);
    }
  }

  if (values.timing) {
    console.log(`Lint ran in ${displayTiming(lintStart)}`);
  }
  if (timingMaps) {
    if (!allTimingMaps) {
      allTimingMaps = timingMaps;
    } else {
      for (const key in timingMaps.Rule) {
        allTimingMaps.Rule[key] =
          (allTimingMaps.Rule[key] ?? 0) + timingMaps.Rule[key];
      }
      for (const key in timingMaps.File) {
        allTimingMaps.File[key] =
          (allTimingMaps.File[key] ?? 0) + timingMaps.File[key];
      }
    }
  }
}

if (diagnostics.length > 0) {
  console.log(formatDiagnostics(diagnostics));
}

if (allTimingMaps) {
  console.log(`Total time: ${displayTiming(globalThis.__type_lint_start)}`);
  for (const [timingName, map] of Object.entries(allTimingMaps)) {
    const rulesEntries = Object.entries(map)
      .map(([key, time]) => ({ key, time }))
      .sort((a, b) => b.time - a.time);
    const totalMeasured = rulesEntries.reduce((acc, { time }) => acc + time, 0);
    console.table(
      rulesEntries.slice(0, 30).map(({ key, time }) => ({
        [timingName]: timingName === "File" ? displayFilename(key) : key,
        "Time (ms)": time.toFixed(1),
        Relative: `${((time / totalMeasured) * 100).toFixed(1)}%`,
      })),
    );
  }
}

if (globalThis.__type_lint_profile_session) {
  globalThis.__type_lint_profile_session.post(
    "Profiler.stop",
    (err, { profile }) => {
      if (err) {
        throw err;
      } else {
        const path = "tsl-profile.cpuprofile";
        fs.writeFileSync(path, JSON.stringify(profile));
        console.log(`Profile save to ${path}`);
      }
    },
  );
}

if (diagnostics.length > 0) {
  process.exit(1);
}
