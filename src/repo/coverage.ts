// What the repository scan could not see: package files without a parser, private package sources,
// submodules. Only names them; nothing here contacts a registry or a remote.

import { loadYaml } from "../data.ts";
import { hostIn } from "../text.ts";
import type { Component, RepoCoverage } from "../sdk.ts";
import { SOURCES, configsFor, hostOf, isCommentLine, repoOf } from "./sources.ts";

const ECOSYSTEMS = loadYaml<{ unsupported: Record<string, string>; public_registries: string[]; registry_in_resolved: string[] }>("data/ecosystems.yml");
const REGISTRY_IN_RESOLVED = new Set<string>(ECOSYSTEMS.registry_in_resolved);
const UNSUPPORTED = Object.entries(ECOSYSTEMS.unsupported).map(([name, ecosystem]) => ({ re: new RegExp(name), ecosystem }));

/** Package files of ecosystems without a parser (data/ecosystems.yml `unsupported`). */
export function unsupportedFiles(files: string[]): RepoCoverage["unsupported"] {
  return files.flatMap((file) => {
    const name = file.split("/").pop() ?? "";
    const hit = UNSUPPORTED.find((u) => u.re.test(name));
    return hit ? [{ file, ecosystem: hit.ecosystem }] : [];
  });
}

type Source = RepoCoverage["private"][number];

const isPublic = (host: string) => ECOSYSTEMS.public_registries.some((r) => hostIn(host, r));
const GO_REPLACE = /^\s*(?:replace\s+)?(\S+)(?:\s+v\S+)?\s+=>\s+(\S+)/;

/**
 * Package sources outside the public registries, one per file and source: registries and indexes set in package manager
 * configs and requirements files, pip git requirements (patterns in data/install-sources.yml, as security/install-sources
 * reads them), the `resolved` source the lockfile parsers keep per component, and go `replace`.
 */
export function privateSources(files: string[], read: (path: string) => string | undefined, components: Pick<Component, "ecosystem" | "resolved" | "source">[] = []): Source[] {
  const found = new Map<string, Source>();
  const add = (file: string, kind: Source["kind"], source: string | undefined) => {
    if (source) found.set(`${file}\n${kind}\n${source}`, { file, kind, source });
  };
  const registry = (file: string, url: string) => {
    const host = hostOf(url);
    if (host && !isPublic(host)) add(file, "registry", host);
  };
  for (const c of components) {
    if (!c.resolved) continue;
    if (SOURCES.git.test(c.resolved)) add(c.source, "git", repoOf(c.resolved));
    else if (/^https?:/i.test(c.resolved) && REGISTRY_IN_RESOLVED.has(c.ecosystem)) registry(c.source, c.resolved);
  }
  for (const file of files) {
    const configs = configsFor(file);
    if (configs.length) {
      for (const line of (read(file) ?? "").split("\n")) {
        if (isCommentLine(line)) continue;
        for (const c of configs) {
          const url = c.registry?.exec(line)?.[1];
          if (url) registry(file, url);
          const git = c.pip && SOURCES.pipGit.exec(line)?.[1];
          if (git) add(file, "git", repoOf(git));
        }
      }
    } else if (file === "go.mod" || file.endsWith("/go.mod")) {
      goReplaces(read(file) ?? "").forEach((r) => add(file, "replace", r));
    }
  }
  // By file, in the order of the file list; within a file in the order found.
  const order = new Map(files.map((f, i) => [f, i]));
  return [...found.values()].sort((a, b) => (order.get(a.file) ?? -1) - (order.get(b.file) ?? -1));
}

/** `replace` directives of a go.mod, single lines and blocks, as "old => new". */
function goReplaces(mod: string): string[] {
  const lines = [
    ...mod.split(/^replace[ \t]*\(/m).slice(1).flatMap((b) => b.split("\n)")[0].split("\n")),
    ...[...mod.matchAll(/^replace[ \t]+[^(\n].*$/gm)].map((m) => m[0]),
  ];
  return lines.flatMap((line) => {
    const m = GO_REPLACE.exec(line.replace(/\/\/.*$/, ""));
    return m ? [`${m[1]} => ${m[2]}`] : [];
  });
}

/** Submodule paths named in the .gitmodules files of the scanned files, relative to the repository. */
export function gitmodulePaths(files: string[], read: (path: string) => string | undefined): string[] {
  return files.filter((f) => f === ".gitmodules" || f.endsWith("/.gitmodules")).flatMap((file) => {
    const dir = file.slice(0, -".gitmodules".length);
    return [...(read(file) ?? "").matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => dir + m[1].replace(/\/$/, ""));
  });
}
