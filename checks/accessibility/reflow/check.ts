import { capped, defineCheck, msg, pass, skip, threshold, warn, type Finding } from "../../../src/sdk.ts";

const { width } = threshold<{ width: number }>("accessibility/reflow");

export default defineCheck({
  run(ctx) {
    const tested = ctx.sitePages.filter((p) => p.js.reflow);
    if (!tested.length) return skip(msg("not_run"));
    const missing = ctx.sitePages.filter((p) => !p.js.reflow).map((p): Finding => ({ key: "not_tested", params: { page: ctx.short(p.url), error: p.js.reflowError ?? "no result" } }));
    const wide = tested.filter((p) => p.js.reflow!.overflow > 0);
    if (!wide.length) return missing.length ? warn(msg("incomplete", { count: missing.length }), capped(missing)) : pass(msg("none", { count: tested.length, width }));
    const details = wide.map((p): Finding => {
      const { overflow, targets } = p.js.reflow!;
      const params = { page: ctx.short(p.url), overflow };
      // The width changes with every text edit, so it does not make a new finding.
      const fingerprint = ctx.short(p.url);
      return targets.length ? { key: "page", params: { ...params, elements: targets.slice(0, 3).join(", ") }, fingerprint } : { key: "page_only", params, fingerprint };
    });
    return warn(msg("found", { count: wide.length, width }), capped([...details, ...missing]));
  },
});
