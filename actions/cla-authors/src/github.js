const PAGE = 100;
const WAITS_MS = [1000, 4000];

/** A small client for the REST API: tries again after a failure on GitHub's side, throws on every other one. */
export function githubClient({ baseUrl, token, fetchFn, sleep }) {
  async function once(method, path, { accept, body } = {}) {
    const response = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers: {
        accept: accept ?? "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "nimbus-cla-authors",
        "x-github-api-version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.ok) return { value: await response.json() };
    return { status: response.status };
  }

  async function request(method, path, options) {
    for (let attempt = 0; ; attempt++) {
      const { value, status } = await once(method, path, options).catch(() => ({ status: 0 }));
      if (value !== undefined) return value;
      // A write is sent once: after a lost answer it may have arrived, and a second one would repeat the comment.
      const again = method === "GET" && (status === 0 || status === 429 || status >= 500);
      if (!again || attempt === WAITS_MS.length) {
        const answer = status === 0 ? "no answer" : `HTTP ${status}`;
        throw new Error(`${method} ${path}: ${answer}`);
      }
      await sleep(WAITS_MS[attempt]);
    }
  }

  async function all(path) {
    const entries = [];
    for (let page = 1; ; page++) {
      const part = await request("GET", `${path}?per_page=${PAGE}&page=${page}`);
      entries.push(...part);
      if (part.length < PAGE) return entries;
    }
  }

  return { request, all };
}
