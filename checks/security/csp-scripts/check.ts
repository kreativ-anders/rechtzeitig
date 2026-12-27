import { defineCheck, msg, pass, skip, startSnapshot, warn } from "../../../src/sdk.ts";

/** Sources that match every host: "*", "https:", "https://*", "*:443". */
const ANY_HOST = /^((https?:\/\/)?\*(:(\*|\d+))?|https?:)$/;
/** Valid sources that switch 'unsafe-inline' off; browsers ignore an empty or broken nonce or hash. */
const INLINE_OFF = /^'((nonce|sha(256|384|512))-[a-z0-9+/_-]+={0,2}|strict-dynamic)'$/;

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
  const inline = (s?: string[]) => !!s?.includes("'unsafe-inline'") && !s.some((x) => INLINE_OFF.test(x));
  const open = new Set<string>();
  // Without script-src and default-src, script-src-elem alone leaves event handler attributes open.
  if (inline(elements) || !attributes || inline(attributes)) open.add("inline");
  if (!elements.includes("'strict-dynamic'")) {
    if (elements.some((s) => ANY_HOST.test(s))) open.add("any_host");
    if (elements.includes("data:")) open.add("data");
  }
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
