import OpenAI from "openai";

export interface SummarizeTodayWorkInput {
  commits: string[];
  prTitles: string[];
  model?: string;
}

export interface SummarizeProjectDayInput {
  todayText: string;
  commits: string[];
  prTitles: string[];
  currentFocus: string;
  milestonesSummary: string;
  model?: string;
}

function getClient(): OpenAI {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY가 설정되지 않았습니다.");
  }
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

function normalizeThreeLines(text: string): string[] {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/^[-*\d.\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, 3);

  while (lines.length < 3) {
    lines.push("오늘 작업 요약 데이터가 충분하지 않습니다.");
  }

  return lines;
}

export async function summarizeTodayWork({
  commits,
  prTitles,
  model = "gpt-4.1-mini"
}: SummarizeTodayWorkInput): Promise<string[]> {
  const client = getClient();

  const commitBullets = commits
    .slice(0, 15)
    .map((message, index) => `${index + 1}. ${message}`)
    .join("\n");
  const prBullets = prTitles
    .slice(0, 15)
    .map((title, index) => `${index + 1}. ${title}`)
    .join("\n");

  const response = await client.responses.create({
    model,
    input: [
      {
        role: "system",
        content:
          "You summarize engineering progress. Return exactly 3 concise Korean lines. No numbering, no markdown, no extra text."
      },
      {
        role: "user",
        content: `커밋 로그:\n${commitBullets || "없음"}\n\n머지된 PR 제목:\n${prBullets || "없음"}\n\n위 입력을 바탕으로 오늘 작업 핵심을 3줄로 요약해줘.`
      }
    ]
  });

  const text = response.output_text?.trim();
  if (!text) {
    throw new Error("OpenAI 응답이 비어 있습니다.");
  }

  return normalizeThreeLines(text);
}

export async function summarizeProjectDay({
  todayText,
  commits,
  prTitles,
  currentFocus,
  milestonesSummary,
  model = "gpt-4.1-mini"
}: SummarizeProjectDayInput): Promise<string[]> {
  const client = getClient();
  const response = await client.responses.create({
    model,
    input: [
      {
        role: "system",
        content:
          "You write daily project briefings. Return exactly 3 concise Korean lines: (1) done, (2) impact/risk, (3) next action. No markdown."
      },
      {
        role: "user",
        content: [
          `Current focus: ${currentFocus || "없음"}`,
          `Milestones: ${milestonesSummary || "없음"}`,
          `Today text:\n${todayText || "없음"}`,
          `Commits: ${(commits || []).slice(0, 12).join(" | ") || "없음"}`,
          `Merged PRs: ${(prTitles || []).slice(0, 12).join(" | ") || "없음"}`,
          "위 근거로 오늘 브리핑 3줄을 작성해줘."
        ].join("\n\n")
      }
    ]
  });

  const text = response.output_text?.trim();
  if (!text) {
    throw new Error("OpenAI 응답이 비어 있습니다.");
  }

  return normalizeThreeLines(text);
}
