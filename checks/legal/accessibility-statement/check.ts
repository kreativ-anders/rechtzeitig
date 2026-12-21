import { defineCheck, linkedPageResult, msg, pageOrTerms, pass, warn, type Finding } from "../../../src/sdk.ts";

export default defineCheck({
  run(ctx) {
    // A linked statement must open.
    if (ctx.legalPage("accessibility")) {
      const linked = linkedPageResult(ctx, "accessibility");
      if (linked.status !== "pass") return linked;
    }
    // Its own page, else the T&Cs when they contain it (Anlage 3 Nr. 1 BFSG allows both).
    const found = pageOrTerms(ctx, "accessibility", "accessibility_info");
    // Microenterprises are exempt (§ 3 Abs. 3 BFSG), which a scan cannot tell: warn only.
    if (!found) return warn(msg("no_statement"));
    const where = ctx.short(found.page.url);
    const notes: Finding[] = found.inTerms ? [{ key: "in_terms", params: { where } }] : [];
    if (!ctx.says("market_surveillance", found.page.js.text)) return warn(msg("no_authority", { where }), notes);
    return pass(msg("complete", { where }), notes);
  },
});
