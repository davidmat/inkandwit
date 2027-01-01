/** GitHub's API for this repository, with the token of the job that runs. */
export type GitHub = (method: string, path: string, body?: unknown) => Promise<unknown>;

export function githubApi(env = process.env, fetchImpl = fetch): GitHub {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY } = env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY) throw new Error("This runs in GitHub Actions");
  return async (method, path, body) => {
    const answer = await fetchImpl(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status} to ${method} ${path}`);
    return answer.status === 204 ? null : answer.json();
  };
}

/** The label of the one open issue that holds every deploy (decision 1532). */
export const HOLD = "deploys held";
export type Issue = { number: number; html_url: string };

/**
 * The issue that holds the deploys, while one is open. GitHub lists pull requests among the issues,
 * and one with the label holds nothing: its merge would end the hold.
 */
export async function heldBy(github: GitHub): Promise<Issue | null> {
  const open = (await github(
    "GET",
    `/issues?state=open&labels=${encodeURIComponent(HOLD)}&per_page=100`,
  )) as (Issue & { pull_request?: unknown })[];
  return open.find((issue) => !issue.pull_request) ?? null;
}
