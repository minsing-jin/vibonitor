/**
 * Back-compat shim.
 *
 * The Button primitive moved to `src/primitives/button.tsx` as part of
 * extracting shared shadcn-style primitives under a single roof. This
 * file preserves the historical `./components/button.js` import path
 * (still wired through `package.json#exports["./button"]`) so external
 * consumers and the workspace README examples continue to resolve.
 */
export {
  Button,
  buttonVariants,
  type ButtonProps,
} from "../primitives/button.js";
