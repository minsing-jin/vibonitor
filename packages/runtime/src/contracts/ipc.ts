/**
 * IPC contract for the Vibonitor runtime-abstraction layer.
 *
 * `IpcContract` is the lowest primitive in the platform surface: fs and
 * terminal capabilities are layered on top as thin wrappers over a handful of
 * well-known channel names. Keeping IPC at the bottom means every adapter
 * (web renderer → Next.js route handlers, desktop renderer → Electron
 * preload bridge, node test harness → in-memory bus) plugs into the same
 * dependency-injection slot, which is the explicit requirement for this
 * sub-AC ("…with web and desktop implementations wired via DI").
 *
 * The contract is intentionally thinner than Electron's ipcRenderer: callers
 * always `invoke()` (request/response, typed) or `subscribe()` (push stream).
 * Two-way fire-and-forget patterns are discouraged so that request lifetimes
 * are visible in telemetry and every message can be traced end-to-end.
 */

import type { Unsubscribe } from "./common";

/**
 * Runtime role of an `IpcContract` implementation. Used for diagnostics and
 * to prevent misuse (for example, a "renderer" adapter must never call
 * `handle()` because it has nowhere to host the implementation).
 */
export type IpcMode = "renderer" | "main" | "web" | "memory";

/**
 * Typed IPC channel dictionary. Consumers keep their own map alongside the
 * runtime and pass it as a generic parameter where they want full
 * intellisense. The runtime package itself stays generic.
 */
export interface IpcChannelMap {
  // Intentionally empty. Feature packages (kanban, terminal, fs bridge) extend
  // this via module augmentation when they wire their channels up.
  [channel: string]: { request: unknown; response: unknown };
}

export type IpcChannel<Map extends IpcChannelMap = IpcChannelMap> = Extract<keyof Map, string>;

export type IpcHandler<Req = unknown, Res = unknown> = (
  req: Req,
  context: IpcRequestContext
) => Promise<Res> | Res;

export interface IpcRequestContext {
  channel: string;
  /** Monotonic id the transport assigns to pair response with request. */
  requestId: string;
  /** UNIX ms when the transport accepted the request. */
  receivedAt: number;
}

export type IpcSubscriber<T = unknown> = (event: T) => void;

/**
 * Low-level envelope used by debug transports. Production adapters should
 * hide this detail; the shape is exported only so integration tests can
 * assert on what actually crossed the bridge.
 */
export interface IpcRequestEnvelope<T = unknown> {
  kind: "request";
  channel: string;
  requestId: string;
  payload: T;
}

export interface IpcResponseEnvelope<T = unknown> {
  kind: "response";
  requestId: string;
  ok: boolean;
  data?: T;
  error?: { message: string; code?: string; stack?: string };
}

export interface IpcEventEnvelope<T = unknown> {
  kind: "event";
  channel: string;
  payload: T;
}

export type IpcEnvelope<TReq = unknown, TRes = unknown, TEvt = unknown> =
  | IpcRequestEnvelope<TReq>
  | IpcResponseEnvelope<TRes>
  | IpcEventEnvelope<TEvt>;

/**
 * The minimal surface every runtime adapter must implement. Richer helpers
 * (request/response with timeouts, typed wrappers) belong outside the
 * contract to keep adapters trivial to ship on a new platform.
 */
/**
 * Callable shape for `handle()`. Split out so the method can stay optional
 * on the interface while still carrying two overload signatures (typed
 * channel via the `Map` generic, plus a generic string-channel fallback).
 */
export interface IpcHandleFn<Map extends IpcChannelMap = IpcChannelMap> {
  <C extends IpcChannel<Map>>(
    channel: C,
    handler: IpcHandler<Map[C]["request"], Map[C]["response"]>
  ): Unsubscribe;
  <Req, Res>(channel: string, handler: IpcHandler<Req, Res>): Unsubscribe;
}

export interface IpcEmitFn {
  <T>(channel: string, payload: T): void;
}

export interface IpcContract<Map extends IpcChannelMap = IpcChannelMap> {
  readonly mode: IpcMode;

  /**
   * Send a request and await a single response. The contract guarantees that
   * the returned promise resolves exactly once (even on transport failures —
   * the adapter must map those to rejections with a `RuntimeError`).
   */
  invoke<C extends IpcChannel<Map>>(
    channel: C,
    payload: Map[C]["request"]
  ): Promise<Map[C]["response"]>;
  invoke<Req, Res>(channel: string, payload: Req): Promise<Res>;

  /** Subscribe to a push channel. Returns a disposer that removes the listener. */
  subscribe<T>(channel: string, handler: IpcSubscriber<T>): Unsubscribe;

  /**
   * Register a handler for inbound invokes. Optional — only present on "main"
   * side adapters (the Electron main process, the Next.js server, an in-memory
   * bus used by tests). Renderer-side adapters purposely omit this so UI code
   * cannot accidentally host backend logic.
   */
  handle?: IpcHandleFn<Map>;

  /**
   * Emit a push event on a channel. Optional for the same reason as `handle`:
   * renderers consume events, they do not produce them.
   */
  emit?: IpcEmitFn;

  /** Release any sockets / listeners owned by this adapter. */
  close?(): Promise<void>;
}
