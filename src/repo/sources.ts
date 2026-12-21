// Where packages come from: the patterns of data/install-sources.yml and the URL helpers that security/install-sources
// and the repository coverage (src/repo/coverage.ts) share, so both read a source the same way.

import { loadYaml } from "../data.ts";

interface Rule { key: string; pattern: string }
const DATA = loadYaml<{
  integrity_in: string[];
  git: string;
  commit: string;
  commit_in_url: string;
  http: string;
  pip_git: string;
  configs: Array<{ files: string; pip_git?: boolean; registry?: string; rules: Rule[] }>;
}>("data/install-sources.yml");

export const SOURCES = {
  /** Lockfiles whose format records a hash for every download. */
  integrityIn: DATA.integrity_in,
  /** A resolved source or spec that is a git repository. */
  git: new RegExp(DATA.git),
  commit: new RegExp(DATA.commit),
  commitInUrl: new RegExp(DATA.commit_in_url),
  http: new RegExp(DATA.http, "i"),
  /** A pip requirement from git, group 1 the URL. */
  pipGit: new RegExp(DATA.pip_git),
  /** Package manager configs: which files, their rules, the line that sets a registry (group 1 the URL), pip git lines. */
  configs: DATA.configs.map((c) => ({
    files: new RegExp(c.files),
    pip: !!c.pip_git,
    registry: c.registry ? new RegExp(c.registry) : undefined,
    rules: c.rules.map((r) => ({ key: r.key, re: new RegExp(r.pattern) })),
  })),
};

/** The configs of data/install-sources.yml that apply to a file. */
export const configsFor = (path: string) => SOURCES.configs.filter((c) => c.files.test(path));

/** A comment line in a package manager config or requirements file. */
export const isCommentLine = (line: string) => /^\s*[#;]/.test(line);

/**
 * Host of a URL ("git+https://", "registry+https://" included), never user, password, path or query: a token in the URL
 * stays out of the report. Undefined for anything that is not a URL with "://", such as a local path.
 */
export function hostOf(url: string): string | undefined {
  if (!/^[a-z][\w+.-]*:\/\//i.test(url)) return undefined;
  try {
    return new URL(url.replace(/^[a-z]+\+/i, "")).hostname.replace(/\.$/, "") || undefined;
  } catch {
    // credentials end at the last @ before the path: a password may contain a raw @
    return url.replace(/^[a-z+]+:\/\/(?:[^/]*@)?/i, "").split(/[/:?#]/)[0].replace(/\.$/, "") || undefined;
  }
}

/**
 * A git repository as host and path, without credentials, ref, query or fragment: "github.com/org/repo", also for
 * scp-style "git@github.com:org/repo.git", GitHub tarballs and pip's "git+https://host/repo.git@v1#egg=x".
 */
export function repoOf(url: string): string {
  const s = url.replace(/^[a-z]+\+/i, "").replace(/[?#].*$/, "");
  // credentials end at the last @ before the path (a password may contain a raw @), in URLs and scp style
  const url_ = /^[a-z]+:\/\//i.test(s);
  const scp = url_ ? null : /^([\w.-]+):(?!\/\/)(.+)$/.exec(s.replace(/^[^/]*@(?=[\w.-]+:)/, ""));
  const path = scp ? `${scp[1]}/${scp[2]}` : s.replace(/^[a-z]+:\/\/(?:[^/]*@)?/i, "");
  // A GitHub tarball (yarn classic): codeload.github.com/org/repo/tar.gz/<commit>.
  const codeload = /^codeload\.github\.com\/([^/]+\/[^/]+)/.exec(path);
  if (codeload) return `github.com/${codeload[1]}`;
  return path.replace(/@[^/]*$/, "").replace(/\.git$/, "");
}
