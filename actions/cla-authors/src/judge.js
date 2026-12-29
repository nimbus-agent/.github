/**
 * Who still has to sign. An account is a user object of GitHub's REST API; a commit's `author` is null, or an object
 * without an id, when no GitHub account has the e-mail address of the commit.
 *
 * The opener counts too. GitHub links a commit to an account by its e-mail address and never asks whether the address is
 * the writer's own, so the authors alone would let anybody pass who writes commits in the name of somebody who signed.
 */
export function judge({ opener, commits, commitCount, signedIds, exceptions }) {
  const needsNoSignature = (account) =>
    account.type === "Bot" || exceptions.has(account.login) || signedIds.has(account.id);

  const withoutAccount = [];
  const unsigned = new Map();
  for (const { sha, author } of commits) {
    if (typeof author?.id !== "number") withoutAccount.push(sha);
    else if (!needsNoSignature(author)) unsigned.set(author.id, author.login);
  }
  return {
    withoutAccount,
    unsigned: [...unsigned.values()],
    unsignedOpener: needsNoSignature(opener) ? null : opener.login,
    unread: Math.max(0, commitCount - commits.length),
  };
}
