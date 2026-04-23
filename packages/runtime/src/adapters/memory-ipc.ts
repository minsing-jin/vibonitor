/**
 * In-memory `IpcContract` implementation.
 *
 * Used by unit tests, and as a zero-config fallback for the web adapter when
 * no server transport has been wired up yet (so UI code can still mount in a
 * Storybook / test environment without crashing).
 *
 * The adapter exposes both halves of the bus — `invoke()` / `subscribe()`
 * from the client's perspective, and `handle()` / `emit()` from the server's.
 * In production the two halves sit on opposite sides of a process boundary;
 * here they share a single Map.
 */

import type { Unsubscribe } from "../contracts/common";
import type {
  IpcContract,
  IpcHandler,
  IpcRequestContext,
  IpcSubscriber
} from "../contracts/ipc";
import { RuntimeError } from "../errors";

interface HandlerEntry {
  channel: string;
  handler: IpcHandler;
}

let requestCounter = 0;
function nextRequestId(): string {
  requestCounter += 1;
  return `mem-${Date.now().toString(36)}-${requestCounter.toString(36)}`;
}

export interface MemoryIpcOptions {
  /** Override the default "memory" label — handy when multiple buses coexist. */
  label?: string;
}

export interface MemoryIpcBus extends IpcContract {
  readonly mode: "memory";
  /** Remove every handler and subscriber; useful between tests. */
  clear(): void;
}

export function createMemoryIpcBus(options: MemoryIpcOptions = {}): MemoryIpcBus {
  const handlers = new Map<string, HandlerEntry>();
  const subscribers = new Map<string, Set<IpcSubscriber>>();

  function getSubscriberSet(channel: string): Set<IpcSubscriber> {
    let set = subscribers.get(channel);
    if (!set) {
      set = new Set();
      subscribers.set(channel, set);
    }
    return set;
  }

  const bus: MemoryIpcBus = {
    mode: "memory",
    async invoke<Req, Res>(channel: string, payload: Req): Promise<Res> {
      const entry = handlers.get(channel);
      if (!entry) {
        throw new RuntimeError(
          "IPC_NOT_REGISTERED",
          `No handler registered for channel "${channel}" on ${options.label ?? "memory"} bus.`
        );
      }
      const ctx: IpcRequestContext = {
        channel,
        requestId: nextRequestId(),
        receivedAt: Date.now()
      };
      try {
        const result = await entry.handler(payload as unknown, ctx);
        return result as Res;
      } catch (err) {
        throw new RuntimeError(
          "IPC_INVOKE_FAILED",
          `Handler for channel "${channel}" threw: ${
            err instanceof Error ? err.message : String(err)
          }`,
          err
        );
      }
    },
    subscribe<T>(channel: string, handler: IpcSubscriber<T>): Unsubscribe {
      const set = getSubscriberSet(channel);
      set.add(handler as IpcSubscriber);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        set.delete(handler as IpcSubscriber);
        if (set.size === 0) subscribers.delete(channel);
      };
    },
    handle<Req, Res>(
      channel: string,
      handler: IpcHandler<Req, Res>
    ): Unsubscribe {
      if (handlers.has(channel)) {
        throw new RuntimeError(
          "IPC_INVOKE_FAILED",
          `Handler already registered for channel "${channel}".`
        );
      }
      handlers.set(channel, {
        channel,
        handler: handler as unknown as IpcHandler
      });
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        handlers.delete(channel);
      };
    },
    emit<T>(channel: string, payload: T): void {
      const set = subscribers.get(channel);
      if (!set) return;
      for (const listener of set) {
        try {
          listener(payload);
        } catch (err) {
          // A misbehaving subscriber must not break the bus — log in dev
          // and keep going. We deliberately do not rethrow so one broken
          // listener cannot poison the stream.
          if (typeof console !== "undefined") {
            console.error(
              `[vibonitor/runtime] subscriber for "${channel}" threw`,
              err
            );
          }
        }
      }
    },
    async close(): Promise<void> {
      handlers.clear();
      subscribers.clear();
    },
    clear(): void {
      handlers.clear();
      subscribers.clear();
    }
  };

  return bus;
}
