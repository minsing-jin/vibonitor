/**
 * Cross-contract primitives shared by every runtime surface.
 *
 * Intentionally tiny: only put things here when they appear in at least two
 * contracts (fs, terminal, ipc). If a type is used by a single contract it
 * should live alongside that contract so its meaning stays colocated.
 */

/**
 * The canonical disposer returned by every `subscribe`/`handle`-style call in
 * the runtime layer. Calling it more than once is a no-op.
 */
export type Unsubscribe = () => void;
