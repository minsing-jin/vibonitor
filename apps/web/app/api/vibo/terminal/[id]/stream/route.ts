/**
 * GET /api/vibo/terminal/[id]/stream
 *
 * Server-Sent Events (SSE) stream of a terminal session's live output.
 *
 * SSE was chosen over WebSocket because:
 *   - Next.js 15 app-router handlers can return a `ReadableStream`
 *     response directly — WebSocket requires a custom server.
 *   - The terminal protocol is unidirectional: server → client. Stdin
 *     goes through `/input`, which is a plain POST.
 *   - SSE is text-frame-safe, so the UTF-8 chunks emitted by node-pty
 *     pass through verbatim.
 *
 * Each event is a JSON-encoded `TerminalStreamMessage`:
 *   { type: "data", sessionId, chunk }
 *   { type: "exit", sessionId, exitCode, signal }
 *
 * A `ping:` comment every 15s keeps the connection alive behind proxies.
 *
 * T6 hardening:
 *   - CORS: the desktop renderer loads the Next bundle from a different
 *     origin (file:// or localhost:3100 depending on packaged vs. dev),
 *     so we echo the `Origin` request header back as
 *     `Access-Control-Allow-Origin`. Next's default is "same-origin
 *     only" which would block the desktop stream.
 *   - PTY crash: we guard the controller.close() call in a try/finally
 *     block so a crash inside the subscriber doesn't leak an open
 *     controller. We also flip a `closed` flag *before* emitting the
 *     final event so re-entrant exit notifications don't try to write
 *     to a closed controller.
 */

import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "*";
  return {
    // Echo the caller's origin so the desktop shell (which may set
    // Origin: `http://localhost:3100` or `null` for file://) passes
    // the browser's same-origin check.
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    Vary: "Origin",
  };
}

export async function OPTIONS(req: Request) {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

export async function GET(req: Request, { params }: RouteParams) {
  const { id } = await params;
  const manager = getTerminalSessionManager();
  const encoder = new TextEncoder();

  if (!manager.get(id)) {
    return new Response("not found", {
      status: 404,
      headers: corsHeaders(req),
    });
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      let ping: ReturnType<typeof setInterval> | null = null;

      const close = () => {
        if (closed) return;
        closed = true;
        try {
          if (ping !== null) {
            clearInterval(ping);
            ping = null;
          }
        } finally {
          try {
            unsubscribe?.();
          } catch {
            /* ignore */
          } finally {
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        }
      };

      const send = (event: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
          );
        } catch {
          /* controller closed — suppress */
        }
      };

      // Open with a snapshot of the current scrollback so the client can
      // hydrate immediately without issuing a separate /snapshot call.
      try {
        const initialSnapshot = manager.scrollback(id);
        if (initialSnapshot) {
          send({ type: "snapshot", sessionId: id, scrollback: initialSnapshot });
        }
      } catch {
        /* snapshot is advisory — do not fail the stream over it */
      }

      try {
        unsubscribe = manager.subscribe(id, (event) => {
          // On PTY crash / normal exit: emit the final event THEN close
          // cleanly. Flipping `closed` inside `close()` before any
          // synchronous re-entrant callback could fire prevents a
          // double close on the controller.
          if (event.type === "exit") {
            send(event);
            close();
            return;
          }
          send(event);
        });
      } catch {
        // Subscriber failed to attach — emit one synthetic exit so the
        // client sees a terminal state instead of hanging.
        send({
          type: "exit",
          sessionId: id,
          exitCode: null,
          signal: null,
        });
        close();
        return;
      }

      ping = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          /* ignore */
        }
      }, 15000);

      // When the client aborts the fetch, Node will invoke cancel() on
      // the stream; we expose `close` there so ping + subscription stop.
      (controller as unknown as { _abort?: () => void })._abort = close;
    },
    cancel() {
      // `start()` already installs `_abort` above; invoking it here is
      // a defense-in-depth. It is idempotent via the `closed` flag.
      (this as unknown as { _abort?: () => void })._abort?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...corsHeaders(req),
    },
  });
}
