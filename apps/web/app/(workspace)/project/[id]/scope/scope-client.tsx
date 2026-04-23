"use client";

/**
 * `<ScopePageClient>` — project scope/roadmap editor page.
 *
 * Owns the GET/PUT round-trip against
 * `/api/vibo/project/[id]/manifest` and renders `<ScopeView>` from
 * `@vibonitor/ui/scope`.
 */

import * as React from "react";
import { ScopeView, type ScopeManifest } from "@vibonitor/ui";

type LoadStatus = "idle" | "loading" | "ready" | "error";

export function ScopePageClient({ projectId }: { projectId: string }) {
  const [manifest, setManifest] = React.useState<ScopeManifest | null>(null);
  const [status, setStatus] = React.useState<LoadStatus>("idle");
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const ctrl = new AbortController();
    setStatus("loading");
    setError(null);
    fetch(`/api/vibo/project/${encodeURIComponent(projectId)}/manifest`, {
      signal: ctrl.signal,
    })
      .then(async (res) => {
        const body = (await res.json()) as {
          ok: boolean;
          manifest?: ScopeManifest;
          message?: string;
        };
        if (!body.ok || !body.manifest) throw new Error(body.message ?? `manifest ${res.status}`);
        setManifest(body.manifest);
        setStatus("ready");
      })
      .catch((err: unknown) => {
        if ((err as { name?: string }).name === "AbortError") return;
        setError(err instanceof Error ? err.message : String(err));
        setStatus("error");
      });
    return () => ctrl.abort();
  }, [projectId]);

  const handleSave = React.useCallback(
    async (next: ScopeManifest) => {
      const res = await fetch(
        `/api/vibo/project/${encodeURIComponent(projectId)}/manifest`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ manifest: next }),
        }
      );
      const body = (await res.json()) as {
        ok: boolean;
        mode?: string;
        message?: string;
      };
      if (!body.ok) throw new Error(body.message ?? `save ${res.status}`);
      // Reflect the server's canonical shape back into state so the
      // editor "dirty" flag resets.
      setManifest(next);
    },
    [projectId]
  );

  return (
    <ScopeView
      manifest={manifest}
      onSave={handleSave}
      loading={status === "loading"}
      error={error}
      projectLabel={projectId}
      className="h-screen overflow-auto"
    />
  );
}
