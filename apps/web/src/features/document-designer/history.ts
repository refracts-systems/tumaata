/** Steps that can be undone. Typing in one place within a moment is one step. */
export interface History<Value> {
  readonly past: ReadonlyArray<Value>
  readonly present: Value
  readonly future: ReadonlyArray<Value>
  readonly last: { readonly tag: string; readonly time: number } | null
}

const maxSteps = 200
const oneStep = 1000

export const startHistory = <Value>(present: Value): History<Value> => ({
  past: [],
  present,
  future: [],
  last: null,
})

export const record = <Value>(
  history: History<Value>,
  present: Value,
  time: number,
  tag?: string,
): History<Value> => {
  if (present === history.present) return history
  const { last } = history
  const step = tag === undefined ? null : { tag, time }

  if (tag !== undefined && last?.tag === tag && time - last.time < oneStep) {
    return { ...history, present, future: [], last: step }
  }

  return {
    past: [...history.past, history.present].slice(-maxSteps),
    present,
    future: [],
    last: step,
  }
}

export const undo = <Value>(history: History<Value>): History<Value> =>
  history.past.length === 0
    ? history
    : {
        past: history.past.slice(0, -1),
        present: history.past.at(-1)!,
        future: [history.present, ...history.future],
        last: null,
      }

export const redo = <Value>(history: History<Value>): History<Value> =>
  history.future.length === 0
    ? history
    : {
        past: [...history.past, history.present],
        present: history.future[0]!,
        future: history.future.slice(1),
        last: null,
      }
