/** The GitHub the docs screenshots run against, so a merge has a pull request to show. */

export const GITHUB_TOKEN = "github-docs-token-not-real";
const HEAD = "4f9c2e7a1b8d3f6e0a5c9b2d7e4f1a8c3b6d9e2f";

/** Just enough of GitHub's API for a pull request with green checks. */
export async function fakeGitHub(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input.toString());
  const method = init?.method ?? "GET";
  const p = url.pathname;
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${GITHUB_TOKEN}`) {
    return Response.json({}, { status: 401 });
  }
  if (method === "GET" && /^\/repos\/acme\/web\/pulls\/\d+$/.test(p)) {
    return Response.json({
      number: 42,
      title: "Fix the login redirect loop",
      state: "open",
      merged: false,
      head: { sha: HEAD, ref: "fix-login" },
      base: { ref: "main" },
      user: { login: "sam" },
      labels: [],
    });
  }
  if (method === "GET" && p.endsWith("/pulls")) {
    return Response.json([
      { number: 42, title: "Fix the login redirect loop", state: "open", user: { login: "sam" } },
    ]);
  }
  if (method === "GET" && p.endsWith("/check-runs")) {
    return Response.json({
      total_count: 1,
      check_runs: [{ name: "ci", status: "completed", conclusion: "success" }],
    });
  }
  if (method === "GET" && p.endsWith("/status")) {
    return Response.json({ state: "pending", total_count: 0, statuses: [] });
  }
  if (method === "GET" && p.endsWith("/check-suites")) {
    return Response.json({ total_count: 0, check_suites: [] });
  }
  if (method === "GET" && p.endsWith("/files")) {
    return Response.json(
      url.searchParams.get("page") === "1" ? [{ filename: "src/login.ts" }] : [],
    );
  }
  if (method === "GET" && p.includes("/rules/branches/")) return Response.json([]);
  if (method === "PUT" && p.endsWith("/merge"))
    return Response.json({ merged: true, sha: "d".repeat(40) });
  return Response.json({}, { status: 404 });
}
