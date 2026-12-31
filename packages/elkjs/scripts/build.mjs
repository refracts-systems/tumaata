// Builds lib/elk.mjs from src/. The options are those of upstream's scripts/build.cjs for the same file.
import { writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url))

const notice =
  "/*! elkjs, the JavaScript rewrite by Steve Ruiz of the Eclipse Layout Kernel. EPL-2.0 OR GPL-3.0-or-later. Source: https://github.com/steveruizok/elkjs */\n"

export const bundle = async () => {
  const result = await build({
    entryPoints: [path("src/js/main-node.js")],
    bundle: true,
    platform: "neutral",
    mainFields: ["main", "module"],
    target: ["es2020"],
    loader: { ".json": "text" },
    legalComments: "none",
    format: "iife",
    globalName: "__ELK_EXPORT__",
    minify: true,
    write: false,
    plugins: [
      {
        name: "inline-worker",
        setup: ({ onResolve }) =>
          onResolve({ filter: /^\.\/elk-worker\.min\.js$/ }, () => ({ path: path("src/js/engine/worker.js") })),
      },
    ],
  })

  return `${notice}${result.outputFiles[0].text}\nexport default (__ELK_EXPORT__&&__ELK_EXPORT__.default)||__ELK_EXPORT__;\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await writeFile(path("lib/elk.mjs"), await bundle())
