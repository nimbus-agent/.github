import assert from "node:assert/strict";
import { test } from "node:test";
import { judge } from "../src/judge.js";

const ann = { login: "ann", id: 1, type: "User" };
const ben = { login: "ben", id: 2, type: "User" };
const owner = { login: "owner", id: 3, type: "User" };
const bot = { login: "helper[bot]", id: 4, type: "Bot" };

const commit = (author, sha = "a".repeat(40)) => ({ sha, author });
const verdictOf = (overrides) => {
  const commits = overrides.commits ?? [commit(ann)];
  return judge({
    opener: ann,
    commitCount: commits.length,
    signedIds: new Set([ann.id]),
    exceptions: new Set(["owner"]),
    ...overrides,
    commits,
  });
};
const NOTHING_WRONG = { withoutAccount: [], unsigned: [], unsignedOpener: null, unread: 0 };

test("a person who signed, a bot and an exception need nothing", () => {
  const commits = [commit(ann), commit(bot), commit(owner)];
  assert.deepEqual(verdictOf({ commits }), NOTHING_WRONG);
});

test("a commit without an account is refused, however its free-text author name reads", () => {
  // What GitHub's API answers for an e-mail address that no account has.
  const nobody = { sha: "b".repeat(40), author: null, commit: { author: { name: "owner" } } };
  const empty = { sha: "c".repeat(40), author: {}, commit: { author: { name: "x[bot]" } } };
  const { withoutAccount } = verdictOf({ commits: [commit(ann), nobody, empty] });
  assert.deepEqual(withoutAccount, [nobody.sha, empty.sha]);
});

test("an author who did not sign is named once", () => {
  const { unsigned, unsignedOpener } = verdictOf({ commits: [commit(ben), commit(ann), commit(ben)] });
  assert.deepEqual(unsigned, ["ben"]);
  assert.equal(unsignedOpener, null);
});

test("commits written in the name of somebody who signed do not help an opener who did not", () => {
  for (const commits of [[commit(ann)], [commit(owner)], [commit(bot)]]) {
    assert.equal(verdictOf({ opener: ben, commits }).unsignedOpener, "ben");
  }
});

test("a signature belongs to the account's id, not to its login", () => {
  const renamed = { ...ann, login: "ann-2" };
  assert.deepEqual(verdictOf({ opener: renamed, commits: [commit(renamed)] }), NOTHING_WRONG);
  const successor = { ...ann, id: 99 };
  assert.deepEqual(verdictOf({ commits: [commit(successor)] }).unsigned, ["ann"]);
});

test("commits that GitHub did not list count as unread", () => {
  assert.equal(verdictOf({ commitCount: 251 }).unread, 250);
  assert.equal(verdictOf({ commitCount: 0 }).unread, 0);
});
