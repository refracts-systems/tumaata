import { getSvgPath } from "figma-squircle"
import { afterEach, describe, expect, test } from "vitest"
import { userEvent } from "vitest/browser"

import { curvedRadii, smoothing, squircleStyles } from "./shape"
import generated from "./squircle.css?raw"
import "./surface.css"

afterEach(() => document.body.replaceChildren())

function put(html: string) {
  document.body.innerHTML = html
  return document.body.firstElementChild as HTMLElement
}

const canvas = () => document.createElement("canvas").getContext("2d")!

/** Points where the browser's shape and the path of figma-squircle disagree, further than 0.15px from the edge. */
function disagreements(element: HTMLElement, path: Path2D) {
  const box = element.getBoundingClientRect()
  const context = canvas()
  context.lineWidth = 0.3
  let wrong = 0
  let checked = 0
  for (let x = 0.125; x < box.width; x += 0.25) {
    for (let y = 0.125; y < box.height; y += 0.25) {
      if (x > 30 && x < box.width - 30 && y > 1) continue
      if (context.isPointInStroke(path, x, y)) continue
      checked++
      const hit = document.elementFromPoint(box.left + x, box.top + y) === element
      if (hit !== context.isPointInPath(path, x, y)) wrong++
    }
  }
  return { wrong, checked }
}

describe("the surface of ADR-0272", () => {
  test("the committed styles are the generated styles", () => {
    expect(generated).toBe(squircleStyles())
  })

  test.for([
    [10, 120, 44],
    [10, 37, 37],
    [14, 301, 44],
    [14, 240, 90],
    [18, 333, 121],
  ] as const)("radius %i at %i by %i is the curve of figma-squircle", ([radius, width, height]) => {
    const element = put(
      `<div data-sq-media="${radius}" style="position:fixed;left:20px;top:20px;width:${width}px;height:${height}px"></div>`,
    )
    const path = new Path2D(getSvgPath({ width, height, cornerRadius: radius, cornerSmoothing: smoothing }))
    const { wrong, checked } = disagreements(element, path)
    expect(checked).toBeGreaterThan(1000)
    expect(wrong).toBe(0)
  })

  test("the control is not clipped, so its focus ring and its shadow stay", async () => {
    const button = put(
      `<button data-sq="10" style="--sq-shadow:0 1px 2px red;--sq-fill:blue;outline-offset:2px;height:44px">Setujui</button>`,
    )
    await userEvent.tab()
    expect(document.activeElement).toBe(button)
    const style = getComputedStyle(button)
    expect(style.clipPath).toBe("none")
    expect(style.outlineStyle).not.toBe("none")
    expect(style.boxShadow).toContain("rgb(255, 0, 0)")
    expect(style.borderRadius).toBe("10px")
    expect(getComputedStyle(button, "::before").clipPath).toContain("shape(")
  })

  test("6 stays a plain arc, and every other radius has a curve", () => {
    const chip = put(`<span data-sq="6">Baru</span>`)
    expect(getComputedStyle(chip, "::before").content).toBe("none")
    expect(getComputedStyle(chip).borderRadius).toBe("6px")
    for (const radius of curvedRadii) {
      const element = put(`<div data-sq="${radius}" data-sq-line></div>`)
      expect(getComputedStyle(element, "::before").clipPath).toContain("shape(")
      expect(getComputedStyle(element, "::after").clipPath).toContain("shape(evenodd")
    }
  })

  test("an object does not take the color of the object around it", () => {
    const outer = put(`<div data-sq="18" style="--sq-fill:rgb(1, 2, 3)"><button data-sq="14">Lihat</button></div>`)
    const inner = outer.querySelector("button")!
    expect(getComputedStyle(outer, "::before").backgroundColor).toBe("rgb(1, 2, 3)")
    expect(getComputedStyle(inner, "::before").backgroundColor).toBe("rgba(0, 0, 0, 0)")
  })
})
