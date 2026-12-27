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

test("the late tests do not change what other checks see", async () => {
  const ctx = await siteFromFiles({
    "index.html": `<!doctype html><html lang="de"><head><title>T</title><style>
      @media(max-width:500px){.wide{display:none} body{background:url(https://narrow.example/a.png)}}
      @media(prefers-color-scheme:dark){body{background:#111 url(https://dark.example/a.png)}}</style></head>
      <body><a class="wide" href="/x">Impressum</a><script>addEventListener("resize",()=>{if(innerWidth<500)location="/m.html"})</script></body></html>`,
    "m.html": "<!doctype html><title>M</title><p>mobile</p>",
  });
  assert.equal(ctx.start.js.links[0].hidden, undefined);
  assert.equal(new URL(ctx.start.js.finalUrl).pathname, "/");
  assert.deepEqual(ctx.start.js.requests.filter((r) => /example/.test(r.host) || r.url.endsWith("m.html")), []);
});

test("a page that adapts a moment after the window changed fits", async () => {
  const script = '<script>const f=()=>{document.getElementById("row").style.width=innerWidth-40+"px"};f();let t;addEventListener("resize",()=>{clearTimeout(t);t=setTimeout(f,250)})</script>';
  assert.equal((await run(`<div id="row">x</div>${script}`)).status, "pass");
});

test("pages written from right to left scroll the other way", async () => {
  const result = await run('<div dir="rtl"><script>document.documentElement.dir="rtl"</script><div id="box">x</div></div>', "#box{width:900px}");
  assert.equal(result.status, "warn");
  assert.match(result.details[0], /#box/);
});

test("web components are read like the rest of the page", async () => {
  const component = (html: string) => `<x-a></x-a><script>customElements.define("x-a",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML=${JSON.stringify(html)}}})</script>`;
  assert.equal((await run(component('<svg width="900" height="20"></svg>'))).status, "pass");
  assert.match((await run(component('<div id="deep" style="width:900px">x</div>'))).details[0], /#deep/);
});

test("preformatted code may be wide: its indentation carries meaning", async () => {
  assert.equal((await run(`<pre><code>${"if value == other: ".repeat(12)}</code></pre>`)).status, "pass");
});

test("skips without a result, and no pass when one page has none", async () => {
  assert.equal((await runFake(here)).status, "skip");
  const { fakePage } = await import("../../../test/helpers.ts");
  const start = fakePage("https://example.de/", { reflow: { overflow: 0, targets: [] } });
  const result = await runFake(here, start.js, { start, pages: [start, fakePage("https://example.de/b", { reflowError: "timeout" })] });
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => d.key), ["not_tested"]);
});
