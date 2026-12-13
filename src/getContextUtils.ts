import type { Program } from "typescript/sync";
import {
  typeHasFlag,
  typeHasSymbolFlag,
  typeOrUnionHasFlag,
} from "./rules/_utils/index.ts";
import {
  intersectionConstituents,
  unionConstituents,
} from "./rules/_utils/types.ts";
import type { Checker, Context } from "./types.ts";

export const getChecker = (program: Program) =>
  program.getProject().checker as unknown as Checker;

export const getContextUtils = (program: Program): Context["utils"] => ({
  unionConstituents,
  intersectionConstituents,
  typeHasFlag,
  typeOrUnionHasFlag,
  typeHasSymbolFlag,
  getConstrainedTypeAtLocation(node) {
    const checker = getChecker(program);
    const nodeType = checker.getTypeAtLocation(node);
    return checker.getBaseConstraintOfType(nodeType) ?? nodeType;
  },
});
