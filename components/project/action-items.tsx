"use client";

import { FormEvent, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface ActionItem {
  id: string;
  text: string;
  done: boolean;
}

interface ActionItemsProps {
  projectOwner: string;
  projectRepo: string;
}

export function ActionItems({ projectOwner, projectRepo }: ActionItemsProps) {
  const [items, setItems] = useState<ActionItem[]>([]);
  const [value, setValue] = useState("");

  const completedCount = useMemo(() => items.filter((item) => item.done).length, [items]);

  const addItem = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = value.trim();
    if (!text) return;

    setItems((prev) => [...prev, { id: crypto.randomUUID(), text, done: false }]);
    setValue("");
  };

  const toggleItem = (id: string) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 p-5">
        <CardTitle>3. 데일리 액션 아이템</CardTitle>
        <p className="text-sm text-zinc-400">
          완료 {completedCount} / {items.length}
        </p>
      </CardHeader>

      <CardContent className="pt-0">
      <form onSubmit={addItem} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="내일 할 일을 입력하세요"
          className="bg-zinc-950"
        />
        <Button type="submit">
          추가
        </Button>
      </form>

      <ul className="mt-4 space-y-2">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm">
            <button
              type="button"
              onClick={() => toggleItem(item.id)}
              className={`text-left ${item.done ? "text-zinc-500 line-through" : "text-zinc-200"}`}
            >
              {item.text}
            </button>
            <button
              type="button"
              onClick={() => removeItem(item.id)}
              className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:border-zinc-500 hover:text-zinc-200"
            >
              삭제
            </button>
          </li>
        ))}
      </ul>

      <p className="mt-4 text-xs text-zinc-500">
        이후 단계: 체크된 항목을 GitHub Issue로 자동 등록하도록 `{projectOwner}/{projectRepo}` 연동 가능합니다.
      </p>
      </CardContent>
    </Card>
  );
}
