import solid from "@solidjs/vite-plugin"
import { defineConfig } from "vite"

export default defineConfig({ plugins: [solid()], server: { host: "127.0.0.1" } })
