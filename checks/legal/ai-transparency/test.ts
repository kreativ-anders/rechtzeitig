import { test } from "node:test";
import assert from "node:assert/strict";
import { runRepoCheck } from "../../../test/helpers.ts";

const here = import.meta.dirname;
const pkg = (deps: Record<string, string>, field = "dependencies") => JSON.stringify({ name: "app", [field]: deps }, null, 2);

test("skips without a package.json", async () => {
  assert.equal((await runRepoCheck(here, { "README.md": "x" })).status, "skip");
});

test("passes without an AI model SDK", async () => {
  assert.equal((await runRepoCheck(here, { "package.json": pkg({ react: "^19.0.0", openapi: "^1.0.0" }) })).status, "pass");
});

test("gives info with package and line for AI model SDKs", async () => {
  const files = {
    "package.json": pkg({ react: "^19.0.0", openai: "^5.0.0" }),
    "apps/chat/package.json": pkg({ "@ai-sdk/anthropic": "^2.0.0" }),
  };
  const result = await runRepoCheck(here, files);
  assert.equal(result.status, "info");
  assert.deepEqual(result.raw.details?.map((d) => [d.file, d.line, d.params?.vendor]).sort(), [
    ["apps/chat/package.json", 4, "Anthropic"],
    ["package.json", 5, "OpenAI"],
  ]);
});

test("leaves out devDependencies and fixtures", async () => {
  const files = {
    "package.json": JSON.stringify({ dependencies: { react: "^19.0.0" }, devDependencies: { openai: "^5.0.0" } }),
    "test/fixtures/app/package.json": pkg({ openai: "^5.0.0" }),
  };
  assert.equal((await runRepoCheck(here, files)).status, "pass");
});

test("gives info instead of a pass when a package.json could not be read", async () => {
  const result = await runRepoCheck(here, { "package.json": "{ not json" });
  assert.equal(result.status, "info");
  assert.equal(result.raw.details?.[0]?.key, "unread");
});
