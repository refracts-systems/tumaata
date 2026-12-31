import { children, untrack } from "solid-js";
import { type JSX, spread } from "@solidjs/web";

export type PolymorphicProps = Record<string, unknown>;

/**
 * Resolves `getChildren` and, if it yields exactly one DOM element,
 * applies `props` to that element via `spread` and returns it.
 * Returns `null` if the resolved value is not a single Element —
 * callers should fall back to rendering a wrapping element themselves.
 */
export function renderAsChild(
  getChildren: () => JSX.Element,
  props: PolymorphicProps
): Element | null {
  const resolved = children(getChildren);
  // Read once: a child that is replaced later keeps no squircle.
  const node = untrack(resolved);

  if (Array.isArray(node)) {
    return null;
  }
  if (node instanceof Element) {
    // The element already has its own children.
    spread(node, props, true);
    return node;
  }
  return null;
}
