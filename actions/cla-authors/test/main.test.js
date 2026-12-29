import assert from "node:assert/strict";
import { test } from "node:test";
import { githubClient } from "../src/github.js";
import { check, exceptionsFrom } from "../src/main.js";
import { MARKER } from "../src/message.js";

const ann = { login: "ann", id: 1, type: "User" };
const ben = { login: "ben", id: 2, type: "User" };
const BOT = { login: "github-actions[bot]" };
const COMMENTS = "/repos/o/r/issues/7/comments";

/** Answers like GitHub's REST API and records what was sent. `failures` are statuses to answer first, by path. */
function fakeGithub({ opener = ann, commits, commitCount, comments = [], failures = {} }) {
  const sent = [];
  const waited = [];
  const answers = {
    "/repos/o/r/pulls/7": () => ({ user: opener, commits: commitCount ?? commits.length }),
    "/repos/o/r/pulls/7/commits": (page) => commits.slice((page - 1) * 100, page * 100),
    [COMMENTS]: (page) => comments.slice((page - 1) * 100, page * 100),
    "/repos/nimbus-agent/.github/contents/signatures/v1.json": () => ({
      signedContributors: [{ name: "ann", id: ann.id }],
    }),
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
    check({ github, repo: "o/r", number: 7, signatures: "x", exceptions: new Set(), warn() {} }),
    /not a signatures file/,
  );
});
