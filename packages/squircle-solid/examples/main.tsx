import { createSignal, For } from "solid-js"
import { render } from "@solidjs/web"

import { StaticSquircle } from "../src/index"
import { Load } from "./load"
import { useTokens } from "./tokens"
import "../src/tumaata/surface.css"
import "./styles.css"

useTokens()

const bills = [
  { number: "TAG/2026/0412", supplier: "PT Semen Nusantara (contoh)", state: "Lewat tempo", late: true, sum: "Rp 48.250.000" },
  { number: "TAG/2026/0415", supplier: "CV Paku Jaya (contoh)", state: "Tempo 7 hari", late: false, sum: "Rp 6.180.000" },
  { number: "TAG/2026/0419", supplier: "PT Keramik Indah Sentosa (contoh)", state: "Tempo 21 hari", late: false, sum: "Rp 112.900.000" },
] as const

function Bills() {
  const [chosen, setChosen] = createSignal(0)
  return (
    <section>
      <h2>Di layar kerja</h2>
      <p>Lembar 18, baris 14, tombol dan isian 10, penanda 6. Coba tombol Tab untuk melihat garis fokusnya.</p>
      <div class="sheet" data-sq="18">
        <div class="row">
          <input aria-label="Cari tagihan" class="search" placeholder="Cari nomor atau pemasok" />
          <button class="btn" data-sq="10" data-sq-line type="button">
            Belum dibayar
          </button>
        </div>
        <ul class="bills">
          <For each={bills}>
            {(bill, index) => (
              <li>
                <button aria-pressed={chosen() === index() ? "true" : "false"} class="bill" data-sq="14" onClick={() => setChosen(index())} type="button">
                  <span>
                    <b>{bill.supplier}</b>
                    <span class="muted">{bill.number}</span>
                  </span>
                  <span class={bill.late ? "chip late" : "chip"} data-sq="6">
                    {bill.state}
                  </span>
                  <span class="sum">{bill.sum}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
        <div class="foot">
          <span class="muted">{bills[chosen()]?.number} dipilih</span>
          <button class="btn" data-sq="10" data-sq-line type="button">
            Kembalikan
          </button>
          <button class="btn main" data-sq="10" type="button">
            Setujui
          </button>
        </div>
      </div>
    </section>
  )
}

function Focus() {
  return (
    <section>
      <h2>Kenapa tombolnya tidak boleh dipotong</h2>
      <p>Kedua tombol sedang dipilih lewat papan ketik. Garis fokusnya sama, tetapi yang kiri ikut terpotong.</p>
      <div class="pair">
        <div class="sheet" data-sq="18">
          <h3>squircle-js dipasang langsung</h3>
          <div class="stage">
            <StaticSquircle asChild class="cut ring" cornerRadius={10} cornerSmoothing={0.6} height={44} style={{ width: "120px", height: "44px" }} width={120}>
              <button type="button">Setujui</button>
            </StaticSquircle>
          </div>
        </div>
        <div class="sheet" data-sq="18">
          <h3>Latar squircle Tumaata</h3>
          <div class="stage">
            <button class="btn main ring" data-sq="10" style={{ width: "120px" }} type="button">
              Setujui
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

const orders = ["Jatuh tempo", "Jumlah", "Pemasok"] as const

function Menu(props: { readonly still?: boolean }) {
  const [order, setOrder] = createSignal(0)
  return (
    <div aria-label="Urutkan" class="menu" data-sq="14" data-sq-line role="menu">
      <For each={orders}>
        {(name, index) => (
          <button
            aria-checked={order() === index() ? "true" : "false"}
            data-sq="10"
            onClick={() => setOrder(index())}
            role="menuitemradio"
            tabindex={props.still ? -1 : 0}
            type="button"
          >
            {name}
          </button>
        )}
      </For>
    </div>
  )
}

function Nested() {
  return (
    <section>
      <h2>Lengkung yang sejajar</h2>
      <p>Pilihan 10 berada 4 px di dalam menu 14. Gambar besarnya adalah sudut yang sama, diperbesar 6 kali.</p>
      <div class="nest">
        <Menu />
        <div class="lens" inert>
          <div>
            <Menu still />
          </div>
        </div>
      </div>
      <div class="stretch">
        <div class="card" data-sq="18" data-sq-line>
          Tarik sudut kanan bawah. Bentuk dan garis tepinya ikut tanpa skrip apa pun.
        </div>
      </div>
    </section>
  )
}

function Page() {
  const [dark, setDark] = createSignal(false)
  const [arc, setArc] = createSignal(false)
  const root = document.documentElement
  return (
    <main>
      <div class="top">
        <div>
          <h1>Sudut Tumaata</h1>
          <p>
            Empat radius dan lengkung dari ADR-0272, dengan warna dan huruf dari token. Halaman uji ini bukan bagian dari aplikasi. <a href="./asli/">Contoh asli squircle-js</a>
          </p>
        </div>
        <div class="row">
          <button
            aria-pressed={arc() ? "true" : "false"}
            class="btn"
            data-sq="10"
            data-sq-line
            onClick={() => {
              root.dataset["curve"] = arc() ? "squircle" : "arc"
              setArc(!arc())
            }}
            type="button"
          >
            Sudut biasa
          </button>
          <button
            aria-pressed={dark() ? "true" : "false"}
            class="btn"
            data-sq="10"
            data-sq-line
            onClick={() => {
              root.dataset["theme"] = dark() ? "light" : "dark"
              setDark(!dark())
            }}
            type="button"
          >
            Tema gelap
          </button>
        </div>
      </div>
      <Bills />
      <Focus />
      <Nested />
      <Load />
    </main>
  )
}

render(() => <Page />, document.getElementById("app")!)
