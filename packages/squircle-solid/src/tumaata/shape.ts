import { getSvgPath } from "figma-squircle"

// ADR-0272: four radii, smoothing 0.6, and a plain arc at 6px.
export const smoothing = 0.6
export const curvedRadii = [10, 14, 18] as const

type Corners = "all" | "top"

const px = (value: number) => (value === 0 ? "0" : `${Number(value.toFixed(3))}px`)
const fromEnd = (value: number) => (value === 0 ? "100%" : `calc(100% - ${px(value)})`)

/**
 * One closed outline of figma-squircle as commands of CSS `shape()`. The corners keep their size and only the straight sides
 * stretch, so one value fits an element of any size, and the browser does all the work when that size changes.
 */
function outline(radius: number, inset: number, corners: Corners): readonly [string, ...string[]] {
  const side = 1000
  const bottom = corners === "all" ? radius : 0
  const path = getSvgPath({
    width: side,
    height: side,
    cornerSmoothing: smoothing,
    topLeftCornerRadius: radius,
    topRightCornerRadius: radius,
    bottomLeftCornerRadius: bottom,
    bottomRightCornerRadius: bottom,
  })
  const at = (value: number) => (value > side / 2 ? fromEnd(side - value + inset) : px(value + inset))
  const commands = [...path.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)].map(([, name, rest]) => {
    const n = (rest?.match(/-?[\d.]+/g) ?? []).map(Number) as [number, number, number, number, number, number, number]
    switch (name) {
      case "M":
        return `${at(n[0])} ${at(n[1])}`
      case "L":
        return `line to ${at(n[0])} ${at(n[1])}`
      case "l":
        return `line by ${px(n[0])} ${px(n[1])}`
      case "c":
        return `curve by ${px(n[4])} ${px(n[5])} with ${px(n[0])} ${px(n[1])} / ${px(n[2])} ${px(n[3])}`
      case "a":
        return `arc by ${px(n[5])} ${px(n[6])} of ${px(n[0])} cw`
      case "Z":
        return "close"
      default:
        throw new Error(`figma-squircle drew an unknown command: ${name}`)
    }
  })
  return commands as [string, ...string[]]
}

export function squircleFill(radius: number, corners: Corners = "all") {
  const [start, ...rest] = outline(radius, 0, corners)
  return `shape(from ${start}, ${rest.join(", ")})`
}

/** The line of 1px: the outline, and inside it the outline of an object one pixel smaller. */
export function squircleLine(radius: number, corners: Corners = "all") {
  const [start, ...rest] = outline(radius, 0, corners)
  const [innerStart, ...inner] = outline(radius - 1, 1, corners)
  return `shape(evenodd from ${start}, ${rest.join(", ")}, move to ${innerStart}, ${inner.join(", ")})`
}

export function squircleStyles() {
  const rules = curvedRadii.flatMap((radius) =>
    (["all", "top"] as const).flatMap((corners) => {
      const at = corners === "all" ? `[data-sq="${radius}"]` : `[data-sq="${radius}"][data-sq-corners="top"]`
      return [
        `  ${at}::before {\n    clip-path: ${squircleFill(radius, corners)};\n  }`,
        `  ${at}[data-sq-line]::after {\n    clip-path: ${squircleLine(radius, corners)};\n  }`,
        ...(corners === "all" ? [`  [data-sq-media="${radius}"] {\n    clip-path: ${squircleFill(radius)};\n  }`] : []),
      ]
    }),
  )
  return `/* Written by \`pnpm --filter @squircle-js/solid styles\` from src/tumaata/shape.ts. Do not edit. */
@supports (clip-path: shape(from 0 0, line to 1px 1px)) {
${rules.join("\n")}
}
`
}
