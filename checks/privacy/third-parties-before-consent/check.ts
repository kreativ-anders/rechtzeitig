import { defineCheck, EEA, fail, info, jsFailedPages, msg, needLegalPage, pass, thirdPartyServices, warn, type Finding, type Service } from "../../../src/sdk.ts";
import { escapeRegExp } from "../../../src/text.ts";

export default defineCheck({
  run(ctx) {
    const services = [...thirdPartyServices(ctx).values()];
    const policy = needLegalPage(ctx, "privacy");
    const policyText = "status" in policy ? "" : policy.js.text;
    // Analytics without cookies from the EEA, named in the privacy policy: what is left is a legal question, not a defect.
    // The name as written, in capitals: "plausible" is also an ordinary word.
    const isNamedAnalytics = ({ vendor: v }: Service) =>
      v?.consent === "check" && v.purpose === "analytics without cookies" && EEA.has(v.country ?? "") && new RegExp(`\\b${escapeRegExp(v.name)}\\b`).test(policyText);
    const line = (s: Service): Finding => {
      const hosts = [...s.hosts];
      const params = { name: s.name, hosts: hosts.join(", "), pages: [...s.pages].join(", ") };
      return s.vendor?.advice ? { key: "service_advice", params: { ...params, advice: s.vendor.advice }, hosts } : { key: "service", params, hosts };
    };
    const needConsent = services.filter((s) => s.vendor?.consent === "required");
    const named = services.filter(isNamedAnalytics);
    const others = services.filter((s) => s.vendor?.consent !== "required" && !named.includes(s));
    // Without the load with JavaScript, requests made by scripts are unknown: no pass on missing evidence.
    const details = [...[...needConsent, ...others, ...named].map(line), ...jsFailedPages(ctx)];
    const names = (list: Service[]) => list.map((s) => s.name).join(", ");

    if (needConsent.length) return fail(msg("consent_required", { names: names(needConsent) }), details);
    if (others.length) return warn(msg("check_basis", { names: names(others) }), details);
    if (ctx.jsFailed.length) return warn(msg(named.length ? "incomplete_named" : "incomplete", { count: ctx.jsFailed.length, names: names(named) }), details);
    if (named.length) return info(msg("named_analytics", { names: names(named) }), details);
    return pass(msg("none"));
  },
});
