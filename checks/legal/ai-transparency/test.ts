import { test } from "node:test";
import assert from "node:assert/strict";
import { runRepoCheck } from "../../../test/helpers.ts";

const here = import.meta.dirname;
const pkg = (deps: Record<string, string>, field = "dependencies") => JSON.stringify({ name: "app", [field]: deps }, null, 2);
const details = async (files: Record<string, string>) => {
  const result = await runRepoCheck(here, files);
  return { status: result.status, message: result.message, found: result.raw.details?.map((d) => [d.file, d.line, d.params?.package]) };
};

test("skips without a manifest", async () => {
  assert.equal((await runRepoCheck(here, { "README.md": "x" })).status, "skip");
});

test("passes without an AI model SDK", async () => {
  assert.equal((await runRepoCheck(here, { "package.json": pkg({ react: "^19.0.0", openapi: "^1.0.0" }) })).status, "pass");
});

test("gives info with file and line for npm and Python SDKs", async () => {
  const files = {
    "package.json": pkg({ react: "^19.0.0", "@ai-sdk/groq": "^2.0.0", ai: "^7.0.0", aim: "^1.0.0" }),
    "api/pyproject.toml": '[project]\nname = "api"\ndependencies = [\n  "fastapi>=0.1",\n  "Anthropic>=0.40",\n]\n',
    "worker/requirements.txt": "# models\n--index-url https://pypi.org/simple\nrequests==2.32.0\nlangchain_openai>=0.2  # chat\n",
  };
  const { status, found } = await details(files);
  assert.equal(status, "info");
  assert.deepEqual(found?.sort(), [
    ["api/pyproject.toml", 5, "anthropic"],
    ["package.json", 5, "@ai-sdk/groq"],
    ["package.json", 6, "ai"],
    ["worker/requirements.txt", 4, "langchain-openai"],
  ]);
});

test("counts one SDK used in several workspaces once and lists each file once", async () => {
  const files = {
    "apps/web/package.json": JSON.stringify({ dependencies: { openai: "^5" }, optionalDependencies: { openai: "^5" } }),
    "apps/api/package.json": pkg({ openai: "^5" }),
  };
  const { found, message } = await details(files);
  assert.equal(found?.length, 2);
  assert.match(message, /\b1 AI model SDK\b/);
});

test("leaves out devDependencies, dev requirements and fixtures", async () => {
  const files = {
    "package.json": JSON.stringify({ dependencies: { react: "^19.0.0" }, devDependencies: { openai: "^5.0.0" } }),
    "requirements-dev.txt": "openai==1.0.0\n",
    "test/fixtures/app/package.json": pkg({ openai: "^5.0.0" }),
  };
  assert.equal((await runRepoCheck(here, files)).status, "pass");
});

test("gives info instead of a pass when a manifest is only a Git LFS pointer", async () => {
  const lfs = "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n";
  assert.equal((await runRepoCheck(here, { "package.json": pkg({ react: "^19" }), "requirements.txt": lfs })).status, "info");
});
