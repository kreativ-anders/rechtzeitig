import { test } from "node:test";
import assert from "node:assert/strict";
import { runCheck } from "../../../test/helpers.ts";

const here = import.meta.dirname;
const sales = true;

test("passes with a linked statement that names the authority", async () => {
  assert.equal((await runCheck(here, "page", { sales })).status, "pass");
});

test("finds the information in the T&Cs", async () => {
  const result = await runCheck(here, "in-terms", { sales });
  assert.equal(result.status, "pass");
  assert.match(result.details.join("\n"), /in the terms: \/agb/);
});

test("warns without a statement, since microenterprises are exempt", async () => {
  assert.equal((await runCheck(here, "none", { sales })).status, "warn");
});

test("warns when the statement names no market surveillance authority", async () => {
  const result = await runCheck(here, "no-authority", { sales });
  assert.equal(result.status, "warn");
  assert.match(result.message, /market surveillance/);
});

test("fails when the linked statement returns 404", async () => {
  const result = await runCheck(here, "broken", { sales });
  assert.equal(result.status, "fail");
  assert.match(result.message, /404/);
});
