import { WORKFLOWS, capped, defineRepoCheck, loadYaml, msg, pass, skip, unreadResult, warn, type Finding } from "../../../src/sdk.ts";

const DATA = loadYaml<{ release_secret_parts: string[]; notify_secret_parts: string[]; all_secrets: string }>("data/workflow-risks.yml");
const parts = (list: string[]) => new RegExp(`(^|_)(${list.join("|")})(_|$)`, "i");
const RELEASE = parts(DATA.release_secret_parts);
const NOTIFY = parts(DATA.notify_secret_parts);
const ALL_SECRETS = new RegExp(DATA.all_secrets, "i");
const SECRET_REF = /\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g;

interface Job { uses?: unknown; secrets?: unknown; environment?: unknown }
interface Workflow { env?: unknown; jobs?: Record<string, Job> }

/** Names of the secrets a value reads, as `secrets.NAME`. */
const secretNames = (value: unknown): string[] =>
  [...new Set([...JSON.stringify(value ?? null).matchAll(SECRET_REF)].map((m) => m[1]))];

export default defineRepoCheck({
  run(repo) {
    const workflows = repo.find(WORKFLOWS);
    if (!workflows.length) return skip(msg("no_workflows"));
    const found: Finding[] = [];

    for (const file of workflows) {
      const lines = (repo.read(file) ?? "").split("\n");
      lines.forEach((l, i) => {
        if (ALL_SECRETS.test(l)) found.push({ file, line: i + 1, key: "all_secrets" });
      });

      const doc = repo.yaml<Workflow>(file);
      const jobsAt = lines.findIndex((l) => /^jobs:/.test(l));
      /** 1-based line of the first `needle` in job `id`, else of the job's key. */
      const lineOf = (id: string, needle: string) => {
        const start = Math.max(lines.findIndex((l, i) => i > jobsAt && new RegExp(`^\\s+["']?${id}["']?:\\s*$`).test(l)), 0);
        const at = lines.findIndex((l, i) => i >= start && l.includes(needle));
        return (at >= 0 ? at : start) + 1;
      };
      const shared = secretNames(doc?.env);

      for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
        if (!job || typeof job !== "object" || job.environment !== undefined) continue;
        // A reusable workflow of the same repository could be changed by whoever pushes; one elsewhere, called at an @ref, widens the circle.
        if (typeof job.uses === "string") {
          if (job.secrets === "inherit" && job.uses.includes("@")) found.push({ file, line: lineOf(id, "inherit"), key: "inherit", params: { workflow: job.uses.split("@")[0] } });
          continue; // such a job cannot name an environment, but may hand on environment secrets by name
        }
        const names = [...new Set([...shared, ...secretNames(job)])].filter((n) => RELEASE.test(n) && !NOTIFY.test(n));
        if (names.length) found.push({ file, line: lineOf(id, `secrets.${names[0]}`), key: "branch_readable", params: { job: id, secrets: names.join(", ") } });
      }
    }

    if (found.length) return warn(msg("exposed", { count: found.length }), capped(found));
    return unreadResult(repo, workflows) ?? pass(msg("none", { count: workflows.length }));
  },
});
