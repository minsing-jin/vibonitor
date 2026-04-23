const GITHUB_API_BASE_URL = "https://api.github.com";

export interface RepoSummary {
  id: number;
  name: string;
  fullName: string;
  description: string | null;
  defaultBranch: string;
  stars: number;
  forks: number;
  htmlUrl: string;
  updatedAt: string;
}

export interface RepoStats {
  repo: RepoSummary;
  openIssues: number;
  openPullRequests: number;
}

export interface CommitActivity {
  sha: string;
  message: string;
  authorName: string;
  authorDate: string;
  url: string;
}

export interface PullRequestActivity {
  id: number;
  number: number;
  title: string;
  mergedAt: string;
  authorLogin: string;
  url: string;
}

export interface RecentActivity {
  since: string;
  commits: CommitActivity[];
  mergedPullRequests: PullRequestActivity[];
}

export interface WeeklyActivity {
  since: string;
  until: string;
  commits: CommitActivity[];
  mergedPullRequests: PullRequestActivity[];
  momentumScore: number;
  stale: boolean;
}

export interface RepoFileContent {
  text: string;
  sha: string;
  htmlUrl: string;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly endpoint: string;

  constructor(message: string, status: number, endpoint: string) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

function getGitHubToken(): string {
  const token = process.env.GITHUB_PAT ?? process.env.GITHUB_TOKEN;
  if (!token) {
    throw new GitHubApiError(
      "GitHub PAT가 설정되지 않았습니다. .env.local에 GITHUB_PAT를 추가하세요.",
      401,
      "env"
    );
  }
  return token;
}

async function githubRequest<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const token = getGitHubToken();
  const response = await fetch(`${GITHUB_API_BASE_URL}${endpoint}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init?.headers ?? {})
    },
    // The `next` init option is a Next.js-specific extension that opts
    // the request into its fetch cache. We widen the type locally so
    // this module typechecks under plain DOM fetch typings as well.
    ...({ next: { revalidate: 120 } } as object)
  } as RequestInit);

  if (!response.ok) {
    let details = "";
    try {
      const body = (await response.json()) as { message?: string };
      details = body.message ? ` ${body.message}` : "";
    } catch {
      // ignore parsing failures
    }

    const messageByStatus: Record<number, string> = {
      401: "GitHub 인증에 실패했습니다. PAT 권한을 확인하세요.",
      403: "GitHub API 요청이 거부되었습니다. Rate Limit 또는 권한 문제일 수 있습니다.",
      404: "레포지토리 또는 파일을 찾을 수 없습니다. owner/repo/path를 확인하세요.",
      409: "파일 업데이트 충돌(sha mismatch)입니다. 최신 파일을 다시 읽어오세요."
    };

    throw new GitHubApiError(
      `${messageByStatus[response.status] ?? "GitHub API 호출 실패."}${details}`,
      response.status,
      endpoint
    );
  }

  return (await response.json()) as T;
}

export async function getRepoStats(owner: string, repo: string): Promise<RepoStats> {
  if (!owner || !repo) {
    throw new GitHubApiError("owner와 repo 값이 필요합니다.", 400, "validation");
  }

  interface RepoResponse {
    id: number;
    name: string;
    full_name: string;
    description: string | null;
    default_branch: string;
    stargazers_count: number;
    forks_count: number;
    html_url: string;
    updated_at: string;
  }

  interface SearchCountResponse {
    total_count: number;
  }

  const [repoData, issueData, prData] = await Promise.all([
    githubRequest<RepoResponse>(`/repos/${owner}/${repo}`),
    githubRequest<SearchCountResponse>(
      `/search/issues?q=${encodeURIComponent(`repo:${owner}/${repo} type:issue state:open`)}`
    ),
    githubRequest<SearchCountResponse>(
      `/search/issues?q=${encodeURIComponent(`repo:${owner}/${repo} type:pr state:open`)}`
    )
  ]);

  return {
    repo: {
      id: repoData.id,
      name: repoData.name,
      fullName: repoData.full_name,
      description: repoData.description,
      defaultBranch: repoData.default_branch,
      stars: repoData.stargazers_count,
      forks: repoData.forks_count,
      htmlUrl: repoData.html_url,
      updatedAt: repoData.updated_at
    },
    openIssues: issueData.total_count,
    openPullRequests: prData.total_count
  };
}

export async function getRecentActivity(owner: string, repo: string): Promise<RecentActivity> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const weekly = await getActivitySince(owner, repo, since);
  return {
    since,
    commits: weekly.commits,
    mergedPullRequests: weekly.mergedPullRequests
  };
}

async function getActivitySince(owner: string, repo: string, since: string): Promise<Omit<WeeklyActivity, "until" | "momentumScore" | "stale">> {
  if (!owner || !repo) {
    throw new GitHubApiError("owner와 repo 값이 필요합니다.", 400, "validation");
  }

  interface CommitResponse {
    sha: string;
    html_url: string;
    commit: {
      message: string;
      author: {
        name: string;
        date: string;
      };
    };
  }

  interface PullResponse {
    id: number;
    number: number;
    title: string;
    merged_at: string | null;
    html_url: string;
    user: {
      login: string;
    };
  }

  const [commitData, pullData] = await Promise.all([
    githubRequest<CommitResponse[]>(`/repos/${owner}/${repo}/commits?since=${encodeURIComponent(since)}&per_page=100`),
    githubRequest<PullResponse[]>(`/repos/${owner}/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`)
  ]);

  const commits: CommitActivity[] = commitData.map((commit) => ({
    sha: commit.sha,
    message: commit.commit.message.split("\n")[0],
    authorName: commit.commit.author.name,
    authorDate: commit.commit.author.date,
    url: commit.html_url
  }));

  const sinceTs = new Date(since).getTime();
  const mergedPullRequests: PullRequestActivity[] = pullData
    .filter((pull) => pull.merged_at && new Date(pull.merged_at).getTime() >= sinceTs)
    .map((pull) => ({
      id: pull.id,
      number: pull.number,
      title: pull.title,
      mergedAt: pull.merged_at as string,
      authorLogin: pull.user.login,
      url: pull.html_url
    }));

  return {
    since,
    commits,
    mergedPullRequests
  };
}

export async function getWeeklyActivity(owner: string, repo: string): Promise<WeeklyActivity> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const until = new Date().toISOString();
  const data = await getActivitySince(owner, repo, since);
  const momentumScore = data.commits.length + data.mergedPullRequests.length * 2;

  return {
    ...data,
    until,
    momentumScore,
    stale: momentumScore === 0
  };
}

export async function getRepoFileContent(owner: string, repo: string, path: string): Promise<RepoFileContent> {
  interface ContentResponse {
    content: string;
    sha: string;
    html_url: string;
    encoding: string;
  }

  const res = await githubRequest<ContentResponse>(`/repos/${owner}/${repo}/contents/${path}`);
  if (res.encoding !== "base64") {
    throw new GitHubApiError("지원하지 않는 파일 인코딩입니다.", 422, `/repos/${owner}/${repo}/contents/${path}`);
  }

  const text = Buffer.from(res.content.replace(/\n/g, ""), "base64").toString("utf-8");
  return { text, sha: res.sha, htmlUrl: res.html_url };
}

export async function updateRepoFileContent(params: {
  owner: string;
  repo: string;
  path: string;
  content: string;
  message: string;
  sha?: string;
}): Promise<void> {
  const body: { message: string; content: string; sha?: string } = {
    message: params.message,
    content: Buffer.from(params.content, "utf-8").toString("base64")
  };
  if (params.sha) body.sha = params.sha;

  await githubRequest(`/repos/${params.owner}/${params.repo}/contents/${params.path}`, {
    method: "PUT",
    body: JSON.stringify(body)
  });
}

export interface GithubIssueDetail {
  number: number;
  nodeId: string;
  title: string;
  body: string;
  state: string;
  htmlUrl: string;
  labels: string[];
  assignees: string[];
  milestone: string | null;
  updatedAt: string;
  etag: string | null;
  lastModified: string | null;
  notModified?: boolean;
}

/**
 * Previously-fetched issue snapshot. Callers pass this via
 * `getIssue({..., previous})` so a 304 response can echo the fields
 * back instead of returning empty strings (which would otherwise cause
 * false conflicts in the sync pipeline — see finding #19/20).
 *
 * The shape is a subset of {@link GithubIssueDetail} so a full fetched
 * issue can be handed in verbatim without massaging.
 */
export interface CachedIssueSnapshot {
  nodeId?: string;
  title?: string;
  body?: string;
  state?: string;
  htmlUrl?: string;
  labels?: string[];
  assignees?: string[];
  milestone?: string | null;
  updatedAt?: string;
}

/**
 * Fetch one GitHub issue, honouring conditional-GET headers when
 * `etag` / `lastModified` are supplied.
 *
 * Behaviour on 304 Not Modified:
 *   - When a `previous` snapshot is supplied, the returned detail
 *     echoes the cached `title`, `body`, `labels`, ... fields so sync
 *     callers can pass the result straight into their diff pipeline
 *     without a second fetch. The discriminator `notModified: true`
 *     remains set so observability / logging can still tell a 304
 *     from a fresh 200 response.
 *   - When `previous` is omitted, the fields stay empty (legacy
 *     behaviour) — but `notModified: true` tells callers to short-
 *     circuit on their own cached copy. That legacy path is retained
 *     so callers that still rely on it do not break during migration.
 */
export async function getIssue(params: {
  owner: string;
  repo: string;
  number: number;
  etag?: string | null;
  lastModified?: string | null;
  previous?: CachedIssueSnapshot;
}): Promise<GithubIssueDetail> {
  const token = getGitHubToken();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (params.etag) headers["If-None-Match"] = params.etag;
  if (params.lastModified) headers["If-Modified-Since"] = params.lastModified;

  const endpoint = `/repos/${params.owner}/${params.repo}/issues/${params.number}`;
  const response = await fetch(`${GITHUB_API_BASE_URL}${endpoint}`, {
    headers,
    // Avoid Next.js fetch caching for live sync polling.
    cache: "no-store",
  });

  if (response.status === 304) {
    const prev = params.previous;
    return {
      number: params.number,
      nodeId: prev?.nodeId ?? "",
      title: prev?.title ?? "",
      body: prev?.body ?? "",
      state: prev?.state ?? "",
      htmlUrl: prev?.htmlUrl ?? "",
      labels: prev?.labels ?? [],
      assignees: prev?.assignees ?? [],
      milestone: prev?.milestone ?? null,
      updatedAt: prev?.updatedAt ?? "",
      etag: params.etag ?? null,
      lastModified: params.lastModified ?? null,
      notModified: true,
    };
  }

  if (!response.ok) {
    let details = "";
    try {
      const body = (await response.json()) as { message?: string };
      details = body.message ? ` ${body.message}` : "";
    } catch {
      // ignore parsing failures
    }
    throw new GitHubApiError(
      `GitHub getIssue failed (${response.status}).${details}`,
      response.status,
      endpoint
    );
  }

  interface IssueResponse {
    number: number;
    node_id: string;
    title: string;
    body: string | null;
    state: string;
    html_url: string;
    labels: Array<{ name: string } | string>;
    assignees: Array<{ login: string }>;
    milestone: { title: string } | null;
    updated_at: string;
  }
  const data = (await response.json()) as IssueResponse;
  const etag = response.headers.get("etag");
  const lastModified = response.headers.get("last-modified");

  return {
    number: data.number,
    nodeId: data.node_id,
    title: data.title,
    body: data.body ?? "",
    state: data.state,
    htmlUrl: data.html_url,
    labels: (data.labels ?? []).map((l) =>
      typeof l === "string" ? l : l.name
    ),
    assignees: (data.assignees ?? []).map((a) => a.login),
    milestone: data.milestone?.title ?? null,
    updatedAt: data.updated_at,
    etag,
    lastModified,
  };
}

export interface PatchIssueResult {
  number: number;
  nodeId: string;
  htmlUrl: string;
  etag: string | null;
  lastModified: string | null;
}

/**
 * PATCH a GitHub issue's body / title / state / labels / assignees.
 * Returns updated ETag + LastModified so the caller can refresh the
 * sync_state row on success.
 */
export async function patchIssue(params: {
  owner: string;
  repo: string;
  number: number;
  title?: string;
  body?: string;
  state?: "open" | "closed";
  labels?: string[];
  assignees?: string[];
  milestone?: number | null;
}): Promise<PatchIssueResult> {
  const token = getGitHubToken();
  const payload: Record<string, unknown> = {};
  if (params.title !== undefined) payload.title = params.title;
  if (params.body !== undefined) payload.body = params.body;
  if (params.state !== undefined) payload.state = params.state;
  if (params.labels !== undefined) payload.labels = params.labels;
  if (params.assignees !== undefined) payload.assignees = params.assignees;
  if (params.milestone !== undefined) payload.milestone = params.milestone;

  const endpoint = `/repos/${params.owner}/${params.repo}/issues/${params.number}`;
  const response = await fetch(`${GITHUB_API_BASE_URL}${endpoint}`, {
    method: "PATCH",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  if (!response.ok) {
    let details = "";
    try {
      const body = (await response.json()) as { message?: string };
      details = body.message ? ` ${body.message}` : "";
    } catch {
      /* ignore */
    }
    throw new GitHubApiError(
      `GitHub patchIssue failed (${response.status}).${details}`,
      response.status,
      endpoint
    );
  }

  interface IssueResponse {
    number: number;
    node_id: string;
    html_url: string;
  }
  const data = (await response.json()) as IssueResponse;
  return {
    number: data.number,
    nodeId: data.node_id,
    htmlUrl: data.html_url,
    etag: response.headers.get("etag"),
    lastModified: response.headers.get("last-modified"),
  };
}

export interface CreateIssueResult {
  number: number;
  nodeId: string;
  htmlUrl: string;
  etag: string | null;
  lastModified: string | null;
}

/**
 * POST a new GitHub issue. Mirrors `patchIssue`'s auth + error shape so
 * callers that already depend on `GitHubApiError` semantics get the
 * same guarantees. Returns the fresh ETag/Last-Modified so callers can
 * seed their sync_state row atomically.
 */
export async function createIssue(params: {
  owner: string;
  repo: string;
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  milestone?: number | null;
}): Promise<CreateIssueResult> {
  const token = getGitHubToken();
  const payload: Record<string, unknown> = { title: params.title };
  if (params.body !== undefined) payload.body = params.body;
  if (params.labels !== undefined) payload.labels = params.labels;
  if (params.assignees !== undefined) payload.assignees = params.assignees;
  if (params.milestone !== undefined) payload.milestone = params.milestone;

  const endpoint = `/repos/${params.owner}/${params.repo}/issues`;
  const response = await fetch(`${GITHUB_API_BASE_URL}${endpoint}`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  if (!response.ok) {
    let details = "";
    try {
      const bodyJson = (await response.json()) as { message?: string };
      details = bodyJson.message ? ` ${bodyJson.message}` : "";
    } catch {
      /* ignore */
    }
    throw new GitHubApiError(
      `GitHub createIssue failed (${response.status}).${details}`,
      response.status,
      endpoint
    );
  }

  interface IssueResponse {
    number: number;
    node_id: string;
    html_url: string;
  }
  const data = (await response.json()) as IssueResponse;
  return {
    number: data.number,
    nodeId: data.node_id,
    htmlUrl: data.html_url,
    etag: response.headers.get("etag"),
    lastModified: response.headers.get("last-modified"),
  };
}

export interface IssueSummary {
  number: number;
  nodeId: string;
  title: string;
  body: string;
  state: string;
  htmlUrl: string;
  labels: string[];
}

/**
 * GET all issues (any state by default) that carry the given label.
 * Paginates through the `Link: <...>; rel="next"` header — GitHub caps
 * page size at 100 so this is a tight loop in practice for the
 * roadmap use case (≤ a dozen issues).
 */
export async function listIssuesByLabel(params: {
  owner: string;
  repo: string;
  label: string;
  state?: "open" | "closed" | "all";
}): Promise<IssueSummary[]> {
  const token = getGitHubToken();
  const state = params.state ?? "all";
  const label = encodeURIComponent(params.label);
  let endpoint: string | null =
    `/repos/${params.owner}/${params.repo}/issues?labels=${label}&state=${state}&per_page=100`;

  const results: IssueSummary[] = [];
  // Hard cap on page count — the roadmap is ~10 entries. If we ever see
  // more than 10 pages for a single label, something is wrong upstream
  // and we should fail loudly rather than silently iterate forever.
  let guard = 10;

  while (endpoint && guard > 0) {
    const response: Response = await fetch(`${GITHUB_API_BASE_URL}${endpoint}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
    });

    if (!response.ok) {
      let details = "";
      try {
        const bodyJson = (await response.json()) as { message?: string };
        details = bodyJson.message ? ` ${bodyJson.message}` : "";
      } catch {
        /* ignore */
      }
      throw new GitHubApiError(
        `GitHub listIssuesByLabel failed (${response.status}).${details}`,
        response.status,
        endpoint
      );
    }

    interface IssueItem {
      number: number;
      node_id: string;
      title: string;
      body: string | null;
      state: string;
      html_url: string;
      labels: Array<{ name: string } | string>;
      pull_request?: unknown;
    }
    const page = (await response.json()) as IssueItem[];
    for (const item of page) {
      // The issues endpoint returns both issues and PRs; drop PRs.
      if (item.pull_request) continue;
      results.push({
        number: item.number,
        nodeId: item.node_id,
        title: item.title,
        body: item.body ?? "",
        state: item.state,
        htmlUrl: item.html_url,
        labels: (item.labels ?? []).map((l) =>
          typeof l === "string" ? l : l.name
        ),
      });
    }

    const linkHeader = response.headers.get("link");
    endpoint = null;
    if (linkHeader) {
      // Link: <https://api.github.com/...>; rel="next", <...>; rel="last"
      const parts = linkHeader.split(",");
      for (const part of parts) {
        const match = part.match(/<([^>]+)>;\s*rel="next"/);
        if (match) {
          try {
            const nextUrl = new URL(match[1]);
            endpoint = `${nextUrl.pathname}${nextUrl.search}`;
          } catch {
            endpoint = null;
          }
          break;
        }
      }
    }
    guard -= 1;
  }

  if (guard === 0 && endpoint) {
    throw new GitHubApiError(
      "GitHub listIssuesByLabel exceeded 10-page safety cap",
      500,
      endpoint ?? "<paginate>"
    );
  }

  return results;
}
