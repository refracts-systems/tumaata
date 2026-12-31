import { fork } from "node:child_process"
import { resolve } from "node:path"

import { makeIsolatedInvoiceEvaluationRenderer } from "../../erp/runtime/worker/invoice-render-isolated.ts"

/** Linux-only disposable-database rehearsal; this is not a production sandbox profile. */
export const makeInvoiceBubblewrapEvaluationRenderer = (
  limitResources = false,
  onSpawn?: () => void,
) => {
  if (process.platform !== "linux") throw new TypeError("bubblewrap rehearsal requires Linux")

  const root = process.cwd()
  const child = resolve(root, "erp/runtime/worker/invoice-render-child.ts")

  const files = [
    "framework",
    "db",
    "node_modules",
    "package.json",
    "tsconfig.json",
    "erp/runtime/worker/invoice-render-child.ts",
    "erp/runtime/worker/invoice-render-child-protocol.ts",
  ]

  const mounts = files.flatMap((file) => {
    const absolute = resolve(root, file)

    return ["--ro-bind", absolute, absolute]
  })

  const esbuild = process.env["ESBUILD_BINARY_PATH"]

  const esbuildOptions =
    esbuild === undefined
      ? []
      : [
          "--ro-bind",
          esbuild,
          "/runtime/esbuild",
          "--setenv",
          "ESBUILD_BINARY_PATH",
          "/runtime/esbuild",
        ]

  const sandboxExecutable = "/usr/bin/bwrap"

  const scopeArgs = limitResources
    ? [
        "--user",
        "--scope",
        "--quiet",
        "--property=CPUQuota=100%",
        "--property=MemoryMax=512M",
        "--property=MemorySwapMax=0",
        "--property=TasksMax=64",
        "--",
        sandboxExecutable,
      ]
    : []

  const spawn = () => {
    const childProcess = fork(child, [], {
      execPath: limitResources ? "/usr/bin/systemd-run" : sandboxExecutable,
      execArgv: [
        ...scopeArgs,
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--ro-bind",
        "/usr",
        "/usr",
        "--ro-bind",
        "/lib",
        "/lib",
        "--ro-bind",
        "/lib64",
        "/lib64",
        "--tmpfs",
        "/tmp",
        ...mounts,
        "--ro-bind",
        process.execPath,
        "/runtime/node",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--clearenv",
        ...esbuildOptions,
        "--setenv",
        "NODE_CHANNEL_FD",
        "3",
        "--setenv",
        "NODE_CHANNEL_SERIALIZATION_MODE",
        "advanced",
        "--setenv",
        "PATH",
        "/usr/bin:/bin",
        "--chdir",
        root,
        "/runtime/node",
        "--max-old-space-size=384",
        "--import",
        "tsx",
      ],
      env: {
        PATH: "/usr/bin:/bin",
        XDG_RUNTIME_DIR: process.env["XDG_RUNTIME_DIR"],
        DBUS_SESSION_BUS_ADDRESS: process.env["DBUS_SESSION_BUS_ADDRESS"],
      },
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    })

    if (onSpawn !== undefined) childProcess.once("spawn", onSpawn)

    return childProcess
  }

  return makeIsolatedInvoiceEvaluationRenderer(90_000, spawn)
}
