/**
 * @vibonitor/ui — shadcn-style primitives barrel.
 *
 * This module gathers the low-level UI atoms (button, input, textarea,
 * select, label, dialog, card, badge) into a single import surface so
 * feature-level surfaces (sidebar, kanban, daily-note, scope, terminal,
 * sync) can stop re-implementing the same chrome inline. Consumers may
 * reach for:
 *
 *   import { Button, Input, Dialog } from "@vibonitor/ui/primitives";
 *   // or
 *   import { Button, Input, Dialog } from "@vibonitor/ui"; // re-exported
 *
 * Every file in this folder MUST stay runtime-agnostic (no Node / no
 * Electron / no native deps) — the guard at
 * scripts/check-runtime-agnostic.mjs fails CI otherwise.
 */

export {
  Button,
  buttonVariants,
  type ButtonProps,
} from "./button.js";

export { Input, type InputProps } from "./input.js";
export { Textarea, type TextareaProps } from "./textarea.js";
export { Select, type SelectProps } from "./select.js";
export { Label, type LabelProps } from "./label.js";

export {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  DialogCloseButton,
  type DialogProps,
  type DialogHeaderProps,
  type DialogTitleProps,
  type DialogDescriptionProps,
  type DialogBodyProps,
  type DialogFooterProps,
  type DialogCloseButtonProps,
} from "./dialog.js";

export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  type CardProps,
  type CardHeaderProps,
  type CardTitleProps,
  type CardDescriptionProps,
  type CardContentProps,
  type CardFooterProps,
} from "./card.js";

export {
  Badge,
  badgeVariants,
  type BadgeProps,
} from "./badge.js";
