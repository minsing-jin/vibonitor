"use client";

import * as React from "react";

import { cn } from "../lib/cn.js";

/**
 * Composable Dialog primitives for @vibonitor/ui.
 *
 * Why not Radix? The shared UI package is consumed by both the Next.js
 * web client and the Electron renderer through a single bundle. A
 * hand-rolled modal stays zero-dependency and sidesteps portal-root
 * concerns the desktop shell would otherwise have to provision. The
 * surface we expose intentionally mirrors the shadcn Radix wrapper so
 * migrating later is a rename, not a rewrite.
 *
 * The modal closes on backdrop click and on Escape; scroll is locked on
 * `document.body` while a dialog is open. Both behaviours are
 * feature-detected so SSR render passes don't touch `document`.
 */
export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * When true, clicking the backdrop closes the dialog. Defaults to true
   * to match shadcn semantics. Destructive confirm dialogs may pass
   * false to force an explicit choice.
   */
  dismissOnBackdrop?: boolean;
  /** Forwarded to the backdrop wrapper. */
  className?: string;
  /** Forwarded to the dialog panel. */
  panelClassName?: string;
  /** Accessible label; falls back to an aria-labelledby lookup. */
  ariaLabel?: string;
  /** Allows wiring an external DOM id as the dialog's aria-labelledby. */
  ariaLabelledBy?: string;
  children: React.ReactNode;
}

/**
 * Root Dialog wrapper. Returns null when `open === false` so the tree
 * stays out of the DOM entirely (consistent with the way feature-level
 * modals were already written before extraction).
 */
export function Dialog({
  open,
  onClose,
  dismissOnBackdrop = true,
  className,
  panelClassName,
  ariaLabel,
  ariaLabelledBy,
  children,
}: DialogProps) {
  React.useEffect(() => {
    if (!open) return;
    if (typeof document === "undefined") return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    if (typeof window === "undefined") return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  if (!open) return null;

  const handleBackdropClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!dismissOnBackdrop) return;
    if (event.target !== event.currentTarget) return;
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabelledBy ? undefined : ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4",
        className
      )}
      onClick={handleBackdropClick}
      data-testid="ui-dialog"
    >
      <div
        className={cn(
          "flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 shadow-2xl",
          panelClassName
        )}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
Dialog.displayName = "Dialog";

export interface DialogHeaderProps
  extends React.HTMLAttributes<HTMLDivElement> {}

export function DialogHeader({
  className,
  children,
  ...props
}: DialogHeaderProps) {
  return (
    <header
      className={cn(
        "flex items-start justify-between border-b border-zinc-800 px-5 py-3",
        className
      )}
      {...props}
    >
      {children}
    </header>
  );
}
DialogHeader.displayName = "DialogHeader";

export interface DialogTitleProps
  extends React.HTMLAttributes<HTMLHeadingElement> {}

export function DialogTitle({
  className,
  children,
  ...props
}: DialogTitleProps) {
  return (
    <h2
      className={cn("text-lg font-semibold text-zinc-100", className)}
      {...props}
    >
      {children}
    </h2>
  );
}
DialogTitle.displayName = "DialogTitle";

export interface DialogDescriptionProps
  extends React.HTMLAttributes<HTMLParagraphElement> {}

export function DialogDescription({
  className,
  children,
  ...props
}: DialogDescriptionProps) {
  return (
    <p className={cn("text-xs text-zinc-500", className)} {...props}>
      {children}
    </p>
  );
}
DialogDescription.displayName = "DialogDescription";

export interface DialogBodyProps
  extends React.HTMLAttributes<HTMLDivElement> {}

export function DialogBody({
  className,
  children,
  ...props
}: DialogBodyProps) {
  return (
    <div
      className={cn(
        "flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 text-sm text-zinc-200",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}
DialogBody.displayName = "DialogBody";

export interface DialogFooterProps
  extends React.HTMLAttributes<HTMLDivElement> {}

export function DialogFooter({
  className,
  children,
  ...props
}: DialogFooterProps) {
  return (
    <footer
      className={cn(
        "flex items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3",
        className
      )}
      {...props}
    >
      {children}
    </footer>
  );
}
DialogFooter.displayName = "DialogFooter";

export interface DialogCloseButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  onClose: () => void;
}

/**
 * `<DialogCloseButton>` — the small `✕` button rendered inside
 * `<DialogHeader>`. Accepts the close handler explicitly so callers
 * don't have to thread context; the component does not read from any
 * Dialog-level provider to keep the primitive tree zero-state.
 */
export function DialogCloseButton({
  onClose,
  className,
  ...props
}: DialogCloseButtonProps) {
  return (
    <button
      type="button"
      onClick={onClose}
      className={cn(
        "rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100",
        className
      )}
      aria-label="Close"
      {...props}
    >
      ✕
    </button>
  );
}
DialogCloseButton.displayName = "DialogCloseButton";
