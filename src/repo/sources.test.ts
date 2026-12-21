import { test } from "node:test";
import assert from "node:assert/strict";
import { hostOf, repoOf } from "./sources.ts";

test("repoOf never keeps credentials, also with a raw @ in the password", () => {
  assert.equal(repoOf("git+https://user:p@ss@github.com/org/repo.git#abc"), "github.com/org/repo");
  assert.equal(repoOf("user:secret@host.example:org/repo.git"), "host.example/org/repo");
  assert.equal(repoOf("git@github.com:org/repo.git"), "github.com/org/repo");
  assert.equal(repoOf("ssh://git@github.com/org/repo.git"), "github.com/org/repo");
  assert.equal(repoOf("git+https://github.com/org/repo.git@v1#egg=x"), "github.com/org/repo");
  assert.equal(repoOf("https://codeload.github.com/org/repo/tar.gz/abc"), "github.com/org/repo");
});

test("hostOf drops credentials and a trailing dot", () => {
  assert.equal(hostOf("https://registry.npmjs.org./x"), "registry.npmjs.org");
  assert.equal(hostOf("https://u:p@ss@host.example/x"), "host.example");
  assert.equal(hostOf("git+https://h.example/r"), "h.example");
  assert.equal(hostOf("not a url"), undefined);
});
