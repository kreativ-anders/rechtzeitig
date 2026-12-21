import { defineCheck, msg, pageLinks, pageOrTerms, pass, warn, type Finding } from "../../../src/sdk.ts";

export default defineCheck({
  run(ctx) {
    // Their own page, else the T&Cs when they contain them.
    const found = pageOrTerms(ctx, "withdrawal_info", "withdrawal_instruction");
    if (!found) return warn(msg("no_page"));
    const { page, inTerms } = found;
    const where = ctx.short(page.url);
    const text = page.js.text;
    // The model form may be in the text or behind a link, often a PDF.
    const modelForm = ctx.says("model_form", text) || pageLinks(page).some((l) => ctx.says("model_form", l.label));
    const missing: Finding[] = [];
    if (!modelForm) missing.push({ key: "no_model_form", params: { where } });
    if (!ctx.says("withdraw_function_hint", text)) missing.push({ key: "no_function_hint", params: { where } });
    const notes: Finding[] = inTerms ? [{ key: "in_terms", params: { where } }] : [];
    if (missing.length) return warn(msg("incomplete", { count: missing.length }), [...notes, ...missing]);
    return pass(msg("complete", { where }), notes);
  },
});
