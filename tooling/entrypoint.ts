import { argv, env, exit } from "node:process"
import { pathToFileURL } from "node:url"

/** Node equivalent of Deno's `import.meta.main` entrypoint check. */
export const isMain = (moduleUrl: string): boolean =>
  argv[1] !== undefined && moduleUrl === pathToFileURL(argv[1]).href

/** The address of the database for a program that cannot start without one. */
export const requiredDatabaseUrl = (): string => {
  const url = env["DATABASE_URL"]

  if (url === undefined || url.trim() === "") {
    console.error("DATABASE_URL is required")
    exit(1)
  }

  return url
}
