// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { type ArchViolation, toPosixPath, type WorkspacePackage } from "./types.js";

interface FolderEdge {
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
}

/**
 * Collects relative imports between the top-level folders of each workspace's `src/` and
 * reports every cycle among them. Files directly in `src/` (barrels and entry points) are not
 * folders and are skipped, as are tests.
 */
export class FolderGraph {
  /** `"<ws relDir>\0<from folder>\0<to folder>"` -> first import seen. */
  private readonly edges = new Map<string, FolderEdge>();

  addImports(
    ws: WorkspacePackage,
    relPosixPath: string,
    imports: readonly { readonly specifier: string; readonly line: number }[],
  ): void {
    const srcPrefix = `${ws.relDir}/src/`;
    if (!relPosixPath.startsWith(srcPrefix)) {
      return;
    }
    const fromFolder = topFolder(relPosixPath.slice(srcPrefix.length));
    if (fromFolder === null) {
      return;
    }
    for (const imp of imports) {
      if (!imp.specifier.startsWith(".")) {
        continue;
      }
      const target = toPosixPath(
        path.posix.normalize(path.posix.join(path.posix.dirname(relPosixPath), imp.specifier)),
      );
      if (!target.startsWith(srcPrefix)) {
        continue;
      }
      const targetRel = target.slice(srcPrefix.length);
      // `../market` names the folder itself (its index); a dotted name is a file in src/.
      const toFolder =
        topFolder(targetRel) ??
        (targetRel.length > 0 && !targetRel.includes(".") ? targetRel : null);
      if (toFolder === null || toFolder === fromFolder) {
        continue;
      }
      const key = `${ws.relDir}\0${fromFolder}\0${toFolder}`;
      if (!this.edges.has(key)) {
        this.edges.set(key, { file: relPosixPath, line: imp.line, specifier: imp.specifier });
      }
    }
  }

  check(): ArchViolation[] {
    const byWorkspace = new Map<string, Map<string, Set<string>>>();
    for (const key of this.edges.keys()) {
      const [ws = "", from = "", to = ""] = key.split("\0");
      let graph = byWorkspace.get(ws);
      if (graph === undefined) {
        graph = new Map();
        byWorkspace.set(ws, graph);
      }
      let out = graph.get(from);
      if (out === undefined) {
        out = new Set();
        graph.set(from, out);
      }
      out.add(to);
    }
    const violations: ArchViolation[] = [];
    for (const [ws, graph] of byWorkspace) {
      for (const component of stronglyConnected(graph)) {
        const members = new Set(component);
        for (const from of [...component].sort()) {
          for (const to of [...(graph.get(from) ?? [])].sort()) {
            const edge = members.has(to) ? this.edges.get(`${ws}\0${from}\0${to}`) : undefined;
            if (edge === undefined) {
              continue;
            }
            violations.push({
              rule: "folder-cycles",
              file: edge.file,
              line: edge.line,
              message: `src/${from}/ imports src/${to}/ ('${edge.specifier}'), and the folders ${[...component].sort().join(", ")} import each other in a cycle.`,
              fix: "Move the shared code into the lower folder (or a new one both import) so imports between folders run one way.",
            });
          }
        }
      }
    }
    return violations;
  }
}

function topFolder(srcRelPath: string): string | null {
  const slash = srcRelPath.indexOf("/");
  return slash > 0 ? srcRelPath.slice(0, slash) : null;
}

/** Tarjan's algorithm; returns only components with more than one folder. */
function stronglyConnected(graph: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  let counter = 0;
  const visit = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }
    if (low.get(v) === index.get(v)) {
      const component: string[] = [];
      let w: string | undefined;
      do {
        w = stack.pop();
        if (w !== undefined) {
          onStack.delete(w);
          component.push(w);
        }
      } while (w !== undefined && w !== v);
      if (component.length > 1) {
        components.push(component);
      }
    }
  };
  for (const v of [...graph.keys()].sort()) {
    if (!index.has(v)) {
      visit(v);
    }
  }
  return components;
}
