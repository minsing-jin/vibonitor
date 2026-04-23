/**
 * Smoke test for the runtime DI container.
 *
 * Run with: `pnpm --filter @vibonitor/runtime test`
 *
 * Dependency-free: uses `node:assert/strict` so the package has no test
 * framework coupling while the runtime layer is still young.
 */

import assert from "node:assert/strict";

import {
  RuntimeAlreadyRegisteredError,
  RuntimeNotRegisteredError,
  getRuntimePlatform,
  hasRuntimePlatform,
  peekRuntimePlatform,
  registerRuntimePlatform,
  resetRuntimePlatform
} from "../index";
import type { RuntimePlatform } from "../contracts/platform";

function buildStubPlatform(adapter: string): RuntimePlatform {
  return {
    info: {
      kind: "test",
      mode: "test",
      platform: "browser",
      adapter
    },
    fs: {} as RuntimePlatform["fs"],
    terminal: {} as RuntimePlatform["terminal"],
    ipc: {
      mode: "memory",
      async invoke() {
        return undefined as unknown;
      },
      subscribe() {
        return () => {};
      }
    }
  };
}

async function testGetBeforeRegisterThrows(): Promise<void> {
  await resetRuntimePlatform();
  await assert.rejects(
    () => getRuntimePlatform(),
    (err) => err instanceof RuntimeNotRegisteredError,
    "getRuntimePlatform() should reject when no factory has been registered"
  );
}

async function testDoubleRegisterThrows(): Promise<void> {
  await resetRuntimePlatform();
  registerRuntimePlatform(() => buildStubPlatform("a"));
  assert.throws(
    () => registerRuntimePlatform(() => buildStubPlatform("b")),
    (err) => err instanceof RuntimeAlreadyRegisteredError,
    "Second register without {force:true} must throw"
  );
  // Force=true replaces silently.
  registerRuntimePlatform(() => buildStubPlatform("c"), { force: true });
  const resolved = await getRuntimePlatform();
  assert.equal(resolved.info.adapter, "c");
}

async function testFactoryRunsOnce(): Promise<void> {
  await resetRuntimePlatform();
  let calls = 0;
  registerRuntimePlatform(() => {
    calls += 1;
    return buildStubPlatform(`once-${calls}`);
  });
  const a = await getRuntimePlatform();
  const b = await getRuntimePlatform();
  assert.equal(a, b, "repeated calls must return the same instance");
  assert.equal(calls, 1, "factory must execute exactly once");
  assert.equal(peekRuntimePlatform(), a);
}

async function testConcurrentResolutionDedup(): Promise<void> {
  await resetRuntimePlatform();
  let calls = 0;
  registerRuntimePlatform(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return buildStubPlatform("concurrent");
  });
  const [a, b, c] = await Promise.all([
    getRuntimePlatform(),
    getRuntimePlatform(),
    getRuntimePlatform()
  ]);
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal(calls, 1, "concurrent callers must share one factory call");
}

async function testResetCallsDispose(): Promise<void> {
  await resetRuntimePlatform();
  let disposed = false;
  registerRuntimePlatform(() => ({
    ...buildStubPlatform("disposable"),
    async dispose() {
      disposed = true;
    }
  }));
  await getRuntimePlatform();
  assert.equal(hasRuntimePlatform(), true);
  await resetRuntimePlatform();
  assert.equal(disposed, true, "dispose() must be called on reset");
  assert.equal(hasRuntimePlatform(), false);
  assert.equal(peekRuntimePlatform(), null);
}

async function main(): Promise<void> {
  const cases = [
    testGetBeforeRegisterThrows,
    testDoubleRegisterThrows,
    testFactoryRunsOnce,
    testConcurrentResolutionDedup,
    testResetCallsDispose
  ];

  for (const testFn of cases) {
    await testFn();
    process.stdout.write(`  ok  ${testFn.name}\n`);
  }
  process.stdout.write(`\ncontainer smoke: ${cases.length} passed\n`);
}

main().catch((err) => {
  process.stderr.write(`container smoke failed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
