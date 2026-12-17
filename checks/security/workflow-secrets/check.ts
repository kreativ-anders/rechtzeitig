import { WORKFLOWS, capped, defineRepoCheck, loadYaml, msg, pass, skip, unreadResult, warn, type Finding } from "../../../src/sdk.ts";

const DATA = loadYaml<{ release_secret_parts: string[]; notify_secret_parts: string[]; all_secrets: string }>("data/workflow-risks.yml");
const parts = (list: string[]) => new RegExp(`(^|_)(${list.join("|")})(_|$)`, "i");
const RELEASE = parts(DATA.release_secret_parts);
const NOTIFY = parts(DATA.notify_secret_parts);
const ALL_SECRETS = new RegExp(DATA.all_secrets, "i");
// secrets.NAME and secrets['NAME']; expression contexts are case-insensitive.
const SECRET_REF = /\bsecrets(?:\.([A-Za-z_]\w*)|\[\s*['"]([A-Za-z_]\w*)['"]\s*\])/gi;
const COMMENT = /^\s*#/;

interface Job { uses?: unknown; secrets?: unknown; environment?: unknown }
interface Workflow { env?: unknown; jobs?: Record<string, Job> }

/** Names of the secrets a value reads, as `secrets.NAME`. */
const secretNames = (value: unknown): string[] =>
  [...new Set([...JSON.stringify(value ?? null).replace(/\\"/g, '"').matchAll(SECRET_REF)].map((m) => m[1] ?? m[2]))];

/** An environment that protects a job: a non-empty name, or an object with one. */
const protectedBy = (env: unknown) =>
  (typeof env === "string" && env.trim() !== "") || (!!env && typeof env === "object" && !!String((env as { name?: unknown }).name ?? "").trim());

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export default defineRepoCheck({
  run(repo) {
    const workflows = repo.find(WORKFLOWS);
    if (!workflows.length) return skip(msg("no_workflows"));
    const found: Finding[] = [];

    for (const file of workflows) {
      const lines = (repo.read(file) ?? "").split("\n");
      lines.forEach((l, i) => {
        if (!COMMENT.test(l) && ALL_SECRETS.test(l)) found.push({ file, line: i + 1, key: "all_secrets" });
      });

      const doc = repo.yaml<Workflow>(file);
      const jobsAt = lines.findIndex((l) => /^jobs:/.test(l));
      /** 1-based line of the first `needle` inside job `id` (a whole word, outside comments), else of the job's key. */
      const lineOf = (id: string, needle: RegExp) => {
        const key = lines.findIndex((l, i) => i > jobsAt && new RegExp(`^(\\s+)["']?${escape(id)}["']?:\\s*(#.*)?$`).test(l));
        if (key < 0) return undefined;
        const indent = lines[key].length - lines[key].trimStart().length;
        for (let i = key + 1; i < lines.length; i++) {
          const l = lines[i];
          if (l.trim() && !COMMENT.test(l) && l.length - l.trimStart().length <= indent) break; // next job or top-level key
          if (!COMMENT.test(l) && needle.test(l)) return i + 1;
        }
        return key + 1;
      };
      const shared = secretNames(doc?.env);

      for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
        if (!job || typeof job !== "object" || protectedBy(job.environment)) continue;
        // A reusable workflow of the same repository could be changed by whoever pushes; one elsewhere, called at an @ref, widens the circle.
        if (typeof job.uses === "string") {
          if (job.secrets === "inherit" && job.uses.includes("@")) found.push({ file, line: lineOf(id, /\binherit\b/), key: "inherit", params: { workflow: job.uses.split("@")[0] } });
          continue; // such a job cannot name an environment, but may hand on environment secrets by name
        }
        const names = [...new Set([...shared, ...secretNames(job)])].filter((n) => RELEASE.test(n) && !NOTIFY.test(n));
        if (names.length) found.push({ file, line: lineOf(id, new RegExp(`\\bsecrets(\\.${names[0]}\\b|\\[\\s*['"]${names[0]}['"])`, "i")), key: "branch_readable", params: { job: id, secrets: names.join(", "), count: names.length } });
      }
    }

    if (found.length) return warn(msg("exposed", { count: found.length }), capped(found));
    return unreadResult(repo, workflows) ?? pass(msg("none", { count: workflows.length }));
  },
});
