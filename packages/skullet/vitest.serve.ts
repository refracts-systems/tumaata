import type { BrowserCommand } from "vitest/node"
import { createViteServer } from "vitest/node"

declare module "vitest/browser" {
  interface BrowserCommands {
    serve: (path: string, page?: string) => Promise<string | string[]>
  }
}

/** HTML as a server renders it, with no `window` in sight. From upstream's `vitest.config.mts`. */
export const serve: BrowserCommand<[path: string, page?: string]> = async (
  { project },
  path,
  name,
) => {
  const server = await createViteServer({
    root: project.config.root,
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  })

  try {
    const page = await server.ssrLoadModule(path)

    return await page.serve(name)
  } finally {
    await server.close()
  }
}
