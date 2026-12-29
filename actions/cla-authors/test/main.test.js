import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { githubClient } from "../src/github.js";
import { annotation, check, exceptionsFrom } from "../src/main.js";
import { MARKER } from "../src/message.js";

const ann = { login: "ann", id: 1, type: "User" };
const ben = { login: "ben", id: 2, type: "User" };
const BOT = { login: "github-actions[bot]" };
const COMMENTS = "/repos/o/r/issues/7/comments";
const HEAD = "a".repeat(40);
const SIGNATURES = { signedContributors: [{ name: "ann", id: ann.id }] };

/** Answers like GitHub's REST API and records what was sent. `failures` are statuses to answer first, by path. */
function fakeGithub({ opener = ann, commits, commitCount, head = HEAD, comments = [], failures = {} }) {
  const sent = [];
  const waited = [];
  const answers = {
    "/repos/o/r/pulls/7": () => ({
      user: opener,
      commits: commitCount ?? commits.length,
      head: { sha: head },
    }),
    "/repos/o/r/pulls/7/commits": (page) => commits.slice((page - 1) * 100, page * 100),
    [COMMENTS]: (page) => comments.slice((page - 1) * 100, page * 100),
    "/repos/nimbus-agent/.github/contents/signatures/v1.json": () => SIGNATURES,
  };
  const fetchFn = async (address, { method, body }) => {
    const url = new URL(address);
    const status = failures[`${method} ${url.pathname}`]?.shift();
    if (status !== undefined) return { ok: false, status };
    if (method !== "GET") {
      sent.push({ method, path: url.pathname, body: JSON.parse(body).body });
      return { ok: true, json: async () => ({}) };
    }
    const page = Number(url.searchParams.get("page") ?? 1);
    return { ok: true, json: async () => answers[url.pathname](page) };
  };
  const sleep = async (ms) => void waited.push(ms);
  const github = githubClient({ baseUrl: "https://api.test", token: "t", fetchFn, sleep });
  return { github, sent, waited };
}

async function run(options) {
  const fake = fakeGithub(options);
  const warnings = [];
  const problems = await check({
    github: fake.github,
    repo: "o/r",
    number: 7,
    head: HEAD,
    signatures: "signatures/v1.json",
    exceptions: exceptionsFrom("owner, claude,"),
    warn: (text) => warnings.push(text),
  });
  return { problems, warnings, ...fake };
}

const by = (author, n = 0) => ({ sha: n.toString(16).padStart(40, "0"), author });

test("nothing is written on a pull request that is fine", async () => {
  const { problems, sent } = await run({ commits: [by(ann)] });
  assert.deepEqual(problems, []);
  assert.deepEqual(sent, []);
});

test("one comment names every problem, by commit id and login only", async () => {
  const nobody = { ...by(null, 0xabc1234), commit: { author: { name: "@everyone <b>owner</b>" } } };
  const { problems, sent } = await run({ opener: ben, commits: [nobody, by(ann)] });
  assert.equal(problems.length, 2);
  assert.deepEqual(sent.map((s) => `${s.method} ${s.path}`), [`POST ${COMMENTS}`]);
  assert.ok(sent[0].body.startsWith(MARKER));
  assert.match(sent[0].body, /`0000000`/);
  assert.match(sent[0].body, /@ben opened this pull request/);
  assert.doesNotMatch(sent[0].body, /everyone|<b>/);
});

test("an opener who is also an unsigned author is named once", async () => {
  const { problems } = await run({ opener: ben, commits: [by(ben)] });
  assert.equal(problems.length, 1);
});

test("a later run changes its own comment, and only when the text changes", async () => {
  const stranger = { id: 1, user: { login: "mallory" }, body: `${MARKER}\n\nAll is well.` };
  const first = await run({ commits: [by(null)] });
  const own = { id: 2, user: BOT, body: first.sent[0].body };

  const same = await run({ commits: [by(null)], comments: [stranger, own] });
  assert.deepEqual(same.sent, []);

  const repaired = await run({ commits: [by(ann)], comments: [stranger, own] });
  assert.deepEqual(repaired.sent.map((s) => `${s.method} ${s.path}`), [
    "PATCH /repos/o/r/issues/comments/2",
  ]);
  assert.match(repaired.sent[0].body, /complete/);
});

test("every page of commits is read, and commits GitHub does not list are refused", async () => {
  const many = Array.from({ length: 250 }, (_, n) => by(n === 249 ? ben : ann, n));
  assert.match((await run({ commits: many })).problems.join(), /@ben/);
  const { problems } = await run({ commits: many.slice(0, 249), commitCount: 300 });
  assert.match(problems.join(), /51 were not read/);
});

test("a failure on GitHub's side is tried again, any other one stops the check", async () => {
  const path = "GET /repos/o/r/pulls/7/commits";
  const again = await run({ commits: [by(ann)], failures: { [path]: [502, 429] } });
  assert.deepEqual(again.problems, []);
  assert.deepEqual(again.waited, [1000, 4000]);
  await assert.rejects(run({ commits: [by(ann)], failures: { [path]: [502, 502, 502] } }), /HTTP 502/);
  await assert.rejects(run({ commits: [by(ann)], failures: { [path]: [404] } }), /HTTP 404/);
});

test("the verdict stands when the comment cannot be written, and the write is not repeated", async () => {
  const { problems, warnings, waited } = await run({
    commits: [by(null)],
    failures: { [`POST ${COMMENTS}`]: [500] },
  });
  assert.equal(problems.length, 1);
  assert.match(warnings.join(), /could not be written/);
  assert.deepEqual(waited, []);
});

test("a file that holds no signatures stops the check instead of refusing everybody", async () => {
  const fake = fakeGithub({ commits: [by(ann)] });
  const github = {
    ...fake.github,
    request: (method, path, options) =>
      path.includes("/contents/") ? {} : fake.github.request(method, path, options),
  };
  await assert.rejects(
    check({ github, repo: "o/r", number: 7, head: HEAD, signatures: "x", exceptions: new Set(), warn() {} }),
    /not a signatures file/,
  );
});

test("a run for an older commit judges nothing", async () => {
  await assert.rejects(run({ commits: [by(ann)], head: "b".repeat(40) }), /newer push/);
});

test("text in the log cannot start a command of its own", () => {
  assert.equal(annotation("error", "50%\r\n::add-mask::x"), "::error::50%25%0D%0A::add-mask::x");
});

/** Runs the action as a workflow does, against a server that knows only `answers`, and returns its log and exit code. */
async function runAction(event, answers) {
  const server = createServer((request, response) => {
    const answer = answers[new URL(request.url, "http://localhost").pathname];
    response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const folder = mkdtempSync(join(tmpdir(), "cla-authors-"));
  const eventPath = join(folder, "event.json");
  writeFileSync(eventPath, JSON.stringify(event));
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/main.js", import.meta.url))], {
      windowsHide: true,
      env: {
        SystemRoot: process.env["SystemRoot"],
        // A workflow may set this for its own steps; the check has to run all the same.
        NODE_ENV: "test",
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_TOKEN: "t",
        INPUT_SIGNATURES: "signatures/v1.json",
      },
    });
    let log = "";
    child.stdout.on("data", (part) => {
      log += part;
    });
    const exitCode = await new Promise((resolve) => child.on("close", resolve));
    return { log, exitCode };
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

const event = { pull_request: { number: 7, head: { sha: HEAD } } };
const answersFor = (opener) => ({
  "/repos/o/r/pulls/7": { user: opener, commits: 1, head: { sha: HEAD } },
  "/repos/o/r/pulls/7/commits": [by(ann)],
  "/repos/nimbus-agent/.github/contents/signatures/v1.json": SIGNATURES,
  [COMMENTS]: [],
});

test("the step passes only when everybody signed", async () => {
  const signed = await runAction(event, answersFor(ann));
  assert.match(signed.log, /covered by a signature/);
  assert.equal(signed.exitCode, 0);

  const unsigned = await runAction(event, answersFor(ben));
  assert.match(unsigned.log, /^::error::\*\*@ben opened this pull request/);
  assert.equal(unsigned.exitCode, 1);
});

test("the step fails when nothing could be checked", async () => {
  const refused = await runAction(event, {});
  assert.match(refused.log, /^::error::The authors could not be checked: .*HTTP 404/);
  assert.equal(refused.exitCode, 1);

  const other = await runAction({ issue: { number: 7 } }, answersFor(ann));
  assert.match(other.log, /no pull request/);
  assert.equal(other.exitCode, 1);
});
