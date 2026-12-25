import { createMemo, For, Show } from "solid-js"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import type { Rect } from "./model.ts"

/** How wide a ruler is, in pixels. */
export const rulerSize = 20

interface RulerProps {
  /** The length of the page along the ruler, in millimetres. */
  readonly length: number
  /** Pixels in a millimetre. */
  readonly scale: number
  readonly range: { readonly from: number; readonly size: number } | undefined
  readonly cursor: number | undefined
}

/** A line each millimetre when there is room for it, and a longer one at five and ten. */
const tickHeight = (at: number) => (at % 10 === 0 ? 10 : at % 5 === 0 ? 6 : 3)

const ticksFor = ({ length, scale }: RulerProps, line: (at: number, long: number) => string) => {
  const step = scale >= 3 ? 1 : 5
  const count = Math.floor(length / step)

  return Array.from({ length: count + 1 }, (_, index) =>
    line(Math.round(index * step * scale * 10) / 10, tickHeight(index * step)),
  ).join("")
}

const numbersFor = ({ length, scale }: RulerProps) => {
  const step = scale >= 2 ? 10 : 20

  return Array.from({ length: Math.floor(length / step) }, (_, index) => (index + 1) * step)
}

function TopRuler(props: RulerProps) {
  const ticks = createMemo(() => ticksFor(props, (at, long) => `M${at} ${rulerSize}v${-long}`))

  return (
    <svg width={props.length * props.scale} height={rulerSize} aria-hidden="true">
      <Show when={props.range}>
        {(range) => (
          <rect
            class={styles.rulerRange}
            x={range().from * props.scale}
            y="0"
            width={range().size * props.scale}
            height={rulerSize}
          />
        )}
      </Show>
      <path class={styles.rulerTicks} d={ticks()} />
      <For each={numbersFor(props)}>
        {(at) => (
          <text class={styles.rulerWords} x={at * props.scale + 2} y="8">
            {at}
          </text>
        )}
      </For>
      <Show when={props.cursor !== undefined}>
        <path
          class={styles.rulerCursor}
          d={`M${(props.cursor ?? 0) * props.scale} 0v${rulerSize}`}
        />
      </Show>
    </svg>
  )
}

function SideRuler(props: RulerProps) {
  const ticks = createMemo(() => ticksFor(props, (at, long) => `M${rulerSize} ${at}h${-long}`))

  return (
    <svg width={rulerSize} height={props.length * props.scale} aria-hidden="true">
      <Show when={props.range}>
        {(range) => (
          <rect
            class={styles.rulerRange}
            x="0"
            y={range().from * props.scale}
            width={rulerSize}
            height={range().size * props.scale}
          />
        )}
      </Show>
      <path class={styles.rulerTicks} d={ticks()} />
      <For each={numbersFor(props)}>
        {(at) => (
          <text class={styles.rulerWords} x="1" y={at * props.scale - 2}>
            {at}
          </text>
        )}
      </For>
      <Show when={props.cursor !== undefined}>
        <path
          class={styles.rulerCursor}
          d={`M0 ${(props.cursor ?? 0) * props.scale}h${rulerSize}`}
        />
      </Show>
    </svg>
  )
}

/** Millimetres along the top and the side of one page, with the chosen part and the pointer. */
export function Rulers(props: {
  readonly width: number
  readonly height: number
  readonly scale: number
  readonly chosen: Rect | undefined
  readonly cursor: { readonly x: number; readonly y: number } | undefined
}) {
  const across = () =>
    props.chosen === undefined ? undefined : { from: props.chosen.x, size: props.chosen.width }

  const down = () =>
    props.chosen === undefined ? undefined : { from: props.chosen.y, size: props.chosen.height }

  return (
    <>
      <div class={styles.corner} />
      <div class={styles.rulerTop}>
        <TopRuler
          length={props.width}
          scale={props.scale}
          range={across()}
          cursor={props.cursor?.x}
        />
      </div>
      <div class={styles.rulerSide}>
        <SideRuler
          length={props.height}
          scale={props.scale}
          range={down()}
          cursor={props.cursor?.y}
        />
      </div>
    </>
  )
}
