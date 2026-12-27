import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../src/probe.sh", import.meta.url)).replaceAll("\\", "/");
const TOKEN = "tok-3f9a-not-a-real-one";
const dirs = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Runs the script with stand-ins for `npx` and `curl` that record how they were called. */
function probe({ tool, token = TOKEN, npxExit = 0, http = "200" }) {
  const dir = mkdtempSync(join(tmpdir(), "probe-token-"));
  dirs.push(dir);
  const at = (name) => join(dir, name).replaceAll("\\", "/");
  const stub = (name, lines) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${lines.join("\n")}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  stub("npx", [
    `printf '%s\\n' "$*" > "${at("npx.args")}"`,
    `printf 'VSCE_PAT=%s\\nOVSX_PAT=%s\\n' "$VSCE_PAT" "$OVSX_PAT" > "${at("npx.env")}"`,
    `echo "the CLI repeats $VSCE_PAT$OVSX_PAT"`,
    `echo "the CLI repeats $VSCE_PAT$OVSX_PAT" >&2`,
    `exit ${npxExit}`,
  ]);
  stub("curl", [`printf '%s\\n' "$*" > "${at("curl.args")}"`, `printf '%s' "${http}"`]);
  writeFileSync(join(dir, "output"), "");

  const run = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      TOOL: tool,
      NAMESPACE: "nimbus-agent",
      PUBLISH_TOKEN: token,
      GITHUB_OUTPUT: at("output"),
      VSCE_PAT: "",
      OVSX_PAT: "",
    },
  });
  const read = (name) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim() : undefined;
  return {
    code: run.status,
    log: `${run.stdout}${run.stderr}`,
    output: read("output"),
    npxArgs: read("npx.args"),
    npxEnv: read("npx.env"),
    curlArgs: read("curl.args"),
  };
}

test("vsce: the token reaches the VS Marketplace CLI, in its variable only", () => {
  const r = probe({ tool: "vsce" });
  assert.equal(r.code, 0);
  assert.equal(r.output, "status=ok");
  assert.match(r.npxArgs, /@vscode\/vsce@\d+\.\d+\.\d+ verify-pat nimbus-agent$/);
  assert.equal(r.npxEnv, `VSCE_PAT=${TOKEN}\nOVSX_PAT=`);
  assert.equal(r.curlArgs, undefined);
});

test("ovsx: the token reaches the Open VSX CLI, in its variable only", () => {
  const r = probe({ tool: "ovsx" });
  assert.equal(r.code, 0);
  assert.equal(r.output, "status=ok");
  assert.match(r.npxArgs, / ovsx@\d+\.\d+\.\d+ verify-pat nimbus-agent$/);
  assert.equal(r.npxEnv, `VSCE_PAT=\nOVSX_PAT=${TOKEN}`);
});

test("any other tool name fails before a vendor is asked", () => {
  for (const tool of ["VSCE", "vscode", "ovsx ", ""]) {
    const r = probe({ tool });
    assert.equal(r.code, 1, tool);
    assert.equal(r.output, "", tool);
    assert.equal(r.npxArgs, undefined, tool);
    assert.equal(r.curlArgs, undefined, tool);
  }
});

test("a missing secret is reported as not configured, and nobody is asked", () => {
  const r = probe({ tool: "vsce", token: "" });
  assert.equal(r.code, 0);
  assert.equal(r.output, "status=not-configured");
  assert.equal(r.npxArgs, undefined);
});

test("a refused token is dead only when the service answers", () => {
  assert.equal(probe({ tool: "vsce", npxExit: 1 }).output, "status=dead");
  assert.match(probe({ tool: "vsce", npxExit: 1 }).curlArgs, /marketplace\.visualstudio\.com/);
  assert.match(probe({ tool: "ovsx", npxExit: 1 }).curlArgs, /open-vsx\.org/);
  for (const http of ["503", "000", ""]) {
    const r = probe({ tool: "ovsx", npxExit: 1, http });
    assert.equal(r.code, 0);
    assert.equal(r.output, "status=indeterminate");
  }
});

test("the token is in no argument and in no log line", () => {
  for (const npxExit of [0, 1]) {
    const r = probe({ tool: "vsce", npxExit });
    assert.ok(!`${r.log}${r.npxArgs}${r.curlArgs}${r.output}`.includes(TOKEN));
  }
});
