/**
 * Smoke test for the runtime adapters.
 *
 * Exercises the three layers that land in this sub-AC:
 *   - `createMemoryIpcBus` – register handler, invoke, subscribe, emit.
 *   - `createFsOverIpc`    – proves fs calls lower to the canonical channel names.
 *   - `createTerminalOverIpc` – proves terminal sessions filter data events by id.
 *
 * No network, no filesystem, no electron — the adapters are glued to an
 * in-memory bus so the same code path that runs in production is covered.
 */

import assert from "node:assert/strict";

import {
  FsIpcChannels,
  TerminalIpcChannels,
  createFsOverIpc,
  createMemoryIpcBus,
  createTerminalOverIpc
} from "../index";
import type { TerminalSessionMeta } from "../contracts/terminal";

async function testMemoryBusRoundTrip(): Promise<void> {
  const bus = createMemoryIpcBus();
  bus.handle?.("echo", async (req: { msg: string }) => ({ echoed: req.msg }));
  const res = await bus.invoke<{ msg: string }, { echoed: string }>("echo", {
    msg: "hi"
  });
  assert.deepEqual(res, { echoed: "hi" });

  const events: number[] = [];
  const unsub = bus.subscribe<number>("tick", (n) => events.push(n));
  bus.emit?.("tick", 1);
  bus.emit?.("tick", 2);
  unsub();
  bus.emit?.("tick", 3);
  assert.deepEqual(events, [1, 2]);
  bus.clear();
}

async function testMemoryBusRejectsUnknownChannel(): Promise<void> {
  const bus = createMemoryIpcBus();
  await assert.rejects(
    () => bus.invoke("missing", {}),
    (err) =>
      err instanceof Error &&
      /No handler registered for channel/.test((err as Error).message)
  );
}

async function testFsForwardsToCanonicalChannels(): Promise<void> {
  const bus = createMemoryIpcBus();
  const seen: Array<{ channel: string; payload: unknown }> = [];

  bus.handle?.(FsIpcChannels.workspaceRoot, () => "/workspace");
  bus.handle?.(FsIpcChannels.readFile, (payload: unknown) => {
    seen.push({ channel: FsIpcChannels.readFile, payload });
    return "hello";
  });
  bus.handle?.(FsIpcChannels.writeFile, (payload: unknown) => {
    seen.push({ channel: FsIpcChannels.writeFile, payload });
    return undefined;
  });
  bus.handle?.(FsIpcChannels.exists, () => true);

  const fs = createFsOverIpc(bus);
  assert.equal(await fs.workspaceRoot(), "/workspace");
  assert.equal(await fs.readFile("/a.md"), "hello");
  await fs.writeFile("/a.md", "data", { atomic: true });
  assert.equal(await fs.exists("/a.md"), true);

  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].payload, { path: "/a.md", options: undefined });
  assert.deepEqual(seen[1].payload, {
    path: "/a.md",
    data: "data",
    options: { atomic: true }
  });
}

async function testFsWatchFiltersByWatchId(): Promise<void> {
  const bus = createMemoryIpcBus();
  bus.handle?.(FsIpcChannels.watchStart, () => ({ watchId: "w1" }));
  bus.handle?.(FsIpcChannels.watchStop, () => undefined);
  const fs = createFsOverIpc(bus);

  const received: Array<{ type: string; path: string }> = [];
  const handle = await fs.watch("/workspace", (event) => {
    received.push(event);
  });

  bus.emit?.(FsIpcChannels.watchEvent, {
    watchId: "other",
    type: "change",
    path: "/ignored"
  });
  bus.emit?.(FsIpcChannels.watchEvent, {
    watchId: "w1",
    type: "change",
    path: "/workspace/today.md"
  });
  await handle.close();
  bus.emit?.(FsIpcChannels.watchEvent, {
    watchId: "w1",
    type: "change",
    path: "/workspace/ignored-after-close.md"
  });

  assert.equal(received.length, 1);
  assert.equal(received[0].path, "/workspace/today.md");
}

async function testTerminalAdapterDispatchesPerSession(): Promise<void> {
  const bus = createMemoryIpcBus();
  let spawnCount = 0;
  bus.handle?.(TerminalIpcChannels.spawn, (payload: unknown) => {
    spawnCount += 1;
    const meta: TerminalSessionMeta = {
      id: `t-${spawnCount}`,
      cwd: (payload as { cwd: string }).cwd,
      shell: "/bin/bash",
      cols: 80,
      rows: 24,
      status: "running",
      createdAt: Date.now(),
      lastActivityAt: Date.now()
    };
    return meta;
  });
  bus.handle?.(TerminalIpcChannels.write, () => undefined);
  bus.handle?.(TerminalIpcChannels.detach, () => undefined);

  const terminal = createTerminalOverIpc(bus, { supported: true });
  const a = await terminal.spawn({ cwd: "/project/a" });
  const b = await terminal.spawn({ cwd: "/project/b" });

  const aChunks: string[] = [];
  const bChunks: string[] = [];
  a.onData((event) => aChunks.push(event.chunk));
  b.onData((event) => bChunks.push(event.chunk));

  bus.emit?.(TerminalIpcChannels.dataEvent, {
    sessionId: a.id,
    chunk: "a1"
  });
  bus.emit?.(TerminalIpcChannels.dataEvent, {
    sessionId: b.id,
    chunk: "b1"
  });
  bus.emit?.(TerminalIpcChannels.dataEvent, {
    sessionId: a.id,
    chunk: "a2"
  });

  assert.deepEqual(aChunks, ["a1", "a2"]);
  assert.deepEqual(bChunks, ["b1"]);

  await a.write("echo hi");
  await a.detach();
}

async function testTerminalUnsupportedShortCircuits(): Promise<void> {
  const bus = createMemoryIpcBus();
  const terminal = createTerminalOverIpc(bus, { supported: false });
  assert.equal(terminal.isSupported(), false);
  assert.deepEqual(await terminal.listSessions(), []);
  await assert.rejects(
    () => terminal.spawn({ cwd: "/nope" }),
    (err) => err instanceof Error
  );
}

async function main(): Promise<void> {
  const cases = [
    testMemoryBusRoundTrip,
    testMemoryBusRejectsUnknownChannel,
    testFsForwardsToCanonicalChannels,
    testFsWatchFiltersByWatchId,
    testTerminalAdapterDispatchesPerSession,
    testTerminalUnsupportedShortCircuits
  ];
  for (const testFn of cases) {
    await testFn();
    process.stdout.write(`  ok  ${testFn.name}\n`);
  }
  process.stdout.write(`\nadapter smoke: ${cases.length} passed\n`);
}

main().catch((err) => {
  process.stderr.write(`adapter smoke failed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
