import fs from "node:fs";
import { parseArgs } from "node:util";
import { API, type Diagnostic, type Program } from "typescript/sync";
import type { SourceFile } from "./ast.ts";
import {
  displayFilename,
  type DiagnosticMessageChain,
  flattenDiagnosticMessageText,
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
const api = new API({ cwd: process.cwd() });

const toChain = (d: Diagnostic): DiagnosticMessageChain => ({
  messageText: d.text,
  next: d.messageChain?.map(toChain),
});

const programs: { program: Program; configFile: string }[] = [];
const configErrors: Diagnostic[] = [];

function addProject(configFile: string) {
  const parsed = api.parseConfigFile(configFile);
  if (parsed.errors.length) {
    configErrors.push(...parsed.errors);
    return;
  }
  programs.push({
    program: api.createProgram(parsed.fileNames, parsed.options, {
      projectReferences: parsed.projectReferences,
    }),
    configFile,
  });
  for (const projectReference of parsed.projectReferences ?? []) {
    addProject(projectReference.path);
  }
}

addProject(values.project ?? "./tsconfig.json");

const toTSLDiagnostic = (
  d: Diagnostic,
  getFile: (fileName: string) => SourceFile | undefined,
): TSLDiagnostic => {
  // An empty source means the default "TS" prefix
  const name = `${d.source === undefined || d.source === "" ? "TS" : d.source}${d.code}`;
  const message = flattenDiagnosticMessageText(toChain(d), "\n");
  const relatedInformation = d.relatedInformation?.map((r) => {
    const file = r.fileName === undefined ? undefined : getFile(r.fileName);
    return {
      file,
      start: file ? r.pos : undefined,
      length: file ? r.end - r.pos : undefined,
      messageText: toChain(r),
    };
  });
  const file = d.fileName === undefined ? undefined : getFile(d.fileName);
  if (!file) return { file: undefined, name, message, relatedInformation };
  return {
    file,
    name,
    message,
    relatedInformation,
    start: d.pos,
    length: d.end - d.pos,
  };
};

const diagnostics: TSLDiagnostic[] = configErrors.map((d) =>
  toTSLDiagnostic(d, () => undefined),
);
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

for (const { program, configFile } of programs) {
  if (values.timing && programs.length > 1) {
    console.log(`Linting ${configFile}`);
  }
  const sourceFiles = new Map<string, SourceFile>();
  const getFile = (fileName: string) => {
    let file = sourceFiles.get(fileName);
    if (!file) {
      file = program.getSourceFile(fileName) as SourceFile | undefined;
      if (file) sourceFiles.set(fileName, file);
    }
    return file;
  };

  const configStart = performance.now();
  const { config } = await loadConfig(program.getCurrentDirectory());
  const { lint, allRules, aggregate, getUnusedIgnoreComments, timingMaps } =
    initRules(program, config ?? { rules: core.all() }, values.timing, true);
  if (values.timing) {
    console.log(
      `Config with ${allRules.size} ${
        allRules.size === 1 ? "rule" : "rules"
      } loaded in ${displayTiming(configStart)}`,
    );
  }

  // TS diagnostics, grouped by file to interleave them with lint reports
  const tsDiagnostics = new Map<string | undefined, TSLDiagnostic[]>();
  if (!values["lint-only"]) {
    const typecheckStart = performance.now();
    const seen = new Set<string>();
    for (const d of [
      ...program.getConfigFileParsingDiagnostics(),
      ...program.getProgramDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...program.getSyntacticDiagnostics(),
      ...program.getSemanticDiagnostics(),
    ]) {
      const key = `${d.fileName ?? ""}:${d.pos}:${d.code}:${d.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const tslDiagnostic = toTSLDiagnostic(d, getFile);
      const fileName = tslDiagnostic.file?.fileName;
      let fileDiagnostics = tsDiagnostics.get(fileName);
      if (!fileDiagnostics) {
        fileDiagnostics = [];
        tsDiagnostics.set(fileName, fileDiagnostics);
      }
      fileDiagnostics.push(tslDiagnostic);
    }
    if (values.timing) {
      console.log(`Typecheck: ${displayTiming(typecheckStart)}`);
    }
  }
  diagnostics.push(...(tsDiagnostics.get(undefined) ?? []));
  tsDiagnostics.delete(undefined);

  const lintStart = performance.now();
  const toReport = (
    sourceFile: SourceFile,
    r: Report,
  ): TSLDiagnostic & { file: SourceFile } => {
    const start = "node" in r ? r.node.getStart() : r.start;
    const end = "node" in r ? r.node.getEnd() : r.end;
    return {
      file: sourceFile,
      name: r.type === "rule" ? r.rule.name : "tsl-unused-ignore",
      message: r.message,
      start,
      length: end - start,
    };
  };

  const files = program
    .getSourceFileNames()
    .filter((f) => !program.getSourceFileMetadata(f)?.isDefaultLibrary)
    .sort();
  const reportsByFile = new Map<string, TSLDiagnostic[]>();
  for (const fileName of files) {
    const sourceFile = getFile(fileName)!;
    const fileReports: TSLDiagnostic[] = [];
    reportsByFile.set(fileName, fileReports);
    lint(sourceFile, (r) => fileReports.push(toReport(sourceFile, r)));
  }
  for (const [sourceFile, reports] of aggregate()) {
    const fileReports = reportsByFile.get(sourceFile.fileName)!;
    for (const r of reports) fileReports.push(toReport(sourceFile, r));
  }
  for (const fileName of files) {
    const sourceFile = getFile(fileName)!;
    const fileReports = reportsByFile.get(fileName)!;
    for (const r of getUnusedIgnoreComments(sourceFile)) {
      fileReports.push(toReport(sourceFile, r));
    }
    diagnostics.push(...(tsDiagnostics.get(fileName) ?? []), ...fileReports);
    tsDiagnostics.delete(fileName);
  }
  // TS errors in files that were not listed (default libraries)
  for (const fileDiagnostics of tsDiagnostics.values()) {
    diagnostics.push(...fileDiagnostics);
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

api.close();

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
  process.exitCode = 1;
}
