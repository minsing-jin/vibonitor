import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Tailwind-aware className merger used by every @vibonitor/ui primitive.
 * Mirrors utils/cn.ts in the Next.js app so consumers get identical
 * deduplication semantics across the web and desktop runtimes.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
