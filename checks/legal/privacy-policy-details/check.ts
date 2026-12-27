import { consentOnSite, defineCheck, msg, needLegalPage, pass, warn } from "../../../src/sdk.ts";

// Concepts in lang/*.yml `text` for what Art. 13 GDPR asks for; the message `topic_<concept>` names each.
const TOPICS = [
  "controller",
  "legal_basis",
  "storage_period",
  "right_access",
  "right_rectification",
  "right_erasure",
  "right_restriction",
  "right_portability",
  "right_objection",
  "withdraw_consent",
  "right_complaint",
];

export default defineCheck({
  run(ctx) {
    const page = needLegalPage(ctx, "privacy");
    if ("status" in page) return page;
    // Art. 13(2)(c): only where processing is based on consent.
    const { banner, platforms } = consentOnSite(ctx);
    const consent = banner || platforms.length > 0 || ctx.says("consent_basis", page.js.text);
    const topics = TOPICS.filter((concept) => consent || concept !== "withdraw_consent");
    const missing = topics.filter((concept) => !ctx.says(concept, page.js.text)).map((concept) => ({ key: `topic_${concept}` }));
    if (missing.length) return warn(msg("missing", { missing: missing.length, count: topics.length }), missing);
    return pass(msg("complete", { count: topics.length }));
  },
});
