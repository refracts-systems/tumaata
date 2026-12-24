import { readFileSync } from "node:fs"
import * as tls from "node:tls"

import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

// Public test-only certificate and key; they are never used by a deployment.
const certificate = readFileSync(
  new URL(
    "../../framework/modules/integrations/tests/fixtures/smtp-test-cert.pem",
    import.meta.url,
  ),
  "utf8",
)

const privateKey = readFileSync(
  new URL("../../framework/modules/integrations/tests/fixtures/smtp-test-key.pem", import.meta.url),
  "utf8",
)

export const makeSmtpTestServer = Effect.gen(function* () {
  let mode: "accept" | "lost" | "stall" = "accept"
  let body = ""
  const commands: string[] = []
  /** Answers to a command, or to the message under ".", other than the usual one; null hangs up. */
  const replies = new Map<string, string | null>()
  const sockets = new Set<tls.TLSSocket>()
  const receivedMessage = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()

  const server = yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<tls.Server>((resolve, reject) => {
          const instance = tls.createServer({ cert: certificate, key: privateKey }, (socket) => {
            sockets.add(socket)
            socket.on("close", () => {
              sockets.delete(socket)
              disconnected.resolve()
            })
            socket.on("error", () => {})
            socket.setEncoding("utf8")
            socket.write("220 localhost ESMTP test\r\n")
            let buffer = ""
            let readingData = false

            const answerAsTold = (command: string) => {
              const told = [...replies].find(([prefix]) => command.startsWith(prefix))

              if (told === undefined) return false

              if (told[1] === null) socket.destroy()
              else socket.write(`${told[1]}\r\n`)

              return true
            }

            const endMessage = () => {
              readingData = false
              receivedMessage.resolve()

              if (answerAsTold(".")) return

              if (mode === "lost") socket.destroy()
              else if (mode === "accept") socket.write("250 queued\r\n")
            }

            const handleCommand = (line: string) => {
              commands.push(line)

              if (answerAsTold(line)) return

              if (line.startsWith("EHLO ")) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n")
              else if (line.startsWith("AUTH PLAIN ")) socket.write("235 authenticated\r\n")
              else if (line === "DATA") {
                readingData = true
                body = ""
                socket.write("354 end with dot\r\n")
              } else if (line === "QUIT") socket.end("221 bye\r\n")
              else socket.write("250 ok\r\n")
            }

            socket.on("data", (chunk: string) => {
              buffer += chunk
              let newline = buffer.indexOf("\r\n")

              while (newline !== -1) {
                const line = buffer.slice(0, newline)
                buffer = buffer.slice(newline + 2)

                if (readingData) {
                  if (line === ".") endMessage()
                  else body += `${line}\n`
                } else handleCommand(line)

                newline = buffer.indexOf("\r\n")
              }
            })
          })

          instance.once("error", reject)
          instance.listen(0, "127.0.0.1", () => resolve(instance))
        }),
    ),
    (instance) =>
      Effect.sync(() => {
        for (const socket of sockets) socket.destroy()
        instance.close()
      }),
  )

  const address = yield* Schema.decodeUnknownEffect(Schema.Struct({ port: Schema.Number }))(
    server.address(),
  )

  return {
    port: address.port,
    certificate,
    commands,
    replies,
    getBody: () => body,
    waitForMessage: Effect.promise(() => receivedMessage.promise),
    waitForDisconnect: Effect.promise(() => disconnected.promise),
    closeConnections: () => {
      for (const socket of sockets) socket.destroy()
    },
    acceptPending: () => {
      for (const socket of sockets) socket.write("250 queued\r\n")
    },
    setMode: (value: typeof mode) => {
      mode = value
    },
  }
})
