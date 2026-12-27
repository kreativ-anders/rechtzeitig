import { test } from "node:test";
import assert from "node:assert/strict";
import { rendered, runFake, siteFromFiles } from "../../../test/helpers.ts";
import check from "./check.ts";

const here = import.meta.dirname;
const csp = (header?: string, meta?: string) => runFake(here, {
  headers: header === undefined ? {} : { "content-security-policy": header },
  meta: meta === undefined ? {} : { "content-security-policy": meta },
});
const keys = async (header?: string, meta?: string) => (await csp(header, meta)).raw.details?.map((d) => d.key) ?? [];

test("skips without a policy: SEC-HDR-001 reports that", async () => {
  assert.equal((await csp()).status, "skip");
});

test("no finding for a policy that only allows chosen scripts", async () => {
  for (const p of ["default-src 'self'", "script-src 'self' https://cdn.example.com; style-src 'unsafe-inline'", "default-src *; script-src 'none'", "SCRIPT-SRC 'self'"]) {
    assert.equal((await csp(p)).status, "pass", p);
  }
});

test("warns for unsafe-inline, also from default-src and in <meta>", async () => {
  assert.equal((await csp("script-src 'self' 'unsafe-inline'")).status, "warn");
  assert.deepEqual(await keys("script-src 'self' 'unsafe-inline'"), ["inline"]);
  assert.deepEqual(await keys("default-src 'self' 'unsafe-inline'"), ["inline"]);
  assert.deepEqual(await keys(undefined, "script-src 'unsafe-inline'"), ["inline"]);
  assert.deepEqual(await keys("script-src 'self'; script-src-attr 'unsafe-inline'"), ["inline"]);
});

test("browsers ignore unsafe-inline next to a nonce, a hash or strict-dynamic, and hosts next to strict-dynamic", async () => {
  for (const p of ["'unsafe-inline' 'nonce-abc'", "'unsafe-inline' 'sha256-abc='", "'strict-dynamic' 'nonce-abc' 'unsafe-inline' https:"]) assert.deepEqual(await keys(`script-src ${p}`), [], p);
});

test("warns for sources that allow any host", async () => {
  for (const s of ["*", "https:", "http:", "https://*", "*:*", "*:443", "https://*:443"]) assert.deepEqual(await keys(`script-src 'self' ${s}`), ["any_host"], s);
});

test("warns for a policy that does not limit scripts at all", async () => {
  assert.deepEqual(await keys("frame-ancestors 'none'; upgrade-insecure-requests"), ["no_limit"]);
});

test("several policies all apply: one strict policy is enough", async () => {
  assert.deepEqual(await keys("script-src 'unsafe-inline', script-src 'self'"), []);
  assert.deepEqual(await keys("frame-ancestors 'none'", "script-src 'self'"), []);
  assert.deepEqual(await keys("frame-ancestors 'none'", "script-src 'unsafe-inline'"), ["inline"]);
});

test("the first directive of a name counts, as in browsers", async () => {
  assert.deepEqual(await keys("script-src 'self'; script-src 'unsafe-inline'"), []);
});

test("an empty or broken nonce or hash does not switch unsafe-inline off", async () => {
  for (const s of ["'nonce-'", "'sha256-'", "'nonce-{{nonce}}'"]) assert.deepEqual(await keys(`script-src 'self' 'unsafe-inline' ${s}`), ["inline"], s);
});

test("script-src-elem alone leaves event handlers open", async () => {
  assert.deepEqual(await keys("script-src-elem 'self'"), ["inline"]);
  assert.deepEqual(await keys("script-src-elem 'self'; script-src-attr 'none'"), []);
});

test("data: lets a script stand in the URL itself, and *.example.com is a chosen host", async () => {
  assert.deepEqual(await keys("script-src 'self' data:"), ["data"]);
  assert.deepEqual(await keys("script-src https://*.example.com"), []);
});

test("every policy in the head counts, one in the body does not", async () => {
  const meta = (p: string) => `<meta http-equiv="Content-Security-Policy" content="${p}">`;
  const page = async (head: string, body = "") => rendered(here, await check.run(await siteFromFiles({ "index.html": `<!doctype html><html lang="de"><head><title>T</title>${head}</head><body><p>x</p>${body}</body></html>` })));
  assert.equal((await page(meta("script-src 'unsafe-inline'") + meta("script-src 'self'"))).status, "pass");
  assert.equal((await page("", meta("script-src 'self'"))).status, "skip");
});
