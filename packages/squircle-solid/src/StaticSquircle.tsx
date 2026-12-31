import { getSvgPath } from "figma-squircle";
import { createMemo, merge, omit, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";

import { renderAsChild } from "./polymorphic";

export interface StaticSquircleProps {
  width: number;
  height: number;
  cornerRadius: number;
  cornerSmoothing: number;
  asChild?: boolean;
  children?: JSX.Element;
  style?: JSX.CSSProperties | string;
}

export function StaticSquircle(
  rawProps: StaticSquircleProps &
    Omit<JSX.HTMLAttributes<HTMLDivElement>, keyof StaticSquircleProps>
) {
  const local = rawProps;

  const others = omit(
    rawProps,
    "asChild",
    "width",
    "height",
    "cornerRadius",
    "cornerSmoothing",
    "children",
    "style"
  );

  const path = createMemo(() =>
    getSvgPath({
      width: local.width,
      height: local.height,
      cornerRadius: local.cornerRadius,
      cornerSmoothing: local.cornerSmoothing,
    })
  );

  const mergedStyle = createMemo((): JSX.CSSProperties => {
    const extraStyle =
      typeof local.style === "object" && local.style !== null
        ? local.style
        : {};
    return {
      ...extraStyle,
      "clip-path": `path('${path()}')`,
    };
  });

  const elementProps = merge(others, {
    get style() {
      return mergedStyle();
    },
    get children() {
      return local.children;
    },
  });

  if (untrack(() => local.asChild)) {
    const rendered = renderAsChild(() => local.children, elementProps);
    if (rendered) {
      return rendered;
    }
  }

  return <div {...elementProps} />;
}
