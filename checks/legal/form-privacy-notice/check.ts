import { defineCheck, msg, webHost, pass, skip, warn, type Finding } from "../../../src/sdk.ts";

// Login forms reuse data the person gave before; they need no new notice.
const isLogin = (fields: string[]) => fields.length <= 2 && fields.some((f) => f.startsWith("password:"));

export default defineCheck({
  run(ctx) {
    const forms = ctx.sitePages.flatMap((p) =>
      p.js.forms.filter((f) => f.personal && !isLogin(f.fields)).map((f) => ({ ...f, page: ctx.short(p.url) })),
    );
    if (!forms.length) return skip(msg("no_forms"));
    const missing = forms
      .filter((f) => !ctx.links("privacy", f.links).length && !ctx.says("privacy", f.text))
      .map((f): Finding => {
        const host = webHost(f.action);
        const params = { page: f.page, fields: f.fields.join(", ") };
        return host && ctx.isThirdParty(host) ? { key: "form_to", params: { ...params, host } } : { key: "form", params };
      });
    if (missing.length) return warn(msg("missing", { missing: missing.length, count: forms.length }), missing);
    return pass(msg("all", { count: forms.length }));
  },
});
