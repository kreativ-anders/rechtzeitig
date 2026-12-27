import { test } from "node:test";
import assert from "node:assert/strict";
import { rendered, runFake, siteFromFiles } from "../../../test/helpers.ts";
import check from "./check.ts";

const here = import.meta.dirname;
const run = async (body: string, css = "") => rendered(here, await check.run(await siteFromFiles({
  "index.html": `<!doctype html><html lang="de"><head><title>T</title><meta name="viewport" content="width=device-width"><style>${css}</style></head><body><main>${body}</main></body></html>`,
})));

test("no finding when the text fits a narrow window", async () => {
  assert.equal((await run("<p>Text that wraps as it should, however narrow the window gets, down to the last word.</p>")).status, "pass");
});

test("warns with page, width and the element that is too wide", async () => {
  const result = await run('<div class="outer"><div id="box">Text</div></div>', "#box{width:600px}");
  assert.equal(result.status, "warn");
  assert.equal(result.raw.details?.length, 1);
  assert.match(result.details[0], /^\/: .*#box/);
});

test("warns for a long word that does not break", async () => {
  const result = await run(`<p id="word">${"Donaudampfschifffahrt".repeat(5)}</p>`);
  assert.equal(result.status, "warn");
  assert.match(result.details[0], /#word/);
});

test("tables, images and media may be wide: they need two dimensions (WCAG 1.4.10)", async () => {
  const cells = "<td>Spaltenname</td>".repeat(12);
  assert.equal((await run(`<table><tr>${cells}</tr></table>`)).status, "pass");
  assert.equal((await run('<svg width="900" height="20"></svg>')).status, "pass");
  assert.equal((await run(`<table><tr>${cells}</tr></table><div id="box">x</div>`, "#box{width:600px}")).status, "warn");
});

test("content that scrolls in its own box or lies hidden outside the page is no finding", async () => {
  assert.equal((await run('<div style="overflow-x:auto"><div style="width:900px">x</div></div>')).status, "pass");
  assert.equal((await run('<nav style="position:fixed;left:100%;width:300px">Menu</nav>', "html,body{overflow-x:hidden}")).status, "pass");
});

test("the test at 320 px does not change what other checks see", async () => {
  const ctx = await siteFromFiles({ "index.html": '<!doctype html><html lang="de"><head><title>T</title><style>@media(max-width:500px){.wide{display:none}}</style></head><body><a class="wide" href="/x">Impressum</a></body></html>' });
  assert.equal(ctx.start.js.links[0].hidden, undefined);
});

test("skips without a result, and no pass when one page has none", async () => {
  assert.equal((await runFake(here)).status, "skip");
  const { fakePage } = await import("../../../test/helpers.ts");
  const start = fakePage("https://example.de/", { reflow: { overflow: 0, targets: [] } });
  const result = await runFake(here, start.js, { start, pages: [start, fakePage("https://example.de/b", { reflowError: "timeout" })] });
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => d.key), ["not_tested"]);
});
