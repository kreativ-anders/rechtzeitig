import { consentOnSite, defineCheck, msg, needLegalPage, pass, POLICY_TOPICS, warn } from "../../../src/sdk.ts";

export default defineCheck({
  run(ctx) {
    const page = needLegalPage(ctx, "privacy");
    if ("status" in page) return page;
    // POLICY_TOPICS is what Art. 13 GDPR asks for; the message `topic_<concept>` names each.
    // Art. 13(2)(c): only where processing is based on consent.
    const { banner, platforms } = consentOnSite(ctx);
    const consent = banner || platforms.length > 0 || ctx.says("consent_basis", page.js.text);
    const topics = POLICY_TOPICS.filter((concept) => consent || concept !== "withdraw_consent");
    const missing = topics.filter((concept) => !ctx.says(concept, page.js.text)).map((concept) => ({ key: `topic_${concept}` }));
    if (missing.length) return warn(msg("missing", { missing: missing.length, count: topics.length }), missing);
    return pass(msg("complete", { count: topics.length }));
  },
});
