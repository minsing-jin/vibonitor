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
    next: { revalidate: 120 }
  });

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
