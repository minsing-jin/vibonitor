"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import type { ActionItem, Challenge, Manifest } from "@/types/manifest";

interface ProjectWorkstationProps {
  projectId: string;
  initial: {
    manifest: Manifest | null;
    actionItems: ActionItem[];
    challenges: Challenge[];
    progressPercent: number | null;
    nextAction: string;
    momentum7d: number;
    stale: boolean;
  };
}

interface ContextResponse {
  ok: boolean;
  context: {
    manifest: Manifest | null;
    actionItems: ActionItem[];
    challenges: Challenge[];
    progressPercent: number | null;
    nextAction: string;
    momentum7d: number;
    stale: boolean;
  };
  message?: string;
}

export function ProjectWorkstation({ projectId, initial }: ProjectWorkstationProps) {
  const [manifest, setManifest] = useState(initial.manifest);
  const [todos, setTodos] = useState(initial.actionItems);
  const [challenges, setChallenges] = useState(initial.challenges);
  const [todoText, setTodoText] = useState("");
  const [challengeTitle, setChallengeTitle] = useState("");
  const [challengeDesc, setChallengeDesc] = useState("");
  const [briefing, setBriefing] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<string>("");
  const [progressPercent, setProgressPercent] = useState(initial.progressPercent);
  const [nextAction, setNextAction] = useState(initial.nextAction);
  const [momentum7d, setMomentum7d] = useState(initial.momentum7d);
  const [stale, setStale] = useState(initial.stale);

  async function refresh() {
    const res = await fetch(`/api/vibo/project/${projectId}/context`, { cache: "no-store" });
    const data = (await res.json()) as ContextResponse;
    if (!data.ok) return;

    setManifest(data.context.manifest);
    setTodos(data.context.actionItems);
    setChallenges(data.context.challenges);
    setProgressPercent(data.context.progressPercent);
    setNextAction(data.context.nextAction);
    setMomentum7d(data.context.momentum7d);
    setStale(data.context.stale);
  }

  useEffect(() => {
    const timer = setInterval(() => void refresh(), 8000);
    return () => clearInterval(timer);
  }, [projectId]);

  async function runCommand(type: string, payload?: Record<string, unknown>) {
    const res = await fetch("/api/vibo/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, projectId, payload })
    });
    const data = (await res.json()) as { ok: boolean; message: string; patch?: string; mode?: string };
    setFeedback(data.mode === "patch" && data.patch ? `${data.message}\n\n${data.patch}` : data.message);
    if (data.ok) {
      await refresh();
    }
  }

  async function generateBriefing() {
    const res = await fetch("/api/vibo/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId })
    });

    const data = (await res.json()) as { ok: boolean; lines?: string[]; message?: string };
    if (data.ok && data.lines) {
      setBriefing(data.lines);
      setFeedback("브리핑 3줄이 생성되었습니다.");
      return;
    }

    setFeedback(data.message ?? "브리핑 생성 실패");
  }

  const todoDone = useMemo(() => todos.filter((item) => item.done).length, [todos]);
  const openChallenges = useMemo(() => challenges.filter((item) => item.status === "open").length, [challenges]);

  return (
    <section className="space-y-5">
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Workstation Snapshot</CardTitle>
          <Badge className={stale ? "bg-zinc-700 text-zinc-300" : "bg-emerald-500/20 text-emerald-300"}>Momentum7d {momentum7d}</Badge>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between text-xs text-zinc-400">
              <span>Progress</span>
              <span>{progressPercent === null ? "N/A" : `${progressPercent}%`}</span>
            </div>
            <Progress value={progressPercent ?? 0} />
          </div>
          <p className="text-sm text-zinc-300">Next Action: {nextAction}</p>
          <p className="text-xs text-zinc-500">Todo {todoDone}/{todos.length} · Open Challenges {openChallenges}</p>
          {feedback ? <pre className="whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-300">{feedback}</pre> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Today Tasks</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Input value={todoText} onChange={(e) => setTodoText(e.target.value)} placeholder="Add today task" />
            <Button
              onClick={async () => {
                if (!todoText.trim()) return;
                await runCommand("ADD_TODO", { text: todoText });
                setTodoText("");
              }}
            >
              Add
            </Button>
          </div>
          <ul className="space-y-2">
            {todos.map((todo) => (
              <li key={todo.id} className="flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-2">
                <button className={`text-left text-sm ${todo.done ? "line-through text-zinc-500" : "text-zinc-200"}`} onClick={() => void runCommand("TOGGLE_TODO", { id: todo.id })}>{todo.text}</button>
                <Button size="sm" variant="destructive" onClick={() => void runCommand("DELETE_TODO", { id: todo.id })}>rm</Button>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Technical Challenges</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Input value={challengeTitle} onChange={(e) => setChallengeTitle(e.target.value)} placeholder="Challenge title" />
          <Textarea value={challengeDesc} onChange={(e) => setChallengeDesc(e.target.value)} rows={3} placeholder="Description" />
          <Button
            onClick={async () => {
              if (!challengeTitle.trim()) return;
              await runCommand("ADD_CHALLENGE", { title: challengeTitle, description: challengeDesc });
              setChallengeTitle("");
              setChallengeDesc("");
            }}
          >
            Add Challenge
          </Button>

          <ul className="space-y-2">
            {challenges.map((challenge) => (
              <li key={challenge.id} className="rounded-lg border border-zinc-800 p-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-zinc-100">{challenge.title}</p>
                  <Badge className={challenge.status === "resolved" ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-200"}>{challenge.status}</Badge>
                </div>
                <p className="mt-1 text-xs text-zinc-400">{challenge.description || "No description"}</p>
                <Button size="sm" variant="secondary" className="mt-2" onClick={() => void runCommand("TOGGLE_CHALLENGE", { id: challenge.id })}>Toggle</Button>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex items-center justify-between">
          <CardTitle>Daily Briefing (3 lines)</CardTitle>
          <Button size="sm" onClick={() => void generateBriefing()}>Generate summary</Button>
        </CardHeader>
        <CardContent>
          <ol className="space-y-2 text-sm text-zinc-300">
            {briefing.length === 0 ? <li className="text-zinc-500">아직 생성된 브리핑이 없습니다.</li> : null}
            {briefing.map((line, idx) => (
              <li key={`${line}-${idx}`} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">{line}</li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {manifest ? (
        <Card>
          <CardHeader><CardTitle>Milestones</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {manifest.milestones.map((ms) => (
              <div key={ms.id} className="flex items-center justify-between rounded-lg border border-zinc-800 px-3 py-2">
                <div>
                  <p className="text-sm text-zinc-100">{ms.title}</p>
                  <p className="text-xs text-zinc-500">{ms.id}</p>
                </div>
                <Button size="sm" variant={ms.status === "done" ? "default" : "secondary"} onClick={() => void runCommand("TOGGLE_MILESTONE", { id: ms.id })}>{ms.status}</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
