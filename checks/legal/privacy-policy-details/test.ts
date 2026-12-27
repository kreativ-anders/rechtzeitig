import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeLink, runCheck, runSite, type FakeOptions } from "../../../test/helpers.ts";

const here = import.meta.dirname;

test("passes when every topic is covered", async () => {
  assert.equal((await runCheck(here, "complete")).status, "pass");
});

test("understands plain English wording", async () => {
  const result = await runCheck(here, "plain-english");
  assert.deepEqual(result.details ?? [], []);
});

test("understands plain German wording", async () => {
  const result = await runCheck(here, "plain-german");
  assert.deepEqual(result.details ?? [], []);
});

test("warns and lists missing topics", async () => {
  const result = await runCheck(here, "incomplete");
  assert.equal(result.status, "warn");
  assert.ok(result.details?.some((d) => d.startsWith("Storage period")));
  assert.ok(result.details?.some((d) => d.includes("supervisory authority")));
});

test("skips when there is no privacy policy", async () => {
  assert.equal((await runCheck(here, "none")).status, "skip");
});

const GERMAN = "Verantwortlich ist Jane Doe. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO. Access-Logs werden nach 7 Tagen gelöscht. Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit, Widerspruch und Beschwerde bei der Aufsichtsbehörde.";
const REVOKE = " Eine Einwilligung können Sie jederzeit widerrufen.";
const policy = (text: string, opts: FakeOptions = {}, banner = false) => runSite(here, {
  "/": { links: [fakeLink("Datenschutz", "https://example.de/datenschutz", "footer"), ...(banner ? [fakeLink("Alle akzeptieren", null, "banner"), fakeLink("Accept all", null, "banner")] : [])] },
  "/datenschutz": { text },
}, {}, opts);

test("a German policy on a site scanned in English is read in German, and the other way round", async () => {
  assert.equal((await policy(GERMAN + REVOKE, { languages: ["en"] })).status, "pass");
  const english = "The controller is Jane Doe. Legal basis is Art. 6(1)(f) GDPR. Data is deleted after 7 days. You have the right of access, rectification, erasure, restriction, portability, to object, to withdraw consent and to complain to a supervisory authority.";
  assert.equal((await policy(english, { languages: ["de"] })).status, "pass");
});

test("a word of the other language does not cover a topic: Access-Logs is no right of access", async () => {
  const result = await policy(GERMAN.replace("Auskunft, ", ""), { languages: ["en"] });
  assert.deepEqual(result.raw.details?.map((d) => d.key), ["topic_right_access"]);
});

test("withdrawing consent is a topic only when the site asks for consent or the policy rests on it", async () => {
  const without = await policy(GERMAN);
  assert.equal(without.status, "pass");
  assert.equal(without.raw.message.params?.count, 10);
  const banner = await policy(GERMAN, {}, true);
  assert.deepEqual([banner.status, banner.raw.details?.map((d) => d.key), banner.raw.message.params?.count], ["warn", ["topic_withdraw_consent"], 11]);
  for (const basis of ["Art. 6 Abs. 1 lit. a DSGVO", "Art. 6 Abs. 1 S. 1 lit. a DSGVO", "Artikel 6 Absatz 1 Buchstabe a DSGVO", "Art. 6 (1) a DSGVO"]) {
    assert.deepEqual((await policy(GERMAN.replace("Art. 6 Abs. 1 lit. f DSGVO", basis))).raw.details?.map((d) => d.key), ["topic_withdraw_consent"], basis);
  }
});

test("a policy rests on consent however it cites Art. 6(1)(a), also with German abbreviations in English", async () => {
  const has = async (cite: string) => (await policy(GERMAN.replace("Art. 6 Abs. 1 lit. f DSGVO", cite))).raw.details?.some((d) => d.key === "topic_withdraw_consent") ?? false;
  for (const cite of [
    "Art. 6 (1) a GDPR", "Art. 6 para. 1 S. 1 lit. a GDPR", "Art. 6 para. 1 a)", "Article 6(1)(a) GDPR", "Art. 6 (1) sentence 1 a)", "point (a) of Article 6(1) GDPR",
    "Article 6(1), first sentence, point (a)", "Art. 6 Abs. 1 UAbs. 1 lit. a DSGVO", "Art. 6 Abs. 1 lit. b, a DSGVO", "Art. 6 Abs. 1 lit. b und lit. a DSGVO", "Art. 6 I a DSGVO",
    "Art. 6 Abs. (1) lit. a", "Art. 6 Abs. 1 Bst. a", "Art. 6 Abs. 1 lit. „a“", "Art. 6 Abs. 1, S. 1, lit. a",
  ]) assert.equal(await has(cite), true, cite);
  for (const cite of ["Art. 6(1)(f) GDPR and a legitimate interest", "Art. 6 (1) (b) and a contract", "Art. 6 Abs. 1 lit. b, c und f DSGVO"]) assert.equal(await has(cite), false, cite);
});
