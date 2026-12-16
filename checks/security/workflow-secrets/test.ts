import { test } from "node:test";
import assert from "node:assert/strict";
import { runRepoCheck } from "../../../test/helpers.ts";

const here = import.meta.dirname;
const wf = (...lines: string[]) => ({ ".github/workflows/release.yml": lines.join("\n") });
const found = async (files: Record<string, string>) => {
  const result = await runRepoCheck(here, files);
  return { status: result.status, details: result.raw.details?.map((d) => [d.key, d.line, d.params?.secrets ?? ""]) };
};

test("skips without workflows", async () => {
  assert.equal((await runRepoCheck(here, { "README.md": "x" })).status, "skip");
});

test("passes when the release secret sits in a job with an environment", async () => {
  const files = wf(
    "on: push",
    "jobs:",
    "  publish:",
    "    environment: release",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: npm publish",
    "        env:",
    "          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}",
  );
  assert.equal((await runRepoCheck(here, files)).status, "pass");
});

test("passes for secrets whose names mark no signing or publishing credential, or a notification hook", async () => {
  const files = wf(
    "on: push",
    "jobs:",
    "  test:",
    "    steps:",
    "      - run: npm test",
    "        env:",
    "          CODECOV_TOKEN: ${{ secrets.CODECOV_TOKEN }}",
    "          DESIGNER_KEY: ${{ secrets.DESIGNER_KEY }}",
    "          GH: ${{ secrets.GITHUB_TOKEN }}",
  );
  assert.equal((await runRepoCheck(here, files)).status, "pass");
});

test("leaves out a job that calls a reusable workflow and passes a secret by name", async () => {
  const files = wf(
    "on: push",
    "jobs:",
    "  call:",
    "    uses: ./.github/workflows/publish.yml",
    "    secrets:",
    "      SIGNING_KEY: ${{ secrets.SIGNING_KEY }}",
  );
  assert.equal((await runRepoCheck(here, files)).status, "pass");
});

test("warns on a release secret in a job without environment, at the line that reads it", async () => {
  const files = wf(
    "on: push",
    "jobs:",
    "  build:",
    "    steps:",
    "      - run: make",
    "  release:",
    "    steps:",
    "      - run: ./sign.sh",
    "        env:",
    "          KEY: ${{ secrets.HC_RELEASES_KEY_PROD }}",
    "          GPG: ${{ secrets.gpg_private_key }}",
    "          OTHER: ${{ secrets.SLACK_WEBHOOK }}",
  );
  assert.deepEqual(await found(files), {
    status: "warn",
    details: [["branch_readable", 10, "HC_RELEASES_KEY_PROD, gpg_private_key"]],
  });
});

test("counts a release secret in the workflow env for every job without environment", async () => {
  const files = wf(
    "on: push",
    "env:",
    "  PYPI_TOKEN: ${{ secrets.PYPI_TOKEN }}",
    "jobs:",
    "  a:",
    "    steps: [{ run: echo a }]",
    "  b:",
    "    environment: pypi",
    "    steps: [{ run: echo b }]",
  );
  assert.deepEqual(await found(files), { status: "warn", details: [["branch_readable", 5, "PYPI_TOKEN"]] });
});

test("warns on toJSON(secrets) and on secrets: inherit towards another repository only", async () => {
  const files = wf(
    "on: push",
    "jobs:",
    "  dump:",
    "    environment: ci",
    "    steps:",
    "      - run: ./tool",
    "        env:",
    "          ALL: ${{ ToJson( secrets ) }}",
    "  local:",
    "    uses: ./.github/workflows/publish.yml",
    "    secrets: inherit",
    "  remote:",
    "    uses: org/other/.github/workflows/x.yml@0123456789abcdef0123456789abcdef01234567",
    "    secrets: inherit",
  );
  const result = await runRepoCheck(here, files);
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => [d.key, d.line, d.params?.workflow ?? ""]), [
    ["all_secrets", 8, ""],
    ["inherit", 14, "org/other/.github/workflows/x.yml"],
  ]);
});

test("caps a long list of findings", async () => {
  const jobs = Array.from({ length: 30 }, (_, i) => `  j${i}:\n    steps: [{ run: "echo $\{{ secrets.DEPLOY_KEY }}" }]`);
  const result = await runRepoCheck(here, wf("on: push", "jobs:", ...jobs));
  assert.equal(result.status, "warn");
  assert.ok((result.raw.details?.length ?? 0) < 30);
});

test("review: bracket syntax, other case and an empty environment count; a commented toJSON does not", async () => {
  const files = wf(
    "on: push",
    "jobs:",
    "  a:",
    "    environment:",
    "    steps:",
    "      # - run: echo '${{ toJSON(secrets) }}'",
    "      - run: npm publish",
    "        env:",
    "          NODE_AUTH_TOKEN: ${{ secrets['NPM_TOKEN'] }}",
    "  b:",
    "    environment: ''",
    "    steps:",
    "      - run: ./sign ${{ Secrets.SIGNING_KEY }}",
  );
  assert.deepEqual(await found(files), {
    status: "warn",
    details: [["branch_readable", 9, "NPM_TOKEN"], ["branch_readable", 13, "SIGNING_KEY"]],
  });
});

test("review: the line stays inside the job and matches the whole secret name", async () => {
  const files = wf(
    "on: push",
    "env:",
    "  PYPI_TOKEN: ${{ secrets.PYPI_TOKEN }}",
    "jobs:",
    "  a:  # build",
    "    steps:",
    "      - run: echo ${{ secrets.NPM_TOKEN_OLD }}",
    "  c:",
    "    environment: pypi",
    "    steps:",
    "      - run: echo ${{ secrets.PYPI_TOKEN }}",
  );
  assert.deepEqual(await found(files), { status: "warn", details: [["branch_readable", 5, "PYPI_TOKEN, NPM_TOKEN_OLD"]] });
});

test("gives info instead of a pass when a workflow could not be read", async () => {
  const files = { ".github/workflows/ci.yml": "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n" };
  assert.equal((await runRepoCheck(here, files)).status, "info");
});
