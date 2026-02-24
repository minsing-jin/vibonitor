"use client";

import { FormEvent, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type ChallengeStatus = "Open" | "Resolved";

interface ChallengeItem {
  id: string;
  title: string;
  description: string;
  attemptLog: string;
  status: ChallengeStatus;
}

interface FormState {
  title: string;
  description: string;
  attemptLog: string;
}

const EMPTY_FORM: FormState = {
  title: "",
  description: "",
  attemptLog: ""
};

export function TechnicalChallengeTracker() {
  const [items, setItems] = useState<ChallengeItem[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);

  const openCount = useMemo(() => items.filter((item) => item.status === "Open").length, [items]);

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form.title.trim()) return;

    if (editingId) {
      setItems((prev) =>
        prev.map((item) =>
          item.id === editingId
            ? {
                ...item,
                title: form.title.trim(),
                description: form.description.trim(),
                attemptLog: form.attemptLog.trim()
              }
            : item
        )
      );
      resetForm();
      return;
    }

    const nextItem: ChallengeItem = {
      id: crypto.randomUUID(),
      title: form.title.trim(),
      description: form.description.trim(),
      attemptLog: form.attemptLog.trim(),
      status: "Open"
    };

    setItems((prev) => [nextItem, ...prev]);
    resetForm();
  };

  const onEdit = (id: string) => {
    const target = items.find((item) => item.id === id);
    if (!target) return;

    setEditingId(id);
    setForm({
      title: target.title,
      description: target.description,
      attemptLog: target.attemptLog
    });
  };

  const onToggleStatus = (id: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, status: item.status === "Open" ? "Resolved" : "Open" }
          : item
      )
    );
  };

  const onDelete = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
    if (editingId === id) resetForm();
  };

  return (
    <Card className="shadow-lg shadow-black/20">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 p-5">
        <CardTitle>2. Technical Challenge Tracker</CardTitle>
        <Badge>
          Open {openCount} / Total {items.length}
        </Badge>
      </CardHeader>

      <CardContent className="pt-0">
      <form onSubmit={onSubmit} className="mt-4 space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-4">
        <Input
          value={form.title}
          onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
          placeholder="문제 제목"
        />

        <Textarea
          value={form.description}
          onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
          placeholder="상세 설명"
          rows={3}
        />

        <Textarea
          value={form.attemptLog}
          onChange={(event) => setForm((prev) => ({ ...prev, attemptLog: event.target.value }))}
          placeholder="해결 시도 방법 (로그)"
          rows={4}
        />

        <div className="flex items-center gap-2">
          <Button type="submit">
            {editingId ? "수정 저장" : "챌린지 추가"}
          </Button>
          {editingId && (
            <Button type="button" variant="secondary" onClick={resetForm}>
              취소
            </Button>
          )}
        </div>
      </form>

      <ul className="mt-4 space-y-3">
        {items.map((item) => (
          <li key={item.id} className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-base font-medium text-zinc-100">{item.title}</h3>
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  item.status === "Resolved"
                    ? "bg-emerald-400/20 text-emerald-300"
                    : "bg-amber-400/20 text-amber-300"
                }`}
              >
                {item.status}
              </span>
            </div>

            <p className="mt-2 text-sm text-zinc-300">{item.description || "상세 설명 없음"}</p>
            <p className="mt-2 whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-sm text-zinc-400">
              {item.attemptLog || "해결 시도 로그 없음"}
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => onToggleStatus(item.id)}>
                상태 토글
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={() => onEdit(item.id)}>
                수정
              </Button>
              <Button type="button" size="sm" variant="destructive" onClick={() => onDelete(item.id)}>
                삭제
              </Button>
            </div>
          </li>
        ))}
      </ul>
      </CardContent>
    </Card>
  );
}
