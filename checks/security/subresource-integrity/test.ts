import { test } from "node:test";
import assert from "node:assert/strict";
import { runCheck, runFake } from "../../../test/helpers.ts";

const here = import.meta.dirname;
const file = (url: string, integrity = false) => ({ url, type: "script" as const, integrity });

test("a tag manager without a hash warns too, with how to fix it", async () => {
  const result = await runCheck(here, "signed");
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => d.key), ["script", "moving"]);
  assert.equal(result.raw.details?.[1].params?.host, "www.googletagmanager.com");
});

test("passes when every file of another site carries a hash", async () => {
  assert.equal((await runFake(here, { subresources: [file("https://cdn.example.com/lib.js", true)] })).status, "pass");
});

test("warns for scripts and stylesheets from other sites without integrity, as written in the HTML", async () => {
  const result = await runCheck(here, "unsigned");
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => `${d.key} ${d.params?.url}`).sort(), [
    "script https://cdn.example.com/lib.js",
    "script https://unpkg.com/some-lib@1.0.0/dist/lib.min.js",
    "stylesheet https://cdn.example.com/lib.css",
  ]);
});

test("passes without files from other sites, and counts subdomains of the site as its own", async () => {
  const subresources = [file("https://example.de/app.js"), file("https://static.example.de/app.js")];
  assert.equal((await runFake(here, { subresources })).status, "pass");
});

test("services whose files change warn, each with how to fix it, also on subdomains", async () => {
  const subresources = [file("https://js.stripe.com/v3/"), file("https://consent.cookiebot.com/uc.js")];
  const result = await runFake(here, { subresources });
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => d.key), ["script", "script", "moving", "moving"]);
});

test("skips when no page of the site loaded", async () => {
  assert.equal((await runFake(here, { status: 0 })).status, "skip");
});

// #87: a page whose load with JavaScript failed still counts with its load without JavaScript.
test("reads the HTML of a page whose JavaScript load failed", async () => {
  const { failedJsPage, fakeContext, fakePage, rendered } = await import("../../../test/helpers.ts");
  const start = fakePage("https://example.de/");
  const blog = failedJsPage("https://example.de/blog", { subresources: [file("https://cdn.example.com/lib.js")] });
  const { default: check } = await import("./check.ts");
  const result = rendered(here, await check.run(fakeContext(start.js, { start, pages: [start, blog] })));
  assert.equal(result.status, "warn");
});

test("each finding names its host, for suppressions of single hosts", async () => {
  const result = await runFake(here, { subresources: [file("https://js.stripe.com/v3/"), file("https://cdn.example.com/lib.js")] });
  assert.deepEqual(result.raw.details?.map((d) => d.hosts), [["js.stripe.com"], ["cdn.example.com"], ["js.stripe.com"]]);
});

test("files left out of the list still name their hosts", async () => {
  const many = Array.from({ length: 60 }, (_, i) => file(`https://cdn.example.com/${i}.js`));
  const result = await runFake(here, { subresources: [...many, file("https://other.example/x.js")] });
  const more = result.raw.details?.find((d) => d.key === "more");
  assert.deepEqual(more?.hosts, ["cdn.example.com", "other.example"]);
});
