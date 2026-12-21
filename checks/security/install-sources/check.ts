import {
  DECLARING,
  FIXTURES,
  SOURCES,
  baseOf,
  capped,
  configsFor,
  declaredDependencies,
  defineRepoCheck,
  fail,
  hostOf,
  info,
  isCommentLine,
  lineAt,
  msg,
  pass,
  pipGitRef,
  repoOf,
  skip,
  unreadFiles,
  warn,
  type Component,
  type Finding,
} from "../../../src/sdk.ts";

const { integrityIn, git: GIT, commit: COMMIT, commitInUrl: COMMIT_IN_URL, http: HTTP, pipGit: PIP_GIT, configs: CONFIGS } = SOURCES;
// Every config finding turns a TLS or HTTP protection off.
const FAILING = new Set(CONFIGS.flatMap((c) => c.rules.map((r) => r.key)).concat("http", "http_registry"));

/** A git ref that names a full commit; npm's "commit::path:sub" counts when one part is a commit. */
const pinned = (ref: string) => ref.split("::").some((part) => COMMIT.test(part));

export default defineRepoCheck({
  run(repo) {
    const own = (f: string) => !FIXTURES.test(f);
    const findings: Finding[] = [];

    // Lockfiles: where each package is downloaded from and whether the download is checked.
    const lockfiles = repo.lockfiles.filter(own);
    const bySource = new Map<string, Component[]>();
    for (const c of repo.components) if (c.resolved !== undefined && own(c.source)) bySource.set(c.source, [...(bySource.get(c.source) ?? []), c]);
    for (const [lock, components] of bySource) {
      const text = repo.read(lock) ?? "";
      const at = (needle: string) => {
        const i = text.indexOf(needle);
        return i >= 0 ? lineAt(text, i) : undefined;
      };
      const hashed = integrityIn.includes(baseOf(lock));
      for (const c of components) {
        const url = c.resolved!;
        const params = { name: c.name, version: c.version };
        // yarn Berry writes "name@npm:1.2.3"; the bare spec would also match dependency lines of other packages.
        const line = at(url.startsWith("npm:") ? `${c.name}@${url}` : url);
        // Over http:// with a hash the package manager still verifies the content.
        if (HTTP.test(url)) {
          if (!c.integrity) findings.push({ file: lock, line, key: "http", params: { ...params, host: hostOf(url) ?? "" } });
        } else if (GIT.test(url)) {
          if (!COMMIT_IN_URL.test(url)) findings.push({ file: lock, line, key: "git_lockfile", params });
        } else if (hashed && !c.integrity && (/^https:\/\//i.test(url) || url.startsWith("npm:"))) {
          findings.push({ file: lock, line, key: "no_integrity", params });
        }
      }
    }

    // Manifests: git dependencies that follow a branch or tag.
    const manifests = repo.files.filter((f) => own(f) && (DECLARING as readonly string[]).includes(baseOf(f)));
    for (const manifest of manifests) {
      for (const d of declaredDependencies(repo, manifest)) {
        if (d.kind !== "git" || pinned(d.ref ?? "")) continue;
        findings.push({ file: manifest, line: d.line, key: d.ref ? "git_ref" : "git_no_ref", params: { name: d.name, ref: d.ref ?? "" } });
      }
    }

    // Package manager configs and requirements files, line by line.
    const configs = repo.files.filter((f) => own(f) && CONFIGS.some((c) => c.files.test(f)));
    for (const file of configs) {
      const matching = configsFor(file);
      const rules = matching.flatMap((c) => c.rules);
      const requirements = matching.some((c) => c.pip);
      (repo.read(file) ?? "").split("\n").forEach((line, i) => {
        if (isCommentLine(line)) return;
        const rule = rules.find((r) => r.re.test(line));
        if (rule) {
          findings.push({ file, line: i + 1, key: rule.key, params: {} });
          return;
        }
        const registry = matching.map((c) => c.registry?.exec(line)?.[1]).find(Boolean);
        if (registry && HTTP.test(registry)) {
          findings.push({ file, line: i + 1, key: "http_registry", params: { host: hostOf(registry) ?? "" } });
          return;
        }
        const git = requirements && PIP_GIT.exec(line)?.[1];
        if (git) {
          const ref = pipGitRef(git);
          if (!pinned(ref)) findings.push({ file, line: i + 1, key: ref ? "git_ref" : "git_no_ref", params: { name: repoOf(git), ref } });
        }
      });
    }

    const checked = new Set([...lockfiles, ...manifests, ...configs]).size;
    if (findings.length) {
      const failing = findings.filter((f) => FAILING.has(f.key ?? "")).length;
      const message = msg("found", { count: findings.length });
      return failing ? fail(message, capped(findings)) : warn(message, capped(findings));
    }
    // A lockfile or config that could not be read was never looked at: no pass (#85).
    const gaps = [...repo.coverage.lockfiles.failed.map((f) => f.file).filter(own), ...unreadFiles(repo, configs)];
    if (gaps.length) return info(msg("gaps", { count: gaps.length }), capped(gaps.map((file): Finding => ({ file, key: "unread" }))));
    if (!checked) return skip(msg("nothing"));
    return pass(msg("none", { count: checked }));
  },
});
