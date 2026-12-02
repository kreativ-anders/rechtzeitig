import { defineCheck, linkedPageResult, loaded, msg, pass, warn, type Finding, type Page, type ScanContext } from "../../../src/sdk.ts";

/** The accessibility information: its own page, else the T&Cs when they contain it (Anlage 3 Nr. 1 BFSG allows both). */
function statement(ctx: ScanContext): { page: Page; inTerms: boolean } | undefined {
  const own = ctx.legalPage("accessibility")?.page;
  if (own && loaded(own.js)) return { page: own, inTerms: false };
  const terms = ctx.legalPage("terms")?.page;
  if (terms && loaded(terms.js) && ctx.says("accessibility_info", terms.js.text)) return { page: terms, inTerms: true };
  return undefined;
}

export default defineCheck({
  run(ctx) {
    // A linked statement must open.
    if (ctx.legalPage("accessibility")) {
      const linked = linkedPageResult(ctx, "accessibility");
      if (linked.status !== "pass") return linked;
    }
    const found = statement(ctx);
    // Microenterprises are exempt (§ 3 Abs. 3 BFSG), which a scan cannot tell: warn only.
    if (!found) return warn(msg("no_statement"));
    const where = ctx.short(found.page.url);
    const notes: Finding[] = found.inTerms ? [{ key: "in_terms", params: { where } }] : [];
    if (!ctx.says("market_surveillance", found.page.js.text)) return warn(msg("no_authority", { where }), notes);
    return pass(msg("complete", { where }), notes);
  },
});
