import { readFileSync } from "node:fs"
import { createRequire } from "node:module"

import { fontFiles, startDocumentEngine } from "../mod.ts"

const require = createRequire(import.meta.url)

/** The committed engine with every font a template can use. */
export const startTestEngine = async () => {
  const engine = await startDocumentEngine(
    new Uint8Array(readFileSync(new URL("../engine.wasm.gz", import.meta.url))),
  )

  for (const file of Object.values(fontFiles).flat()) {
    if (!engine.addFont(readFileSync(require.resolve(`@expo-google-fonts/${file}`)))) {
      throw new Error(`${file} is not a font`)
    }
  }

  return engine
}
