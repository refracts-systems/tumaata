import { createSignal, For, Show } from "solid-js"
import { render } from "@solidjs/web"

import { Squircle } from "../src/index"

const count = 1000

interface Result {
  readonly name: string
  readonly first: number
  readonly resize: number
}

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
/** The end of the work of one frame: layout, resize observers, and what they write. */
async function settled() {
  await nextFrame()
  await new Promise<void>((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => resolve()
    channel.port2.postMessage(0)
  })
  document.body.getBoundingClientRect()
}

async function measure(name: string, item: () => unknown): Promise<Result> {
  const field = document.createElement("div")
  field.className = "field"
  document.body.append(field)
  await settled()
  let start = performance.now()
  const dispose = render(() => <For each={Array.from({ length: count })}>{() => item() as never}</For>, field)
  await settled()
  await settled()
  const first = performance.now() - start
  start = performance.now()
  for (let step = 1; step <= 20; step++) {
    field.style.width = `${900 - step * 10}px`
    await settled()
  }
  const resize = (performance.now() - start) / 20
  dispose()
  field.remove()
  await settled()
  return { name, first, resize }
}

const milliseconds = (value: number) => `${value.toLocaleString("id-ID", { maximumFractionDigits: 1 })} ms`

export function Load() {
  const [results, setResults] = createSignal<readonly Result[]>([])
  const [busy, setBusy] = createSignal(false)

  const run = async () => {
    setBusy(true)
    setResults([])
    const arc = await measure("Sudut biasa, tanpa squircle", () => <div style={{ "border-radius": "14px" }} />)
    const surface = await measure("Latar squircle Tumaata", () => <div data-sq="14" />)
    const upstream = await measure("squircle-js, satu pengamat ukuran per objek", () => <Squircle cornerRadius={14} />)
    setResults([arc, surface, upstream])
    setBusy(false)
  }

  return (
    <section>
      <h2>Seribu objek sekaligus</h2>
      <p>Mengukur di komputer ini berapa lama seribu baris dibuat, lalu berapa lama satu langkah saat jendelanya diperlebar.</p>
      <div class="row" style={{ "margin-top": "12px" }}>
        <button class="btn" data-sq="10" data-sq-line disabled={busy()} onClick={() => void run()} type="button">
          {busy() ? "Mengukur…" : "Ukur di komputer ini"}
        </button>
      </div>
      <Show when={results().length > 0}>
        <table>
          <thead>
            <tr>
              <th>Cara</th>
              <th>Membuat</th>
              <th>Satu langkah ubah ukuran</th>
            </tr>
          </thead>
          <tbody>
            <For each={results()}>
              {(result) => (
                <tr>
                  <td>{result.name}</td>
                  <td>{milliseconds(result.first)}</td>
                  <td>{milliseconds(result.resize)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <p class="muted">Layar biasanya digambar tiap 16,7 ms, jadi angka sekitar itu berarti tidak ada gambar yang terlewat.</p>
      </Show>
    </section>
  )
}
