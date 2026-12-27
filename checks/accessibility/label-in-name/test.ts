import { test } from "node:test";
import assert from "node:assert/strict";
import { rendered, runFake, siteFromFiles } from "../../../test/helpers.ts";
import check from "./check.ts";

const here = import.meta.dirname;
const run = async (body: string) => rendered(here, await check.run(await siteFromFiles({
  "index.html": `<!doctype html><html lang="de"><head><title>T</title></head><body><main>${body}</main></body></html>`,
})));

test("warns when the name read aloud lacks the visible text", async () => {
  const result = await run('<button id="b" aria-label="Senden">Jetzt kaufen</button>');
  assert.equal(result.status, "warn");
  assert.match(result.details[0], /#b/);
});

test("no finding when the name contains the visible text, or there is only a symbol", async () => {
  assert.equal((await run('<button aria-label="Jetzt kaufen: Schuhe">Jetzt kaufen</button>')).status, "pass");
  assert.equal((await run('<button aria-label="Schließen">×</button><button aria-label="Menü">☰</button>')).status, "pass");
  assert.equal((await run('<a href="/">Start<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">seite</span></a>')).status, "pass");
});

test("soft hyphens and line breaks between blocks make no difference", async () => {
  assert.equal((await run('<a href="/" aria-label="Datenschutzerklärung">Datenschutz&shy;erklärung</a>')).status, "pass");
  assert.equal((await run('<a href="/" aria-label="Preis 10 Euro"><div>Preis</div><div>10 Euro</div></a>')).status, "pass");
  assert.equal((await run('<a href="/" aria-label="Zum Angebot"><div>Preis</div><div>10 Euro</div></a>')).status, "warn");
});

test("only whole words count: DE is not said in Deutsch", async () => {
  assert.equal((await run('<a href="/" aria-label="Deutsch">DE</a>')).status, "warn");
  assert.equal((await run('<a href="/" aria-label="Schuhe, Preis 10 Euro, in den Shop"><div>Preis</div><div>10&nbsp;Euro</div></a>')).status, "pass");
});

test("skips when axe-core did not run", async () => {
  assert.equal((await runFake(here)).status, "skip");
});
