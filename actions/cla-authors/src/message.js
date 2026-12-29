/** Marks the one comment this action writes on a pull request, so that it is changed instead of repeated. */
export const MARKER = "<!-- nimbus-cla-authors -->";

const SIGN = "I have read the CLA Document and I hereby sign the CLA";
const HELP =
  "https://docs.github.com/en/pull-requests/committing-changes-to-your-project/troubleshooting-commits/why-are-my-commits-linked-to-the-wrong-user";
const MOST_NAMED = 10;

function list(names) {
  const shown = names.slice(0, MOST_NAMED).join(", ");
  return names.length > MOST_NAMED ? `${shown} and ${names.length - MOST_NAMED} more` : shown;
}

/**
 * What the contributor has to do, one paragraph for each problem. Only commit ids and logins go in: everything else in a
 * commit is text that its writer chose freely.
 */
export function problemsOf(verdict) {
  const problems = [];
  if (verdict.withoutAccount.length > 0) {
    const commits = list(verdict.withoutAccount.map((sha) => `\`${sha.slice(0, 7)}\``));
    problems.push(
      `**These commits do not belong to a GitHub account**, so nobody has signed the agreement for them: ${commits}. If you wrote them, add their e-mail address to your account ([settings](https://github.com/settings/emails), [help](${HELP})) and comment \`recheck\`, or write them again with an address of your account. If somebody else wrote them, that person needs an account and has to sign too.`,
    );
  }
  if (verdict.unsignedOpener !== null) {
    problems.push(
      `**@${verdict.unsignedOpener} opened this pull request and has not signed the agreement.** The bot asks only the authors of commits. Please add one commit written with your own account; it may be empty: \`git commit --allow-empty -m "chore: sign the agreement"\`. The bot then asks you to sign.`,
    );
  }
  const others = verdict.unsigned.filter((login) => login !== verdict.unsignedOpener);
  if (others.length > 0) {
    problems.push(
      `**These authors have not signed the agreement:** ${list(others.map((login) => `@${login}`))}. They sign by commenting exactly: \`${SIGN}\`. The bot reads the first 100 commits, so with more of them please squash first.`,
    );
  }
  if (verdict.unread > 0) {
    problems.push(
      `**This pull request has more commits than can be checked** (${verdict.unread} were not read). Please squash them.`,
    );
  }
  return problems;
}

export function refusal(problems) {
  return [
    MARKER,
    "Thanks for your pull request. Before it can be merged, the [contributor agreement](https://github.com/nimbus-agent/.github/blob/main/CLA/ICLA.md) needs one more step:",
    ...problems,
  ].join("\n\n");
}

export const RESOLVED = `${MARKER}\n\nThe agreement check is complete: every commit belongs to an account that signed. Thank you.`;
