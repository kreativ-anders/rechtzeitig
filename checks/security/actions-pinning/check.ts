import { WORKFLOWS, compositeActions, defineRepoCheck, info, lineAt, localActionCalls, msg, pass, skip, unreadResult, type Finding, type RepoContext } from "../../../src/sdk.ts";

const USES = /^[ \t]*-?[ \t]*uses:[ \t]*["']?([^"'\s#]+)/gm;
const SHA = /@[0-9a-f]{40}$/;
const DIGEST = /@sha256:[0-9a-f]{64}$/;
/** A reusable workflow (`jobs.<id>.uses`): workflow lockfiles do not cover it, so it needs a SHA. */
const REUSABLE = /^[^/@]+\/[^/@]+\/\.github\/workflows\/[^@]+\.ya?ml@/;
/** GitHub's workflow lockfile, written by `gh actions-lock`. */
const LOCKFILE = ".github/workflows/actions.lock";

interface Lockfile {
  workflows?: Record<string, unknown>;
}

/** Locked `owner/repo@ref` entries per workflow, undefined without a lockfile, null when it cannot be read. */
function lockedRefs(repo: RepoContext): Map<string, Set<string>> | undefined | null {
  if (!repo.files.includes(LOCKFILE)) return undefined;
  const doc = repo.yaml<Lockfile>(LOCKFILE);
  if (!doc || typeof doc !== "object" || !doc.workflows || typeof doc.workflows !== "object") return null;
  const locked = new Map<string, Set<string>>();
  for (const [file, entries] of Object.entries(doc.workflows)) {
    if (!Array.isArray(entries)) return null;
    locked.set(file, new Set(entries.filter((e): e is string => typeof e === "string").map((e) => e.toLowerCase())));
  }
  return locked;
}

/** true when the lockfile records the action's repository at this ref for this workflow (`owner/repo/path@ref` is locked as `owner/repo@ref`). */
function isLocked(locked: Map<string, Set<string>> | undefined | null, file: string, uses: string): boolean {
  const m = /^([^/@]+)\/([^/@]+)(?:\/[^@]*)?@(.+)$/.exec(uses);
  return !!m && !!locked?.get(file)?.has(`${m[1]}/${m[2]}@${m[3]}`.toLowerCase());
}

/** `workflows`: those whose lock entries cover this line, all of them must; none means only a SHA counts. */
function pinned(locked: Map<string, Set<string>> | undefined | null, workflows: string[], uses: string): boolean {
  if (uses.startsWith("./") || uses.startsWith("$/")) return true;
  if (uses.startsWith("docker://")) return DIGEST.test(uses);
  if (SHA.test(uses)) return true;
  return !REUSABLE.test(uses) && workflows.length > 0 && workflows.every((file) => isLocked(locked, file, uses));
}

export default defineRepoCheck({
  run(repo) {
    const workflows = repo.find(WORKFLOWS);
    const actions = compositeActions(repo);
    const files = [...workflows, ...actions];
    if (!files.length) return skip(msg("no_workflows"));
    const locked = lockedRefs(repo);
    const calls = actions.length ? localActionCalls(repo, files) : [];
    /** The workflows that run a composite action, also through another one. A lockfile covers it only for these. */
    const callers = (action: string, seen = new Set<string>()): string[] => {
      if (seen.has(action)) return [];
      seen.add(action);
      return calls.filter((c) => c.action === action).flatMap((c) => (WORKFLOWS.test(c.file) ? [c.file] : callers(c.file, seen)));
    };
    const unpinned: Finding[] = files.flatMap((file) => {
      const text = repo.read(file) ?? "";
      const lockedBy = WORKFLOWS.test(file) ? [file] : callers(file);
      return [...text.matchAll(USES)]
        .filter((m) => !pinned(locked, lockedBy, m[1]))
        .map((m) => ({ file, line: lineAt(text, m.index), text: m[1] }));
    });
    const broken: Finding[] = locked === null && repo.read(LOCKFILE) !== undefined ? [{ file: LOCKFILE, key: "lockfile_unreadable" }] : [];
    if (unpinned.length) return info(msg("unpinned", { count: unpinned.length }), [...broken, ...unpinned]);
    if (broken.length) return info(msg("lockfile_unreadable"), broken);
    return unreadResult(repo, locked === undefined ? files : [...files, LOCKFILE]) ?? pass(msg("pinned"));
  },
});
