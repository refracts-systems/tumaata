// Stands in for inline.generated.ts in browser bundles: only server HTML runs the script, and hydration leaves it as served
export const INLINE_SCRIPT = "";
export const INLINE_STUB = "";
// Never empty: Svelte's {@html} has to find an element to hydrate
export const inlineScriptTag = (_nonce?: string, _stub = false) =>
  "<script></script>";
