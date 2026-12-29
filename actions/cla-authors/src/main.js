import { readFileSync } from "node:fs";
import { githubClient } from "./github.js";
import { judge } from "./judge.js";
import { MARKER, problemsOf, RESOLVED, refusal } from "./message.js";

const SIGNATURES_REPO = "nimbus-agent/.github";
const SIGNATURES_BRANCH = "cla-signatures";

async function signedIds(github, path) {
  const file = await github.request(
    "GET",
    `/repos/${SIGNATURES_REPO}/contents/${path}?ref=${SIGNATURES_BRANCH}`,
    { accept: "application/vnd.github.raw+json" },
  );
  if (!Array.isArray(file?.signedContributors)) throw new Error(`${path} is not a signatures file`);
  return new Set(file.signedContributors.map((person) => person.id));
}

/** Writes the comment, or changes the one from an earlier run. `null`: nothing is wrong, so only an old one changes. */
async function tell(github, pull, problems) {
  const comments = await github.all(`/repos/${pull.repo}/issues/${pull.number}/comments`);
  const earlier = comments.find(
    (c) => c.user?.login === "github-actions[bot]" && c.body?.startsWith(MARKER),
  );
  const body = problems === null ? RESOLVED : refusal(problems);
  if (earlier === undefined) {
    if (problems === null) return;
    await github.request("POST", `/repos/${pull.repo}/issues/${pull.number}/comments`, {
      body: { body },
    });
  } else if (earlier.body !== body) {
    await github.request("PATCH", `/repos/${pull.repo}/issues/comments/${earlier.id}`, {
      body: { body },
    });
  }
}

/** Judges one pull request and tells the contributor. Returns the problems, none when it may be merged. */
export async function check({ github, repo, number, signatures, exceptions, warn }) {
  const pull = await github.request("GET", `/repos/${repo}/pulls/${number}`);
  const verdict = judge({
    opener: pull.user,
    commits: await github.all(`/repos/${repo}/pulls/${number}/commits`),
    commitCount: pull.commits,
    signedIds: await signedIds(github, signatures),
    exceptions,
  });
  const problems = problemsOf(verdict);
  try {
    await tell(github, { repo, number }, problems.length > 0 ? problems : null);
  } catch (error) {
    // The verdict counts, not the comment: the log and the red check carry the same text.
    warn(`the comment could not be written (${error.message})`);
  }
  return problems;
}

export function exceptionsFrom(text) {
  const logins = text.split(",").map((login) => login.trim());
  return new Set(logins.filter((login) => login !== ""));
}

if (process.env["NODE_ENV"] !== "test" && process.argv[1]?.endsWith("main.js")) {
  const event = JSON.parse(readFileSync(process.env["GITHUB_EVENT_PATH"], "utf8"));
  const github = githubClient({
    baseUrl: process.env["GITHUB_API_URL"],
    token: process.env["GITHUB_TOKEN"],
    fetchFn: fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  try {
    if (event.pull_request === undefined) throw new Error("this event has no pull request");
    const problems = await check({
      github,
      repo: process.env["GITHUB_REPOSITORY"],
      number: event.pull_request.number,
      signatures: process.env["INPUT_SIGNATURES"],
      exceptions: exceptionsFrom(process.env["INPUT_EXCEPTIONS"] ?? ""),
      warn: (text) => console.log(`::warning::${text}`),
    });
    for (const problem of problems) console.log(`::error::${problem}`);
    if (problems.length === 0) console.log("Every commit and the opener are covered by a signature.");
    process.exitCode = problems.length === 0 ? 0 : 1;
  } catch (error) {
    // What cannot be checked is not let through.
    console.log(`::error::The authors could not be checked: ${error.message}. Comment recheck to try again.`);
    process.exitCode = 1;
  }
}
