import { test } from "node:test";
import assert from "node:assert/strict";
import { failedJsPage, fakeLink, fakePage, runCheck, runFake, runSite } from "../../../test/helpers.ts";
import { emptySnapshot } from "../../../src/capture.ts";
import type { Page, Snapshot } from "../../../src/sdk.ts";

const here = import.meta.dirname;

test("passes when only the own server is used", async () => {
  assert.equal((await runCheck(here, "clean")).status, "pass");
});

test("fails for Google Fonts", async () => {
  const result = await runCheck(here, "google-fonts");
  assert.equal(result.status, "fail");
  assert.match(result.message, /Google Fonts/);
});

test("warns for a public CDN", async () => {
  const result = await runCheck(here, "cdn");
  assert.equal(result.status, "warn");
  assert.match(result.message, /jsDelivr/);
});

test("warns for unknown hosts, grouped by site", async () => {
  const result = await runCheck(here, "unknown");
  assert.equal(result.status, "warn");
  assert.match(result.message, /example-unknown\.com/);
  assert.match(result.details?.[0] ?? "", /^example-unknown\.com \(images\.example-unknown\.com\)/);
});

// Audit 2026-11-10: a failed load with JavaScript must not hide what the load without JavaScript saw.
const failedJs = (url: string, noJs: Partial<Snapshot>): Page => ({ ...fakePage(url, noJs), js: { ...emptySnapshot(url), error: "Timeout" } });

test("a request seen without JavaScript counts when the load with JavaScript failed", async () => {
  const start = failedJs("https://example.de/", { requests: [{ url: "https://www.google-analytics.com/g/collect", host: "www.google-analytics.com", type: "image" }] });
  const result = await runFake(here, start.noJs, { start, pages: [start] });
  assert.equal(result.status, "fail");
});

test("no pass when the load with JavaScript failed", async () => {
  const start = failedJs("https://example.de/", {});
  const result = await runFake(here, start.noJs, { start, pages: [start] });
  assert.equal(result.status, "warn");
});

// #42: tenants of a shared hosting suffix are different sites, not one first party.
test("a request to another tenant of a shared hosting suffix counts as third party", async () => {
  const start = fakePage("https://shop.azurewebsites.net/", { requests: [{ url: "https://tracker.azurewebsites.net/pixel.gif", host: "tracker.azurewebsites.net", type: "image" }] });
  const result = await runFake(here, start.js, { url: start.url, start, pages: [start] });
  assert.equal(result.status, "warn");
  assert.match(result.message, /tracker\.azurewebsites\.net/);
});

test("a request to another registration under co.za counts as third party", async () => {
  const start = fakePage("https://www.shop.co.za/", { requests: [{ url: "https://cdn.tracker.co.za/t.js", host: "cdn.tracker.co.za", type: "script" }] });
  const result = await runFake(here, start.js, { url: start.url, start, pages: [start] });
  assert.equal(result.status, "warn");
  assert.match(result.message, /tracker\.co\.za/);
});

// Start page linking a privacy policy with the given text, loading from the given URLs.
const site = (text: string, ...urls: string[]) => runSite(here, {
  "/": { links: [fakeLink("Datenschutz", "https://example.de/datenschutz", "footer")], requests: urls.map((url) => ({ url, host: new URL(url).hostname, type: "script" })) },
  "/datenschutz": { text },
});
const PIRSCH = "https://api.pirsch.io/pa.js";

test("analytics without cookies from the EEA is a note once the privacy policy names it", async () => {
  const result = await site("Wir nutzen Pirsch Analytics.", PIRSCH);
  assert.equal(result.status, "info");
  assert.match(result.message, /Pirsch/);
  assert.equal(result.details.length, 1);
});

test("it still warns when the policy does not name it, or when there is no policy", async () => {
  assert.equal((await site("Datenschutzerklärung", PIRSCH)).status, "warn");
  const requests = [{ url: PIRSCH, host: "api.pirsch.io", type: "script" }];
  assert.equal((await runFake(here, { requests })).status, "warn");
});

test("other services keep their status next to it, and the message names only them", async () => {
  const cdn = await site("Wir nutzen Pirsch und jsDelivr.", PIRSCH, "https://cdn.jsdelivr.net/npm/x.js");
  assert.equal(cdn.status, "warn");
  assert.match(cdn.message, /jsDelivr/);
  assert.doesNotMatch(cdn.message, /Pirsch/);
  assert.equal(cdn.details.length, 2);
  assert.equal((await site("Wir nutzen Pirsch.", PIRSCH, "https://www.google-analytics.com/g/collect")).status, "fail");
});

test("a page that did not load with JavaScript stays a warning next to a service, and is listed", async () => {
  const start = fakePage("https://example.de/", {
    links: [fakeLink("Datenschutz", "https://example.de/datenschutz")], requests: [{ url: PIRSCH, host: "api.pirsch.io", type: "script" }],
  });
  const policy = fakePage("https://example.de/datenschutz", { text: "Wir nutzen Pirsch." });
  const result = await runFake(here, start.js, { start, pages: [start, policy, failedJsPage("https://example.de/blog")] });
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => d.key), ["service", "js_failed"]);
});

test("each service names its hosts, for suppressions of single hosts", async () => {
  assert.deepEqual((await site("", PIRSCH)).raw.details?.map((d) => d.hosts), [["api.pirsch.io"]]);
});

test("the ordinary word plausible does not name Plausible", async () => {
  const url = "https://plausible.io/js/script.js";
  assert.equal((await site("Wir prüfen, ob die Angaben plausible Werte enthalten.", url)).status, "warn");
  assert.equal((await site("Wir nutzen Plausible Analytics.", url)).status, "info");
});
