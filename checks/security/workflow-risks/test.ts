import { test } from "node:test";
import assert from "node:assert/strict";
import { runRepoCheck } from "../../../test/helpers.ts";

const here = import.meta.dirname;
const wf = (body: string) => ({ ".github/workflows/ci.yml": body });

test("passes for a workflow with read permissions and values passed via env", async () => {
  const body = [
    "on: [push, pull_request]",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  a:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo \"$TITLE\"",
    "        env:",
    "          TITLE: ${{ github.event.pull_request.title }}",
  ].join("\n");
  assert.equal((await runRepoCheck(here, wf(body))).status, "pass");
});

test("skips without workflows", async () => {
  assert.equal((await runRepoCheck(here, { "README.md": "x" })).status, "skip");
});

test("fails on a checkout of the PR head under pull_request_target", async () => {
  const body = [
    "on: pull_request_target",
    "permissions: {}",
    "jobs:",
    "  a:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          ref: ${{ github.event.pull_request.head.sha }}",
  ].join("\n");
  const result = await runRepoCheck(here, wf(body));
  assert.equal(result.status, "fail");
  assert.deepEqual(result.raw.details?.map((d) => [d.key, d.line]), [["checkout_head", 8]]);
});

test("does not flag a PR head checkout under pull_request", async () => {
  const body = "on: pull_request\npermissions: {}\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n";
  assert.equal((await runRepoCheck(here, wf(body))).status, "pass");
});

test("fails on outside-controlled expressions in run and script blocks", async () => {
  const body = [
    "on:",
    "  issues:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  a:",
    "    steps:",
    "      - run: |",
    "          echo hello",
    "          echo \"${{ github.event.issue.title }}\"",
    "      - uses: actions/github-script@v7",
    "        with:",
    "          script: console.log(\"${{ github.event.comment.body }}\")",
    "      - name: ${{ github.event.issue.title }}",
    "        run: echo ${{ github.event.issue.number }}",
  ].join("\n");
  const result = await runRepoCheck(here, wf(body));
  assert.equal(result.status, "fail");
  assert.deepEqual(result.raw.details?.map((d) => [d.key, d.line]), [["injection", 10], ["injection", 13]]);
});

test("warns on curl | sh, write-all and missing permissions", async () => {
  const files = {
    ".github/workflows/a.yml": "on: push\npermissions: write-all\njobs:\n  a:\n    steps:\n      - run: curl -fsSL https://example.com/install.sh | sudo bash\n",
    ".github/workflows/b.yml": "on: push\njobs:\n  a:\n    steps:\n      - run: echo ok\n",
  };
  const result = await runRepoCheck(here, files);
  assert.equal(result.status, "warn");
  assert.deepEqual(result.raw.details?.map((d) => [d.file, d.key, d.line]), [
    [".github/workflows/a.yml", "pipe_to_shell", 6],
    [".github/workflows/a.yml", "write_all", 2],
    [".github/workflows/b.yml", "no_permissions", 2],
  ]);
});

test("accepts permissions on every job instead of the top", async () => {
  const body = "on: push\njobs:\n  a:\n    permissions:\n      contents: read\n    steps:\n      - run: echo ok\n";
  assert.equal((await runRepoCheck(here, wf(body))).status, "pass");
});

const checkoutHead = (on: string, ref = "${{ github.event.pull_request.head.sha }}", uses = "actions/checkout@v4") =>
  wf(`on: ${on}\npermissions: read-all\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${uses}\n        with:\n          ref: ${ref}\n`);

test("reads on: as a string or a list, and workflow_run is privileged too", async () => {
  assert.equal((await runRepoCheck(here, checkoutHead("pull_request_target"))).status, "fail");
  assert.equal((await runRepoCheck(here, checkoutHead("[push, pull_request_target]"))).status, "fail");
  assert.equal((await runRepoCheck(here, checkoutHead("workflow_run", "${{ github.event.workflow_run.head_sha }}"))).status, "fail");
});

test("every PR head reference in data/workflow-risks.yml counts", async () => {
  for (const ref of ["${{ github.event.workflow_run.head_branch }}", "${{ github.head_ref }}", "refs/pull/${{ github.event.number }}/merge"]) {
    assert.equal((await runRepoCheck(here, checkoutHead("pull_request_target", ref))).status, "fail", ref);
  }
});

test("only a checkout of the PR head counts, not another action or a fixed ref", async () => {
  assert.equal((await runRepoCheck(here, checkoutHead("pull_request_target", undefined, "actions/setup-node@v4"))).status, "pass");
  assert.equal((await runRepoCheck(here, checkoutHead("pull_request_target", "main"))).status, "pass");
});

// "No evidence means pass" review: a file the scan could not read may hold what this check looks for.
test("no pass when one of its files could not be read", async () => {
  const { TOO_LARGE } = await import("../../../test/helpers.ts");
  const clean = {".github/workflows/a.yml":"on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n"};
  assert.equal((await runRepoCheck(here, clean)).status, "pass");
  const result = await runRepoCheck(here, { ...clean, ".github/workflows/big.yml": TOO_LARGE });
  assert.equal(result.status, "info");
  assert.deepEqual(result.details, [".github/workflows/big.yml: Not read: too large or only a Git LFS pointer."]);
});

const ACTION = ".github/actions/greet/action.yml";
const composite = (...lines: string[]) => ["name: greet", "inputs:", "  title:", "    required: true", "runs:", "  using: composite", "  steps:", ...lines].join("\n");
const caller = (value: string, input = "title", uses = "./.github/actions/greet") =>
  wf(`on: issues\npermissions: {}\njobs:\n  a:\n    steps:\n      - uses: ${uses}\n        with:\n          ${input}: ${value}\n`);

test("reads scripts of composite actions, also without a workflow", async () => {
  const body = composite("    - run: echo \"${{ github.event.issue.title }}\"", "      shell: bash", "    - run: curl -s https://example.com/i.sh | bash", "      shell: bash");
  const result = await runRepoCheck(here, { "action.yml": body });
  assert.equal(result.status, "fail");
  assert.deepEqual(result.raw.details?.map((d) => [d.file, d.key, d.line]), [["action.yml", "injection", 8], ["action.yml", "pipe_to_shell", 10]]);
});

test("an input in a script fails only when a workflow hands it outside-controlled text", async () => {
  const action = { [ACTION]: composite("    - run: echo \"${{ inputs.title }}\"", "      shell: bash") };
  const bad = await runRepoCheck(here, { ...action, ...caller("${{ github.event.issue.title }}") });
  assert.equal(bad.status, "fail");
  assert.deepEqual(bad.raw.details, [
    { file: ACTION, line: 8, key: "input_injection", params: { expr: "github.event.issue.title", input: "title", workflow: ".github/workflows/ci.yml" } },
  ]);
  assert.equal((await runRepoCheck(here, { ...action, ...caller("${{ github.sha }}") })).status, "pass");
  assert.equal((await runRepoCheck(here, { ...action, ...caller("${{ github.event.issue.title }}", "title-long") })).status, "pass");
  assert.equal((await runRepoCheck(here, { ...action, ...caller("${{ github.event.issue.title }}", "title", "octo/greet@v1") })).status, "pass");
});

test("an input handed to the script via env is fine, other names and index syntax are told apart", async () => {
  const hand = caller("${{ github.event.issue.title }}");
  const status = async (...lines: string[]) => (await runRepoCheck(here, { ...hand, [ACTION]: composite(...lines) })).status;
  assert.equal(await status("    - run: echo \"$TITLE\"", "      shell: bash", "      env:", "        TITLE: ${{ inputs.title }}"), "pass");
  assert.equal(await status("    - run: echo ${{ inputs.title-id }} ${{ github.event.inputs.title }}"), "pass");
  assert.equal(await status("    - run: echo ${{ inputs['title'] }}"), "fail");
});

test("no pass when an action file could not be read", async () => {
  const { TOO_LARGE } = await import("../../../test/helpers.ts");
  assert.equal((await runRepoCheck(here, { ...caller("x"), [ACTION]: TOO_LARGE })).status, "info");
});
