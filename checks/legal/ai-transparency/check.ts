import { capped, defineRepoCheck, directPackages, info, loadYaml, msg, packageMatches, pass, skip, type Finding } from "../../../src/sdk.ts";

// Vendors whose SDK calls an AI model (`purpose: AI model`); their npm packages name them in the code.
const MODELS = loadYaml<Array<{ name: string; purpose: string; packages?: string[] }>>("data/third-parties.yml")
  .filter((v) => v.purpose === "AI model");

export default defineRepoCheck({
  run(repo) {
    const { packages, unread } = directPackages(repo);
    if (!packages.length && !unread.length) return skip(msg("no_packages"));
    const found: Finding[] = [];
    for (const pkg of packages) {
      const vendor = MODELS.find((v) => (v.packages ?? []).some((p) => packageMatches(pkg.name, p)));
      if (vendor) found.push({ file: pkg.file, line: pkg.line, key: "sdk", params: { vendor: vendor.name, package: pkg.name } });
    }
    const gap: Finding[] = unread.map((file) => ({ file, key: "unread" }));
    // Whether people talk to the model or see what it made is for a person to judge: info, never a warning.
    if (found.length) return info(msg("found", { count: found.length }), capped([...found, ...gap]));
    if (gap.length) return info(msg("unread_files", { count: gap.length }), gap);
    return pass(msg("none"));
  },
});
