/**
 * Unit tests for the runtime provider/factory (see `../adapter/provider.ts`).
 *
 * Covers the two requirements of AC 70304 sub-AC 4:
 *   - `getRuntime()` auto-detects the correct adapter for the current host
 *     and honours DI overrides (`adapter`, `platform`, `setRuntime`,
 *     `setRuntimeFactory`, `forceKind`, env `VIBO_RUNTIME_KIND`).
 *   - Web and desktop adapters expose the same contract surfaces so UI code
 *     can target a single API regardless of runtime.
 *
 * Dependency-free (no test framework): the package still runs its smokes
 * through `tsx` + `node:assert/strict`, matching `container.smoke.ts`.
 */

import assert from "node:assert/strict";

import {
  createMemoryIpcBus,
  type VibonitorDesktopWindowBridge
} from "../index";
import {
  getLastDetection,
  getRuntime,
  hasRuntime,
  peekRuntime,
  resetRuntime,
  setRuntime,
  setRuntimeFactory
} from "../adapter/provider";
import type { RuntimeAdapter } from "../adapter/types";

// ---------------------------------------------------------------------------
// Test helpers

async function withEnv<T>(
  key: string,
  value: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const prev = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
}

interface GlobalLike {
  window?: { vibonitor?: VibonitorDesktopWindowBridge };
}

function clearWindow(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if ("window" in g) delete g.window;
}

function setWindowBridge(bridge: VibonitorDesktopWindowBridge): void {
  const g = globalThis as unknown as GlobalLike;
  g.window = { vibonitor: bridge };
}

function hasAllMethods(obj: unknown, methods: readonly string[]): boolean {
  if (!obj || typeof obj !== "object") return false;
  const record = obj as Record<string, unknown>;
  return methods.every((m) => typeof record[m] === "function");
}

function makeStubAdapter(label: string): RuntimeAdapter {
  const fs = {} as RuntimeAdapter["platform"]["fs"];
  const terminal = {} as RuntimeAdapter["platform"]["terminal"];
  return {
    kind: "test",
    mode: "test",
    adapter: label,
    platform: {
      info: {
        kind: "test",
        mode: "test",
        platform: "browser",
        adapter: label
      },
      fs,
      terminal,
      ipc: {
        mode: "memory",
        async invoke() {
          return undefined as unknown;
        },
        subscribe() {
          return () => {};
        }
      }
    },
    capabilities: {
      pty: {
        level: "none",
        supported: false,
        terminal,
        unavailableReason: "stub"
      },
      fileAccess: {
        level: "none",
        supported: false,
        fs,
        unavailableReason: "stub"
      }
    }
  };
}

// Contract method surfaces derived from `../contracts/{fs,terminal,ipc}.ts`.
const FS_METHODS: readonly string[] = [
  "workspaceRoot",
  "readFile",
  "readFileBytes",
  "writeFile",
  "exists",
  "stat",
  "readDir",
  "mkdirp",
  "remove",
  "move",
  "watch"
];
const TERMINAL_METHODS: readonly string[] = [
  "isSupported",
  "spawn",
  "listSessions",
  "attach",
  "destroy"
];
const IPC_METHODS: readonly string[] = ["invoke", "subscribe"];

// ---------------------------------------------------------------------------
// Selection tests

async function testAutoDetectFallsBackToWeb(): Promise<void> {
  await resetRuntime();
  clearWindow();
  await withEnv("VIBO_RUNTIME_KIND", undefined, async () => {
    const adapter = await getRuntime();
    assert.equal(adapter.kind, "web");
    assert.equal(adapter.platform.info.kind, "web");
    // The detection trace must be surfaced for dev logs / telemetry.
    const detection = getLastDetection();
    assert.ok(detection, "last detection must be recorded");
    assert.equal(detection.kind, "web");
  });
}

async function testForcedKindViaEnv(): Promise<void> {
  await resetRuntime();
  clearWindow();
  await withEnv("VIBO_RUNTIME_KIND", "test", async () => {
    const adapter = await getRuntime();
    assert.equal(adapter.kind, "test");
    assert.equal(adapter.platform.info.kind, "test");
    assert.equal(adapter.platform.info.mode, "test");
  });
}

async function testForceKindOption(): Promise<void> {
  await resetRuntime();
  clearWindow();
  const adapter = await getRuntime({ forceKind: "desktop" });
  assert.equal(adapter.kind, "desktop");
  // Without a bridge, the desktop adapter still mounts — its IPC contract
  // simply rejects on invoke. That behaviour is what keeps SSR safe.
  assert.equal(typeof adapter.platform.ipc.invoke, "function");
}

async function testDesktopBridgeDetection(): Promise<void> {
  await resetRuntime();
  const bridge: VibonitorDesktopWindowBridge = {
    runtime: "desktop",
    platform: "darwin",
    arch: "arm64",
    mode: "development"
  };
  setWindowBridge(bridge);
  try {
    const adapter = await getRuntime();
    assert.equal(adapter.kind, "desktop");
    assert.equal(adapter.platform.info.platform, "darwin");
    const detection = getLastDetection();
    assert.ok(detection && detection.isDesktop, "detection must flag desktop");
  } finally {
    clearWindow();
  }
}

// ---------------------------------------------------------------------------
// DI-override tests

async function testAdapterOptionBypassesCache(): Promise<void> {
  await resetRuntime();
  const stub = makeStubAdapter("adapter-option");
  const returned = await getRuntime({ adapter: stub });
  assert.equal(returned, stub);
  assert.equal(
    peekRuntime(),
    null,
    "adapter option must NOT populate the cache"
  );
}

async function testPlatformOptionWrapsThroughAdapter(): Promise<void> {
  await resetRuntime();
  const bus = createMemoryIpcBus({ label: "platform-option" });
  const stubTerminal = {
    isSupported: () => false,
    async spawn() {
      throw new Error("unused");
    },
    async listSessions() {
      return [];
    },
    async attach() {
      throw new Error("unused");
    },
    async destroy() {
      /* noop */
    }
  };
  const stubFs = {
    async workspaceRoot() {
      return "/ws";
    }
  } as unknown as RuntimeAdapter["platform"]["fs"];
  const platform: RuntimeAdapter["platform"] = {
    info: {
      kind: "test",
      mode: "test",
      platform: "browser",
      adapter: "platform-option"
    },
    fs: stubFs,
    terminal: stubTerminal as unknown as RuntimeAdapter["platform"]["terminal"],
    ipc: bus
  };
  const adapter = await getRuntime({ platform });
  assert.equal(adapter.platform, platform);
  assert.equal(adapter.capabilities.pty.supported, false);
  assert.equal(
    peekRuntime(),
    null,
    "platform option must NOT populate the cache"
  );
}

async function testSetRuntimeOverrideIsCached(): Promise<void> {
  await resetRuntime();
  const stub = makeStubAdapter("set-runtime");
  setRuntime(stub);
  assert.equal(hasRuntime(), true);
  const first = await getRuntime();
  const second = await getRuntime();
  assert.equal(first, stub);
  assert.equal(first, second, "cached adapter must be identical");
}

async function testSetRuntimeFactoryRunsOnce(): Promise<void> {
  await resetRuntime();
  let calls = 0;
  setRuntimeFactory(() => {
    calls += 1;
    return makeStubAdapter(`factory-${calls}`);
  });
  const a = await getRuntime();
  const b = await getRuntime();
  assert.equal(a, b);
  assert.equal(calls, 1, "factory override must be invoked exactly once");
}

async function testResetClearsCacheAndOverrides(): Promise<void> {
  await resetRuntime();
  const a = await getRuntime({ forceKind: "web" });
  assert.equal(peekRuntime(), a);
  await resetRuntime();
  assert.equal(peekRuntime(), null);
  assert.equal(hasRuntime(), false);
  const b = await getRuntime({ forceKind: "web" });
  assert.notEqual(a, b, "post-reset adapter must be a fresh instance");
}

async function testConcurrentCallsShareSingleResolution(): Promise<void> {
  await resetRuntime();
  let calls = 0;
  setRuntimeFactory(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return makeStubAdapter("concurrent");
  });
  const [a, b, c] = await Promise.all([
    getRuntime(),
    getRuntime(),
    getRuntime()
  ]);
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal(calls, 1, "concurrent callers must share one resolution");
}

// ---------------------------------------------------------------------------
// API parity

async function testWebDesktopApiParity(): Promise<void> {
  await resetRuntime();
  clearWindow();
  const web = await getRuntime({ forceKind: "web" });

  await resetRuntime();
  const bridge: VibonitorDesktopWindowBridge = {
    runtime: "desktop",
    platform: "linux",
    arch: "x64",
    mode: "production"
  };
  const desktop = await getRuntime({
    forceKind: "desktop",
    desktop: { bridge }
  });

  // 1. Adapter-level shape parity.
  const adapterKeys = ["kind", "mode", "adapter", "platform", "capabilities"] as const;
  for (const key of adapterKeys) {
    assert.ok(key in web, `web adapter missing top-level key "${key}"`);
    assert.ok(key in desktop, `desktop adapter missing top-level key "${key}"`);
  }

  // 2. Contract surfaces — both platforms implement the same methods.
  assert.ok(
    hasAllMethods(web.platform.fs, FS_METHODS),
    "web.fs is missing one of the canonical FS methods"
  );
  assert.ok(
    hasAllMethods(desktop.platform.fs, FS_METHODS),
    "desktop.fs is missing one of the canonical FS methods"
  );
  assert.ok(
    hasAllMethods(web.platform.terminal, TERMINAL_METHODS),
    "web.terminal is missing one of the canonical terminal methods"
  );
  assert.ok(
    hasAllMethods(desktop.platform.terminal, TERMINAL_METHODS),
    "desktop.terminal is missing one of the canonical terminal methods"
  );
  assert.ok(
    hasAllMethods(web.platform.ipc, IPC_METHODS),
    "web.ipc is missing one of the canonical IPC methods"
  );
  assert.ok(
    hasAllMethods(desktop.platform.ipc, IPC_METHODS),
    "desktop.ipc is missing one of the canonical IPC methods"
  );

  // 3. Capability descriptor shape parity.
  for (const cap of ["pty", "fileAccess"] as const) {
    const w = web.capabilities[cap];
    const d = desktop.capabilities[cap];
    assert.equal(typeof w.level, "string", `web.${cap}.level`);
    assert.equal(typeof d.level, "string", `desktop.${cap}.level`);
    assert.equal(typeof w.supported, "boolean", `web.${cap}.supported`);
    assert.equal(typeof d.supported, "boolean", `desktop.${cap}.supported`);
  }

  // 4. Kind discriminator differs — that is the whole point of selection.
  assert.equal(web.kind, "web");
  assert.equal(desktop.kind, "desktop");
}

// ---------------------------------------------------------------------------
// Entrypoint

async function main(): Promise<void> {
  const cases = [
    testAutoDetectFallsBackToWeb,
    testForcedKindViaEnv,
    testForceKindOption,
    testDesktopBridgeDetection,
    testAdapterOptionBypassesCache,
    testPlatformOptionWrapsThroughAdapter,
    testSetRuntimeOverrideIsCached,
    testSetRuntimeFactoryRunsOnce,
    testResetClearsCacheAndOverrides,
    testConcurrentCallsShareSingleResolution,
    testWebDesktopApiParity
  ];
  for (const testFn of cases) {
    await testFn();
    process.stdout.write(`  ok  ${testFn.name}\n`);
  }
  process.stdout.write(`\nadapter provider: ${cases.length} passed\n`);
}

main().catch((err) => {
  process.stderr.write(
    `adapter provider tests failed: ${err?.stack ?? err}\n`
  );
  process.exit(1);
});
