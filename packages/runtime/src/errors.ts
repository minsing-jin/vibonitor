/**
 * Shared runtime-layer errors.
 *
 * The runtime-abstraction interface is deliberately minimal, so adapters that
 * cannot honour a capability (for example, direct filesystem access in a pure
 * web renderer) throw a typed error rather than returning a silent `undefined`.
 * That keeps feature-parity gaps loud and lets callers branch on
 * `error instanceof RuntimeFeatureUnavailableError` without string matching.
 */

export type RuntimeErrorCode =
  | "FEATURE_UNAVAILABLE"
  | "IPC_NOT_REGISTERED"
  | "IPC_INVOKE_FAILED"
  | "IPC_BRIDGE_MISSING"
  | "RUNTIME_NOT_REGISTERED"
  | "RUNTIME_ALREADY_REGISTERED"
  | "SESSION_NOT_FOUND";

export class RuntimeError extends Error {
  public override readonly name: string = "RuntimeError";
  public readonly code: RuntimeErrorCode;
  public override readonly cause?: unknown;

  constructor(code: RuntimeErrorCode, message: string, cause?: unknown) {
    super(message);
    this.code = code;
    this.cause = cause;
  }
}

export class RuntimeFeatureUnavailableError extends RuntimeError {
  public override readonly name: string = "RuntimeFeatureUnavailableError";

  constructor(feature: string, runtimeKind: string) {
    super(
      "FEATURE_UNAVAILABLE",
      `Runtime feature "${feature}" is not available in the "${runtimeKind}" runtime.`
    );
  }
}

export class RuntimeNotRegisteredError extends RuntimeError {
  public override readonly name: string = "RuntimeNotRegisteredError";

  constructor() {
    super(
      "RUNTIME_NOT_REGISTERED",
      "No runtime platform has been registered. Call registerRuntimePlatform(...) during app bootstrap."
    );
  }
}

export class RuntimeAlreadyRegisteredError extends RuntimeError {
  public override readonly name: string = "RuntimeAlreadyRegisteredError";

  constructor() {
    super(
      "RUNTIME_ALREADY_REGISTERED",
      "A runtime platform is already registered. Call resetRuntimePlatform() before re-registering."
    );
  }
}
