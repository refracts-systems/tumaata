import { createComponent, type Element as SolidElement } from "solid-js";
import { Dynamic } from "@solidjs/web";

type Attributes = Record<string, unknown> & {
  ref?: (element: HTMLElement) => void;
};

/** An app's own element, with events: what its compiled JSX would make. */
export const element = (
  tag: string,
  attributes: Attributes = {},
  children?: () => unknown,
): SolidElement =>
  createComponent(
    Dynamic as (props: Record<string, unknown>) => SolidElement,
    // A getter, so children are created inside their parent, as JSX compiles them
    Object.defineProperty(
      { component: tag, ...attributes },
      "children",
      children ? { get: children, enumerable: true } : { value: undefined },
    ),
  );
