import { type Element as SolidElement } from "solid-js";
import {
  effect,
  getNextElement,
  insert,
  isServer,
  runHydrationEvents,
  setAttribute,
  ssrElement,
} from "@solidjs/web";

type Attributes = Record<string, unknown> & {
  ref?: (element: HTMLElement) => void;
};

/**
 * `<tag {...attributes}>{children()}</tag>`, which renders on a server and hydrates without JSX.
 * What a compiler would write for it: Solid's `Dynamic` brings every element and property there is.
 */
export const element = (
  tag: string,
  attributes: Attributes = {},
  children?: () => unknown,
): SolidElement => {
  if (isServer) {
    return ssrElement(
      tag,
      attributes,
      children,
      true,
    ) as unknown as SolidElement;
  }
  const node = getNextElement(() => document.createElement(tag)) as HTMLElement;
  for (const name of Object.keys(attributes)) {
    if (name === "ref") continue;
    effect(
      () => attributes[name],
      (value) => {
        if (name === "textContent") node.textContent = value as string;
        else setAttribute(node, name, value as string);
      },
    );
  }
  attributes.ref?.(node);
  if (children) insert(node, children as () => SolidElement);
  runHydrationEvents();
  return node as unknown as SolidElement;
};
