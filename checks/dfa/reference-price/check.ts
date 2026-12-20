import { capped, defineCheck, info, isShopPage, jsIncomplete, msg, pass, skip, struckPrices, warn, type Finding } from "../../../src/sdk.ts";

export default defineCheck({
  run(ctx) {
    // Shop pages as legal/price-details finds them: a price with cents and a cart, checkout or buy link.
    const shopPages = ctx.sitePages.filter((p) => isShopPage(ctx, p));
    if (!shopPages.length) return skip(msg("none", { count: ctx.sitePages.length }));
    const found: Finding[] = shopPages.flatMap((page) => {
      const struck = struckPrices(page);
      return struck.length && ctx.says("rrp", page.js.text) ? [{ key: "rrp", params: { where: ctx.short(page.url), price: struck[0] } }] : [];
    });
    if (found.length) return warn(msg("found", { count: found.length }), capped(found));
    // Struck-through prices are read from the rendered page: a page without its load with JavaScript was not seen.
    return jsIncomplete(ctx, info) ?? pass(msg("no_rrp", { count: shopPages.length }));
  },
});
