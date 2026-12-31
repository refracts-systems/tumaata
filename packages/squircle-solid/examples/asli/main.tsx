import { createSignal, For } from "solid-js";
import { render } from "@solidjs/web";

import { Squircle, StaticSquircle } from "../../src/index";
import "./styles.css";

// The examples of upstream on one page, without Tailwind. Its motion card is left out: Motion One has no Solid 2 version.

const picture = (from: string, to: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="600" height="400" fill="url(#g)"/><circle cx="430" cy="130" r="56" fill="#fff" opacity=".6"/><path d="M0 400 190 180l130 150 90-90 190 160z" fill="#fff" opacity=".35"/></svg>`
  )}`;

/** `StaticSquircle` cuts a shape of a known size, and the element gets that size from its own style. */
const sized = (width: number, height: number) => ({
  width: `${width}px`,
  height: `${height}px`,
  "object-fit": "cover" as const,
});

function Compare() {
  const [radius, setRadius] = createSignal(56);
  const [smoothing, setSmoothing] = createSignal(0.6);

  return (
    <section>
      <h2>Bandingkan sudutnya</h2>
      <div class="row">
        <label>
          Radius: {radius()} px
          <input
            max="80"
            min="0"
            onInput={(event) => setRadius(Number(event.currentTarget.value))}
            type="range"
            value={radius()}
          />
        </label>
        <label>
          Kehalusan: {Math.round(smoothing() * 100)}%
          <input
            max="1"
            min="0"
            onInput={(event) => setSmoothing(Number(event.currentTarget.value))}
            step="0.05"
            type="range"
            value={smoothing()}
          />
        </label>
      </div>
      <div class="shapes" style={{ "margin-top": "20px" }}>
        <figure>
          <div class="box" style={{ "border-radius": `${radius()}px` }} />
          <figcaption>border-radius biasa</figcaption>
        </figure>
        <figure>
          <Squircle
            class="box"
            cornerRadius={radius()}
            cornerSmoothing={smoothing()}
          />
          <figcaption>Squircle</figcaption>
        </figure>
        <figure>
          <div class="over">
            <div class="round" style={{ "border-radius": `${radius()}px` }} />
            <Squircle
              class="box"
              cornerRadius={radius()}
              cornerSmoothing={smoothing()}
            />
          </div>
          <figcaption>Ditumpuk: oranye adalah bagian yang dipotong squircle</figcaption>
        </figure>
      </div>
    </section>
  );
}

function Examples() {
  const [count, setCount] = createSignal(3);

  return (
    <>
      <section>
        <h2>Tombol, lencana, dan ikon</h2>
        <div class="row">
          <Squircle asChild class="primary" cornerRadius={12}>
            <button onClick={() => setCount((now) => now + 1)} type="button">
              Tambah notifikasi
            </button>
          </Squircle>
          <Squircle class="badge" cornerRadius={7}>
            {count()}
          </Squircle>
          <StaticSquircle
            asChild
            class="icon"
            cornerRadius={12}
            cornerSmoothing={0.6}
            height={44}
            style={sized(44, 44)}
            width={44}
          >
            <button aria-label="Kosongkan" onClick={() => setCount(0)} type="button">
              ×
            </button>
          </StaticSquircle>
          <For each={["Semen", "Paku", "Keramik"]}>
            {(tag) => (
              <StaticSquircle
                class="tag"
                cornerRadius={9}
                cornerSmoothing={0.6}
                height={30}
                style={sized(84, 30)}
                width={84}
              >
                {tag}
              </StaticSquircle>
            )}
          </For>
        </div>
      </section>
      <section>
        <h2>Gambar, avatar, dan ikon aplikasi</h2>
        <div class="row">
          <StaticSquircle
            asChild
            cornerRadius={36}
            cornerSmoothing={0.8}
            height={200}
            style={sized(300, 200)}
            width={300}
          >
            <img alt="Contoh pemandangan" src={picture("#7c3aed", "#f59e0b")} />
          </StaticSquircle>
          <For each={[96, 64, 40]}>
            {(size) => (
              <StaticSquircle
                asChild
                cornerRadius={Math.round(size * 0.25)}
                cornerSmoothing={0.6}
                height={size}
                style={sized(size, size)}
                width={size}
              >
                <img
                  alt={`Contoh ${size} piksel`}
                  src={picture("#0ea5e9", "#10b981")}
                />
              </StaticSquircle>
            )}
          </For>
        </div>
      </section>
      <section>
        <h2>Kartu</h2>
        <div class="grid">
          <Squircle class="card" cornerRadius={24}>
            <h3>Ukuran mengikuti isi</h3>
            <p>Bentuknya dihitung lagi setiap kali ukuran kartu berubah.</p>
          </Squircle>
          <div class="stretch">
            <Squircle cornerRadius={24}>
              Tarik sudut kanan bawah untuk mengubah lebarnya.
            </Squircle>
          </div>
        </div>
      </section>
    </>
  );
}

render(
  () => (
    <main>
      <h1>Squircle di Solid 2.0.4</h1>
      <p>Halaman contoh dari paket packages/squircle-solid. Ini bukan bagian dari aplikasi Tumaata.</p>
      <Compare />
      <Examples />
    </main>
  ),
  document.getElementById("app")!
);
