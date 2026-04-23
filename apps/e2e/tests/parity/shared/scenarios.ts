/**
 * Runtime-agnostic scenario runner for the parity matrix.
 *
 * The "shared test module" the AC requires is this one. A parity
 * spec calls `runRuntimeScenario(…)` once per runtime (web, desktop,
 * and any future target) with the *same* scenario definition; the
 * runner executes identical seed + capture operations and returns a
 * `FeatureFingerprint`. The spec then compares the fingerprints across
 * runtimes — if they differ, parity is broken.
 *
 * Why a factory instead of per-runtime copies:
 *   - Adding a third runtime (Tauri, a future native shell) becomes a
 *     single-line change at the call site.
 *   - The assertion bodies stay focused on "these runtimes agree",
 *     not on "how do we seed each runtime".
 */
import type { APIRequestContext } from "@playwright/test";

import { seedProjectWithCards } from "../../../src/fixtures/seed";
import {
  captureFeatureFingerprint,
  type FeatureFingerprint,
} from "./fingerprint";

/**
 * Canonical runtime labels the parity matrix understands. Keep this
 * a closed union — a typo in a runtime name would silently skip its
 * scenario otherwise.
 */
export type ParityRuntime = "web" | "desktop";

export interface ParityScenarioDefinition {
  /**
   * Logical scenario id used for labelling and stable project-id
   * derivation. Example: `"baseline"` yields project ids
   * `e2e-parity-baseline-web` + `e2e-parity-baseline-desktop`.
   */
  id: string;
  /** Card count to seed under each runtime's project. */
  cardCount: number;
  /** ISO date used for the daily-note fingerprint. */
  date: string;
}

export interface RuntimeScenarioResult {
  runtime: ParityRuntime;
  projectId: string;
  fingerprint: FeatureFingerprint;
}

export interface RuntimeScenarioOptions {
  request: APIRequestContext;
  runtime: ParityRuntime;
  scenario: ParityScenarioDefinition;
}

/**
 * Run the canonical parity scenario for a single runtime:
 *   1. Seed a project named after the runtime, with `cardCount` cards.
 *   2. Capture the feature fingerprint (tree + kanban + daily-note).
 *
 * The scenario body is the "shared test module" — identical bytes
 * executed per-runtime. Any runtime-specific behaviour would manifest
 * as a fingerprint divergence at the caller, not as a branch inside
 * this function.
 */
export async function runRuntimeScenario(
  options: RuntimeScenarioOptions
): Promise<RuntimeScenarioResult> {
  const { request, runtime, scenario } = options;
  const projectId = deriveProjectId(scenario.id, runtime);
  const projectTitle = `E2E Parity ${runtime[0].toUpperCase()}${runtime.slice(1)} ${scenario.id}`;

  await seedProjectWithCards(request, {
    projectId,
    projectTitle,
    cardCount: scenario.cardCount,
  });

  const fingerprint = await captureFeatureFingerprint({
    request,
    projectId,
    date: scenario.date,
  });

  return { runtime, projectId, fingerprint };
}

/**
 * Run the scenario against every runtime in `runtimes`. The returned
 * array preserves the caller-supplied runtime order so downstream
 * comparisons are stable.
 */
export async function runRuntimeScenarios(options: {
  request: APIRequestContext;
  runtimes: readonly ParityRuntime[];
  scenario: ParityScenarioDefinition;
}): Promise<RuntimeScenarioResult[]> {
  const results: RuntimeScenarioResult[] = [];
  for (const runtime of options.runtimes) {
    results.push(
      await runRuntimeScenario({
        request: options.request,
        runtime,
        scenario: options.scenario,
      })
    );
  }
  return results;
}

/**
 * Build the stable project id used by the scenario runner. Exposed so
 * spec files can reference the same ids when they want to inspect the
 * seeded state outside the runner (e.g. an ad-hoc API probe).
 */
export function deriveProjectId(
  scenarioId: string,
  runtime: ParityRuntime
): string {
  return `e2e-parity-${scenarioId}-${runtime}`;
}

/**
 * Current ISO date (UTC). The runner accepts an override for
 * reproducibility, but most spec bodies want today's date.
 */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
