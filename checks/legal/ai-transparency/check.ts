import { DECLARING, FIXTURES, capped, declaredDependencies, defineRepoCheck, info, loadYaml, msg, packageMatches, pass, pypiName, skip, unreadResult, type Finding } from "../../../src/sdk.ts";

const SDKS = loadYaml<{ sdks: Record<string, string[]> }>("data/ai-models.yml").sdks;
const isSdk = (ecosystem: string, name: string) => (SDKS[ecosystem] ?? []).some((p) => packageMatches(name, p));
const REQUIREMENTS = /(^|\/)requirements[^/]*\.txt$/;
const DEV_REQUIREMENTS = /(^|\/)requirements[-_.](dev|test|tests|docs|lint|ci)\b[^/]*\.txt$/i;
const REQUIREMENT = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/; // a name at the start of the line; options start with "-"

export default defineRepoCheck({
  run(repo) {
    const manifests = repo.files.filter((f) => !FIXTURES.test(f) && (DECLARING as readonly string[]).includes(f.split("/").pop() ?? ""));
    const requirements = repo.files.filter((f) => !FIXTURES.test(f) && REQUIREMENTS.test(f) && !DEV_REQUIREMENTS.test(f));
    if (!manifests.length && !requirements.length) return skip(msg("no_manifests"));

    const found = new Map<string, Finding>(); // one finding per file and package
    for (const d of manifests.flatMap((m) => declaredDependencies(repo, m))) {
      if (!d.dev && isSdk(d.ecosystem, d.name)) found.set(`${d.manifest}\n${d.name}`, { file: d.manifest, line: d.line, key: "sdk", params: { package: d.name } });
    }
    for (const file of requirements) {
      (repo.read(file) ?? "").split("\n").forEach((l, i) => {
        const name = REQUIREMENT.exec(l)?.[1];
        if (name && isSdk("pypi", pypiName(name))) found.set(`${file}\n${pypiName(name)}`, { file, line: i + 1, key: "sdk", params: { package: pypiName(name) } });
      });
    }
    // Whether people talk to the model or see what it made is for a person to judge: info, never a warning.
    const packages = new Set([...found.values()].map((f) => f.params?.package));
    if (found.size) return info(msg("found", { count: packages.size }), capped([...found.values()]));
    return unreadResult(repo, [...manifests, ...requirements]) ?? pass(msg("none"));
  },
});
