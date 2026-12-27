import { test } from "node:test";
import assert from "node:assert/strict";
import { availableLanguages, LANGUAGES } from "./lang.ts";
import { loadYaml } from "./data.ts";
import { normalize } from "./text.ts";

const keys = (code: string) => {
  const pack = loadYaml<{ links: object; text: object }>(`lang/${code}.yml`);
  return { links: Object.keys(pack.links).sort(), text: Object.keys(pack.text).sort() };
};

test("every language defines the same concepts", () => {
  const [first, ...rest] = availableLanguages();
  for (const code of rest) assert.deepEqual(keys(code), keys(first), `lang/${code}.yml differs from lang/${first}.yml`);
});

test("the scan languages are the files in lang/", () => {
  assert.deepEqual([...LANGUAGES].sort(), availableLanguages());
});

test("normalize folds umlauts, case and spaces", () => {
  assert.equal(normalize("  Verträge   HIER kündigen "), "vertraege hier kuendigen");
  assert.equal(normalize("Datenschutz­erklärung"), "datenschutzerklaerung");
});

test("a bilingual legal page is read in both languages, except the topics of a privacy policy", async () => {
  const { fakeContext } = await import("../test/helpers.ts");
  const ctx = fakeContext({});
  const english = "The controller is responsible for access, to correct or delete data and to object. ";
  assert.ok(ctx.says("contact_form", `${english}Kontaktformular`));
  assert.ok(ctx.says("model_form", `${english}Muster-Widerrufsformular`));
  assert.ok(ctx.says("market_surveillance", `${english}Marktüberwachungsstelle`));
  assert.equal(ctx.says("right_portability", `${english}Datenübertragbarkeit`), false);
});
