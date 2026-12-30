import { warnOnce } from "./dev";

type Policy = { createHTML: (html: string) => string };
type Factory = { createPolicy: (name: string, rules: Policy) => Policy };

// Never exported, not even for tests: it passes any string through, and only `restore` cleans what it parses
let policy: Policy | null | undefined;

/** Whether the page lets skullet parse HTML. Under Trusted Types it needs a policy of its own, which the page can refuse. */
export function canParse(): boolean {
  if (policy !== undefined) return policy !== null;
  const { trustedTypes } = globalThis as { trustedTypes?: Factory };
  const rules: Policy = { createHTML: (html) => html };
  try {
    policy = trustedTypes ? trustedTypes.createPolicy("skullet", rules) : rules;
  } catch {
    policy = null;
    warnOnce(
      "trusted-types",
      "This page's Trusted Types refused a policy named `skullet`, so no shapes are remembered. Add `skullet` to the `trusted-types` directive of its Content Security Policy.",
    );
  }
  return policy !== null;
}

/** `html` in a document where nothing runs or loads, yet to be sanitized; empty where `canParse` is false. */
export function parseInert(html: string): DocumentFragment {
  const template = document.createElement("template");
  if (canParse()) template.innerHTML = policy!.createHTML(html);
  return template.content;
}
