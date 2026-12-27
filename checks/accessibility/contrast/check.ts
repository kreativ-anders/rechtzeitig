import { axeResult, capped, defineCheck, loadYaml, msg, warn, type Finding } from "../../../src/sdk.ts";

const RULES = loadYaml<{ rules: Record<string, string[]> }>("data/accessibility.yml").rules["accessibility/contrast"];

export default defineCheck({
  run(ctx) {
    const result = axeResult(ctx, RULES);
    const untested = ctx.sitePages.filter((p) => p.js.axeDarkError).map((p): Finding => ({ key: "axe_dark_error", params: { page: ctx.short(p.url), error: p.js.axeDarkError! } }));
    if (!untested.length) return result;
    // A page whose dark color scheme could not be tested is no page without a finding.
    if (result.status === "pass") return warn(msg("dark_incomplete", { count: untested.length }), capped(untested));
    return { ...result, details: capped([...(result.details ?? []), ...untested]) };
  },
});
