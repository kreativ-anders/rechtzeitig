// One small parser per lockfile. Each returns components without purl; purl() adds it.

import { parse as parseYaml, parseAllDocuments } from "yaml";
import { loadYaml } from "../data.ts";
import type { Component, Ecosystem } from "../sdk.ts";
import { baseOf } from "../text.ts";

type Parsed = Omit<Component, "purl" | "source">;
type Parser = (text: string) => Parsed[];

/** Lockfile name → parser. A new ecosystem is one entry here plus purl() below. */
export const LOCKFILES: Record<string, Parser> = {
  "package-lock.json": npmLock,
  "npm-shrinkwrap.json": npmLock,
  "pnpm-lock.yaml": pnpmLock,
  "yarn.lock": yarnLock,
  "composer.lock": composerLock,
  "pubspec.lock": pubspecLock,
  "Cargo.lock": (t) => tomlPackages(t, "cargo"),
  "uv.lock": (t) => tomlPackages(t, "pypi"),
  "poetry.lock": (t) => tomlPackages(t, "pypi"),
  "requirements.txt": requirements,
  "go.mod": goMod,
};

/** Parser for a file path: its name in LOCKFILES, and requirements*.txt as requirements.txt. */
export function parserFor(path: string): Parser | undefined {
  const name = path.split("/").pop() ?? "";
  if (/^requirements.*\.txt$/.test(name)) return requirements;
  return Object.hasOwn(LOCKFILES, name) ? LOCKFILES[name] : undefined;
}

const PACKAGES = loadYaml<{ lockfiles: Record<string, Record<string, Record<string, string[]>>>; partial_locks: Record<string, string[]> }>("data/packages.yml");

/** Lockfile name → its ecosystem, the manifest it locks and the package manager that writes it (data/packages.yml `lockfiles`). */
export const LOCKFILE_OF = new Map<string, { ecosystem: string; manifest: string; manager: string }>(
  Object.entries(PACKAGES.lockfiles).flatMap(([ecosystem, manifests]) =>
    Object.entries(manifests).flatMap(([manifest, managers]) =>
      Object.entries(managers).flatMap(([manager, files]) => files.map((file) => [file, { ecosystem, manifest, manager }] as const)),
    ),
  ),
);

/** Manifest name → the lockfiles that lock it, with a parser or without. Only parsed ones can be compared (lockfilesFor()). */
export const LOCKS: Record<string, string[]> = {};
for (const [file, { manifest }] of LOCKFILE_OF) (LOCKS[manifest] ??= []).push(file);

/** Manifest name → files that lock it for an SBOM: its lockfiles and pinned lists that may hold only part of it (`partial_locks`). */
export const MANIFESTS: Record<string, string[]> = Object.fromEntries(
  Object.entries(LOCKS).map(([manifest, locks]) => [manifest, [...locks, ...(PACKAGES.partial_locks[manifest] ?? [])]]),
);

/** true for a lockfile of data/packages.yml or a file with a parser (requirements*.txt, go.mod). */
export const isLockfile = (path: string) => LOCKFILE_OF.has(baseOf(path)) || !!parserFor(path);

export function purl(c: { ecosystem: Ecosystem; name: string; version: string }): string {
  const v = encodeURIComponent(c.version);
  switch (c.ecosystem) {
    case "npm":
      return `pkg:npm/${c.name.replace(/^@/, "%40")}@${v}`;
    case "pypi":
      return `pkg:pypi/${c.name.toLowerCase().replace(/[._]/g, "-")}@${v}`;
    case "go":
      return `pkg:golang/${c.name}@${v}`;
    default:
      return `pkg:${c.ecosystem}/${c.name}@${v}`;
  }
}

// Raw lockfile shapes, only the fields read here.
interface NpmPackage { name?: string; version?: string; license?: string | { type?: string }; dev?: boolean; devOptional?: boolean; link?: boolean; resolved?: string; integrity?: string }
interface NpmV1Dependency { version: string; dev?: boolean; resolved?: string; integrity?: string; dependencies?: Record<string, NpmV1Dependency> }
interface NpmLock { packages?: Record<string, NpmPackage>; dependencies?: Record<string, NpmV1Dependency> }

/** A non-empty string from a parsed file, or undefined: lockfiles are untrusted and may hold any type. */
function str(value: unknown): string | undefined {
  return (typeof value === "string" && value) || (typeof value === "number" && Number.isFinite(value) && String(value)) || undefined;
}

/** `resolved` and `integrity` of a component, only those the lockfile has. */
const fetched = (resolved: string | undefined, integrity?: string) => ({ ...(resolved && { resolved }), ...(integrity && { integrity }) });

function npmLock(source: string): Parsed[] {
  const lock = (JSON.parse(source) ?? {}) as NpmLock;
  const out: Parsed[] = [];
  for (const [path, p] of Object.entries(lock.packages ?? {})) {
    if (!path || p?.link || !str(p?.version)) continue;
    const name = str(p.name) ?? path.split("node_modules/").pop();
    if (!name) continue;
    const license = str(p.license) ?? str((p.license as { type?: unknown } | undefined)?.type);
    // A workspace folder ("packages/a") is the package itself, not a download.
    const resolved = str(p.resolved) ?? (path.includes("node_modules/") ? undefined : path);
    out.push({ ecosystem: "npm", name, version: str(p.version)!, license, dev: !!(p.dev || p.devOptional), ...fetched(resolved, str(p.integrity)) });
  }
  if (!lock.packages) {
    // lockfileVersion 1
    const walk = (deps: Record<string, NpmV1Dependency> = {}) => {
      for (const [name, d] of Object.entries(deps ?? {})) {
        const version = str(d?.version);
        if (version) out.push({ ecosystem: "npm", name, version, dev: !!d.dev, ...fetched(str(d.resolved), str(d.integrity)) });
        walk(d?.dependencies);
      }
    };
    walk(lock.dependencies);
  }
  return out;
}

type PnpmRefs = Record<string, string | { version: string }>;
interface PnpmDeps { dependencies?: PnpmRefs; optionalDependencies?: PnpmRefs; devDependencies?: PnpmRefs }
interface PnpmResolution { integrity?: string; tarball?: string; type?: string; repo?: string; commit?: string; directory?: string }
interface PnpmPackage { name?: string; version?: string; license?: string; dev?: boolean; resolution?: PnpmResolution }
interface PnpmLock { lockfileVersion?: string | number; importers?: Record<string, PnpmDeps>; packages?: Record<string, PnpmPackage>; snapshots?: Record<string, PnpmDeps> }

/**
 * v5 keys: /name/1.2.3_peer. v6: /name@1.2.3(peer). v9: name@1.2.3, with the dependency graph in
 * `snapshots` and no dev flag, so dev is what production importers do not reach. pnpm 10 and later may write
 * the package manager and config dependencies it installs as a first document of their own, before the lockfile.
 */
function pnpmLock(text: string): Parsed[] {
  return pnpmDocuments(text).flatMap(pnpmDocument);
}

/** Every YAML document of a pnpm-lock.yaml; throws when one does not parse. */
export function pnpmDocuments(text: string): PnpmLock[] {
  return parseAllDocuments(text).map((doc) => {
    if (doc.errors.length) throw doc.errors[0];
    return (doc.toJS() ?? {}) as PnpmLock;
  });
}

function pnpmDocument(lock: PnpmLock): Parsed[] {
  const v5 = String(lock.lockfileVersion ?? "").startsWith("5");
  const prod = lock.snapshots ? pnpmReachable(lock) : undefined;
  return Object.entries(lock.packages ?? {}).flatMap(([key, p]) => {
    const spec = v5 ? pnpmV5Spec(key) : pnpmSpec(key);
    const name = str(p?.name) ?? spec?.name;
    const version = str(p?.version) ?? spec?.version;
    if (!name || !version) return [];
    const dev = prod ? !prod.has(`${name}@${version}`) : p?.dev === true;
    return [{ ecosystem: "npm" as const, name, version, license: str(p?.license), dev, ...fetched(pnpmResolved(p?.resolution), str(p?.resolution?.integrity)) }];
  });
}

/** Tarball URL, git repository with its commit, or local folder of a pnpm `resolution`; undefined for the registry. */
function pnpmResolved(r: PnpmResolution | undefined): string | undefined {
  const repo = str(r?.repo);
  if (r?.type === "git" && repo) return `${repo.startsWith("git+") ? "" : "git+"}${repo}#${str(r.commit) ?? ""}`;
  const directory = str(r?.directory);
  return str(r?.tarball) ?? (directory && `file:${directory}`);
}

function pnpmSpec(key: string): { name: string; version: string } | undefined {
  const spec = key.replace(/^\//, "").replace(/\(.*$/, "");
  const at = spec.lastIndexOf("@");
  return at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : undefined;
}

function pnpmV5Spec(key: string): { name: string; version: string } | undefined {
  const m = /^\/((?:@[^/]+\/)?[^/@]+)\/([^/_]+)/.exec(key);
  return m ? { name: m[1], version: m[2] } : undefined;
}

/** "name@version" of every package that a production dependency of an importer reaches. */
function pnpmReachable(lock: PnpmLock): Set<string> {
  const ref = (name: string, r: string | { version: string }) => {
    const v = typeof r === "string" ? r : str(r?.version) ?? "";
    // An alias points at another package: "string-width@4.2.3".
    return v.replace(/\(.*$/, "").lastIndexOf("@") > 0 ? v : `${name}@${v}`;
  };
  const prodRefs = (d: PnpmDeps | undefined) => Object.entries({ ...d?.dependencies, ...d?.optionalDependencies }).map(([n, r]) => ref(n, r));
  const queue = Object.values(lock.importers ?? {}).flatMap(prodRefs);
  const seen = new Set<string>();
  while (queue.length) {
    const key = queue.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    queue.push(...prodRefs(lock.snapshots?.[key]));
  }
  return new Set([...seen].map((k) => k.replace(/\(.*$/, "")));
}

/**
 * Yarn classic and Berry. An entry header lists descriptors ("alias@npm:lodash@^4", lodash@^4.17.0);
 * the package name comes from Berry's `resolution`, else from an `npm:` alias target, else from the
 * first descriptor. Other protocols (file:, link:, git URLs) keep the name before their "@".
 */
function yarnLock(text: string): Parsed[] {
  const out: Parsed[] = [];
  let entry: { descriptors: string[]; version?: string; resolution?: string; resolved?: string; integrity?: string; checksum?: string; conditions?: boolean } | undefined;
  const flush = () => {
    const name = entry && yarnName(entry.descriptors, entry.resolution);
    if (name && entry?.version && !entry.version.includes("use.local")) {
      // Classic: resolved URL, integrity or the sha1 after "#" in that URL. Berry: the protocol part of resolution, checksum.
      // Berry keeps no checksum for packages bound to a platform (conditions: os=...), so no source for those either.
      const berry = entry.conditions && !entry.checksum ? undefined : entry.resolution && splitIdent(entry.resolution)?.[1];
      const resolved = entry.resolved ?? berry;
      const sha1 = entry.resolved && /^https?:[^#]*#([0-9a-f]{40})$/.exec(entry.resolved)?.[1];
      out.push({ ecosystem: "npm", name, version: entry.version, dev: false, ...fetched(resolved, entry.integrity ?? entry.checksum ?? sha1) });
    }
    entry = undefined;
  };
  for (const line of text.split("\n")) {
    if (/^\S.*:$/.test(line) && !line.startsWith("#")) {
      flush();
      if (!line.startsWith("__metadata")) entry = { descriptors: line.slice(0, -1).split(",").map((d) => d.trim().replace(/^"|"$/g, "")) };
      continue;
    }
    if (!entry) continue;
    entry.version ??= /^ {2}version:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    entry.resolution ??= /^ {2}resolution:\s+"?([^"\s]+)"?/.exec(line)?.[1];
    entry.resolved ??= /^ {2}resolved:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    entry.integrity ??= /^ {2}integrity:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    entry.checksum ??= /^ {2}checksum:\s+"?([^"\s]+)"?/.exec(line)?.[1];
    entry.conditions ||= /^ {2}conditions:/.test(line);
  }
  flush();
  return out;
}

/** "name@range" or "@scope/name@range" split at the "@" that ends the name. */
function splitIdent(spec: string): [string, string] | undefined {
  const at = spec.indexOf("@", 1);
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : undefined;
}

const NPM_NAME = /^(?:@[\w.~-]+\/)?[\w.~-]+$/;

function yarnName(descriptors: string[], resolution: string | undefined): string | undefined {
  // Berry: resolution: "lodash@npm:4.17.20" names the package, also for aliases.
  if (resolution) return splitIdent(resolution)?.[0];
  for (const d of descriptors) {
    const range = splitIdent(d)?.[1];
    if (!range?.startsWith("npm:")) continue;
    // Classic alias: npm:lodash@4.17.20, npm:@scope/pkg@1.0.0 or npm:lodash. A bare range (Berry's npm:^4) keeps the name.
    const target = range.slice(4);
    const inner = splitIdent(target)?.[0];
    if (inner) return inner;
    if (NPM_NAME.test(target) && !/^\d/.test(target)) return target;
  }
  return splitIdent(descriptors[0] ?? "")?.[0];
}

interface ComposerPackage { name: string; version: string | number; license?: string[]; dist?: { url?: string; shasum?: string }; source?: { url?: string; reference?: string } }

function composerLock(source: string): Parsed[] {
  const lock = (JSON.parse(source) ?? {}) as { packages?: ComposerPackage[]; "packages-dev"?: ComposerPackage[] };
  const map = (list: ComposerPackage[] = [], dev: boolean) =>
    (Array.isArray(list) ? list : []).flatMap((p) => {
      const name = str(p?.name);
      const version = str(p?.version)?.replace(/^v/, "");
      if (!name || !version) return [];
      const license = Array.isArray(p.license) ? p.license.filter((l) => typeof l === "string").join(" OR ") || undefined : undefined;
      const source = str(p.source?.url) && `${p.source!.url}#${str(p.source!.reference) ?? ""}`;
      return [{ ecosystem: "composer" as const, name, version, license, dev, ...fetched(str(p.dist?.url) ?? source, str(p.dist?.shasum)) }];
    });
  return [...map(lock.packages, false), ...map(lock["packages-dev"], true)];
}

interface PubspecPackage { source?: string; version?: string; dependency?: string; description?: string | { url?: string; "resolved-ref"?: string; sha256?: string } }

function pubspecLock(source: string): Parsed[] {
  const lock = (parseYaml(source) ?? {}) as { packages?: Record<string, PubspecPackage> };
  return Object.entries(lock.packages ?? {}).flatMap(([name, p]) => {
    const version = str(p?.version);
    if (!version || (p.source !== "hosted" && p.source !== "git")) return [];
    const d = typeof p.description === "object" ? p.description : undefined;
    const url = str(d?.url);
    const resolved = url && p.source === "git" ? `git+${url}#${str(d?.["resolved-ref"]) ?? ""}` : url;
    return [{ ecosystem: "pub" as const, name, version, dev: p.dependency === "direct dev", ...fetched(resolved, str(d?.sha256)) }];
  });
}

// Cargo.lock, uv.lock and poetry.lock share the [[package]] layout.
function tomlPackages(text: string, ecosystem: "cargo" | "pypi"): Parsed[] {
  return text.split(/^\[\[package\]\]$/m).slice(1).flatMap((block) => {
    const field = (key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(block)?.[1];
    const name = field("name");
    const version = field("version");
    if (!name || !version) return [];
    // Local workspace members are not dependencies.
    if (ecosystem === "cargo" && !/^source\s*=/m.test(block)) return [];
    if (/^source\s*=\s*\{\s*(editable|virtual)\s*=/m.test(block)) return [];
    return [{ ecosystem, name, version, dev: field("category") === "dev", ...fetched(tomlResolved(block, ecosystem), tomlHash(block)) }];
  });
}

/** Cargo's `checksum`, or the first `hash = "sha256:..."` of uv's and Poetry's files. */
const tomlHash = (block: string) => /^checksum\s*=\s*"([^"]+)"/m.exec(block)?.[1] ?? /\bhash\s*=\s*"([^"]+)"/.exec(block)?.[1];

/**
 * Cargo: `source = "registry+https://..."` without its "registry+"/"sparse+". uv: `source = { registry|git|url|path = "..." }`.
 * Poetry: `[package.source]` with type, url and resolved_reference. Git sources keep "git+" and the commit after "#".
 */
function tomlResolved(block: string, ecosystem: "cargo" | "pypi"): string | undefined {
  if (ecosystem === "cargo") return /^source\s*=\s*"([^"]*)"/m.exec(block)?.[1].replace(/^(registry|sparse)\+/, "");
  const uv = /^source\s*=\s*\{\s*(registry|git|url|path|directory)\s*=\s*"([^"]*)"/m.exec(block);
  if (uv) return uv[1] === "git" ? `git+${uv[2]}` : uv[1] === "path" || uv[1] === "directory" ? `file:${uv[2]}` : uv[2];
  const poetry = block.split(/^\[package\.source\]$/m)[1]?.split(/^\[/m)[0];
  const field = (key: string) => poetry && new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(poetry)?.[1];
  const url = field("url");
  if (!url) return undefined;
  const type = field("type");
  if (type === "git") return `git+${url}#${field("resolved_reference") ?? ""}`;
  return type === "file" || type === "directory" ? `file:${url}` : url;
}

function requirements(text: string): Parsed[] {
  return text.split("\n").flatMap((line) => {
    const m = /^\s*([A-Za-z0-9._-]+)(\[[^\]]*\])?\s*==\s*([^\s;#]+)/.exec(line);
    return m ? [{ ecosystem: "pypi" as const, name: m[1], version: m[3], dev: false }] : [];
  });
}

function goMod(text: string): Parsed[] {
  // Text after each "require (" up to the closing ")" line. Split instead of a lazy regex: linear on any input.
  const blocks = text.split(/^require[ \t]*\(/m).slice(1).flatMap((b) => b.split("\n)")[0].split("\n"));
  const single = [...text.matchAll(/^require[ \t]+(\S+)[ \t]+(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`);
  return [...blocks, ...single].flatMap((line) => {
    const m = /^\s*(\S+)\s+(v\S+)/.exec(line);
    return m ? [{ ecosystem: "go" as const, name: m[1], version: m[2], dev: false }] : [];
  });
}
