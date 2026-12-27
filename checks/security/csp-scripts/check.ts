import { defineCheck, msg, pass, skip, startSnapshot, warn } from "../../../src/sdk.ts";

const ANY_HOST = ["*", "https:", "http:", "data:"];

/** The directives of one policy, lower case. A repeated directive is ignored, as in browsers. */
function directives(policy: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const part of policy.toLowerCase().split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !found.has(name)) found.set(name, sources);
  }
  return found;
}

/** What a policy leaves open for scripts; undefined when it does not limit them at all. */
function gaps(policy: string): Set<string> | undefined {
  const d = directives(policy);
  const base = d.get("script-src") ?? d.get("default-src");
  const elements = d.get("script-src-elem") ?? base;
  const attributes = d.get("script-src-attr") ?? base;
  if (!elements) return undefined;
  // A nonce, a hash or 'strict-dynamic' switches 'unsafe-inline' off; 'strict-dynamic' also ignores hosts.
  const inline = (s?: string[]) => !!s?.includes("'unsafe-inline'") && !s.some((x) => /^'(nonce-|sha(256|384|512)-|strict-dynamic')/.test(x));
  const open = new Set<string>();
  if (inline(elements) || inline(attributes)) open.add("inline");
  if (!elements.includes("'strict-dynamic'") && elements.some((s) => ANY_HOST.includes(s))) open.add("any_host");
  return open;
}

export default defineCheck({
  run(ctx) {
    const { headers, meta } = startSnapshot(ctx);
    // Several headers arrive joined by commas, which no policy contains itself.
    const policies = [headers, meta].flatMap((h) => (h["content-security-policy"] ?? "").split(",")).filter((p) => p.trim());
    if (!policies.length) return skip(msg("no_policy"));
    const limiting = policies.map(gaps).filter((g) => g !== undefined);
    if (!limiting.length) return warn(msg("weak"), [{ key: "no_limit" }]);
    // Every policy must allow a script, so only what all of them leave open is open.
    const open = [...limiting[0]].filter((key) => limiting.every((g) => g.has(key)));
    if (open.length) return warn(msg("weak"), open.map((key) => ({ key })));
    return pass(msg("limited"));
  },
});
