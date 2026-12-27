import { test } from "node:test";
import assert from "node:assert/strict";
import { rendered, runCheck, runFake, siteFromFiles, type Rendered } from "../../../test/helpers.ts";
import check from "./check.ts";

const here = import.meta.dirname;

test("passes when axe-core finds nothing", async () => {
  const result = await runCheck(here, "good");
  assert.equal(result.status, "pass", result.details?.join(" | "));
});

test("warns with page, element and axe-core rule", async () => {
  const result = await runCheck(here, "bad");
  assert.equal(result.status, "warn");
  assert.ok(Number(result.raw.message.params?.count) >= 1, result.message);
  assert.ok(result.details?.some((d) => d.includes("(color-contrast)")), result.details?.join(" | "));
});

test("skips when axe-core did not run", async () => {
  assert.equal((await runFake(here)).status, "skip");
});

test("ignores violations of rules that belong to other checks", async () => {
  const axe = [{ rule: "not-this-check", count: 3, targets: ["#x"] }];
  assert.equal((await runFake(here, { axe })).status, "pass");
});

// ---------- Dark color scheme

const site = (css: string, body = '<p class="a">Text one</p>', script = "") => siteFromFiles({
  "index.html": `<!doctype html><html lang="de"><head><title>T</title><meta name="viewport" content="width=device-width"><style>${css}</style></head><body><main>${body}</main>${script}</body></html>`,
});
const run = async (css: string, body?: string, script?: string) => rendered(here, await check.run(await site(css, body, script)));
const keys = (r: Rendered) => r.raw.details?.map((d) => d.key);
const LIGHT = "body{background:#fff;color:#111}";

test("warns for text that is only hard to read in the dark color scheme, and says so", async () => {
  const result = await run(`${LIGHT}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.a{color:#333}}`);
  assert.equal(result.status, "warn");
  assert.deepEqual(keys(result), ["node_dark"]);
  assert.match(result.details[0], /dark/);
});

test("an element that fails in both schemes is listed once", async () => {
  const result = await run(`${LIGHT}.a{color:#ccc}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.a{color:#333}}`);
  assert.deepEqual([keys(result), result.raw.message.params?.count], [["node"], 1]);
});

test("no finding for a readable dark scheme, also while its colors fade in", async () => {
  assert.equal((await run(`${LIGHT}body,.a{transition:all 3s}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}}`)).status, "pass");
});

test("a page that switches its colors by script is tested in dark as well", async () => {
  const script = "<script>const m=matchMedia('(prefers-color-scheme:dark)');m.addEventListener('change',()=>document.body.classList.toggle('dark',m.matches))</script>";
  assert.deepEqual(keys(await run(`${LIGHT}.dark{background:#111;color:#222}`, undefined, script)), ["node_dark"]);
});

test("no pass when the dark scheme could not be tested", async () => {
  const result = await runFake(here, { axe: [], axeDarkError: "timeout" });
  assert.equal(result.status, "warn");
  assert.deepEqual(keys(result), ["axe_dark_error"]);
});

test("the browser's own dark background counts when the page sets none", async () => {
  assert.equal((await run(":root{color-scheme:light dark}@media (prefers-color-scheme:dark){.a{color:#eee}}")).status, "pass");
  assert.deepEqual(keys(await run(":root{color-scheme:light dark}@media (prefers-color-scheme:dark){.a{color:#333}}")), ["node_dark"]);
});

test("more failures than are listed are still counted once", async () => {
  const body = Array.from({ length: 30 }, (_, i) => `<p id="p${i}">Text</p>`).join("");
  const result = await run(`${LIGHT}p{color:#ccc}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}p{color:#333}}`, body);
  assert.equal(result.raw.message.params?.count, 30);
  assert.ok(!keys(result)?.includes("node_dark"));
});

test("a page that changes by itself has no dark color scheme", async () => {
  // Turns the text pale between the two readings, whatever the color scheme.
  const script = "<script>const g=document.getAnimations.bind(document);document.getAnimations=()=>{document.querySelector('.a').style.color='#ccc';return g()}</script>";
  const dark = (keys(await run(LIGHT, undefined, script)) ?? []).filter((k) => k === "node_dark");
  assert.deepEqual(dark, []);
});

test("dark colors inside a web component are tested", async () => {
  const script = "<script>customElements.define('x-a',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<style>p{background:#fff;color:#111}@media (prefers-color-scheme:dark){p{background:#111;color:#333}}</style><p>Text</p>'}})</script>";
  assert.deepEqual(keys(await run(LIGHT, "<x-a></x-a>", script)), ["node_dark"]);
});
