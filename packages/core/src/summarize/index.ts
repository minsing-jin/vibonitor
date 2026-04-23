/**
 * Summarization helpers.
 *
 * Previously invoked OpenAI `gpt-4.1-mini` via the `openai` SDK, and
 * then the in-app Claude lock at `lib/agent-model.ts`. The runtime
 * binding lives in `apps/web/lib/agent/*` (a re-export of the root
 * lock module) so tying this package to it would pull Next.js into
 * `@vibonitor/core`. Instead, callers now pass a `runner` function
 * that routes through whichever backend they own.
 *
 * Semantics:
 *   - `summarizeTodayWork` / `summarizeProjectDay` keep their public
 *     input shape (callers can still forward `commits` / `prTitles`
 *     / etc.).
 *   - When `runner` is undefined the helpers honour the legacy
 *     `VIBO_WRITE_ENABLED` env gate and return a deterministic
 *     dry-run payload — same behaviour as before.
 *   - When `runner` is provided the returned text is normalized into
 *     exactly three lines.
 *
 * Runtime-agnostic: this module is safe to import from Node, the
 * browser, and Electron. It does NOT import Anthropic SDK or any
 * root-level lock module.
 */

export interface SummarizeRunnerInput {
  system: string;
  prompt: string;
  callSite: string;
  maxOutputTokens?: number;
}

export type SummarizeRunner = (
  input: SummarizeRunnerInput
) => Promise<string>;

export interface SummarizeTodayWorkInput {
  commits: string[];
  prTitles: string[];
  runner?: SummarizeRunner;
  /** Kept for back-compat; unused — the agent model is locked. */
  model?: string;
}

export interface SummarizeProjectDayInput {
  todayText: string;
  commits: string[];
  prTitles: string[];
  currentFocus: string;
  milestonesSummary: string;
  runner?: SummarizeRunner;
  /** Kept for back-compat; unused — the agent model is locked. */
  model?: string;
}

const LINE_COUNT = 3;

function writeEnabled(): boolean {
  return (
    typeof process !== "undefined" &&
    process.env?.VIBO_WRITE_ENABLED === "true"
  );
}

function dryRunLines(): string[] {
  return Array.from({ length: LINE_COUNT }, () => "dry-run: VIBO_WRITE_ENABLED=false");
}

function normalizeThreeLines(text: string): string[] {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/^[-*\d.\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, LINE_COUNT);
  while (lines.length < LINE_COUNT) {
    lines.push("오늘 작업 요약 데이터가 충분하지 않습니다.");
  }
  return lines;
}

async function invokeRunner(
  runner: SummarizeRunner | undefined,
  args: { system: string; prompt: string; callSite: string; maxOutputTokens?: number }
): Promise<string[]> {
  if (!runner || !writeEnabled()) {
    return dryRunLines();
  }
  try {
    const text = await runner({
      system: args.system,
      prompt: args.prompt,
      callSite: args.callSite,
      maxOutputTokens: args.maxOutputTokens ?? 512,
    });
    return normalizeThreeLines(text);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[vibonitor/summarize] runner failed: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return normalizeThreeLines("");
  }
}

export async function summarizeTodayWork({
  commits,
  prTitles,
  runner,
}: SummarizeTodayWorkInput): Promise<string[]> {
  const commitBullets = commits
    .slice(0, 15)
    .map((message, index) => `${index + 1}. ${message}`)
    .join("\n");
  const prBullets = prTitles
    .slice(0, 15)
    .map((title, index) => `${index + 1}. ${title}`)
    .join("\n");

  const prompt = `커밋 로그:\n${commitBullets || "없음"}\n\n머지된 PR 제목:\n${prBullets || "없음"}\n\n위 입력을 바탕으로 오늘 작업 핵심을 3줄로 요약해줘.`;

  return invokeRunner(runner, {
    prompt,
    system:
      "You summarize engineering progress. Return exactly 3 concise Korean lines. No numbering, no markdown, no extra text.",
    callSite: "summarize.today-work",
  });
}

export async function summarizeProjectDay({
  todayText,
  commits,
  prTitles,
  currentFocus,
  milestonesSummary,
  runner,
}: SummarizeProjectDayInput): Promise<string[]> {
  const prompt = [
    `Current focus: ${currentFocus || "없음"}`,
    `Milestones: ${milestonesSummary || "없음"}`,
    `Today text:\n${todayText || "없음"}`,
    `Commits: ${(commits || []).slice(0, 12).join(" | ") || "없음"}`,
    `Merged PRs: ${(prTitles || []).slice(0, 12).join(" | ") || "없음"}`,
    "위 근거로 오늘 브리핑 3줄을 작성해줘.",
  ].join("\n\n");

  return invokeRunner(runner, {
    prompt,
    system:
      "You write daily project briefings. Return exactly 3 concise Korean lines: (1) done, (2) impact/risk, (3) next action. No markdown.",
    callSite: "summarize.project-day",
  });
}
