import { and, asc, eq, isNull } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { applicationCapabilities, applications } from "../../../../db/schema/authorization.ts"
import { Database, DatabaseFailure } from "../../../foundation/mod.ts"
import type { EventCatalogEntry, ObjectType } from "../../module/mod.ts"
import { isOfferedToApplications } from "./application-capabilities.ts"
import { ApplicationManifest } from "./application-contract.ts"
import { Capability } from "./contract.ts"

/** An event that an application can ask for, under the name that its manifest uses. */
export interface ApplicationEvent {
  readonly name: string
  readonly object: string
  readonly read: Capability
}

export const eventName = ({ id, version }: { readonly id: string; readonly version: number }) =>
  `${id}@${version}`

/** What of the released events applications may be told of (ADR-0312). */
export const applicationEventsOf = (
  released: ReadonlyArray<EventCatalogEntry>,
  objects: ReadonlyArray<ObjectType>,
): ReadonlyArray<ApplicationEvent> =>
  released.flatMap((entry) => {
    if (entry.toApplications === undefined) return []
    const { aggregateType: object } = entry
    const read = objects.find(({ type }) => type === object)?.read

    // A module that offers an event behind a right that no application can have has made a mistake.
    if (!Schema.is(Capability)(read) || !isOfferedToApplications(read)) {
      throw new Error(`${entry.id} is for applications, but none can read ${object}`)
    }

    return [{ name: eventName(entry), object, read }]
  })

/**
 * The events of the installed modules, and whether this deployment sends them. Without a key to sign with
 * it does not, and then no manifest that listens is taken.
 */
export const ApplicationEvents = Context.Service<{
  readonly offered: ReadonlyArray<ApplicationEvent>
  readonly sending: boolean
}>("tumaata/ApplicationEvents")

type Told = {
  readonly tenantId: string
  readonly event: string
  /** Null when the event does not say; an application that is limited is then not told. */
  readonly legalEntityId: string | null
}

const makeApplicationListeners = Effect.gen(function* () {
  const database = yield* Database
  const { offered } = yield* ApplicationEvents
  const reads = new Map(offered.map(({ name, read }) => [name, read]))

  /**
   * The installed applications that asked for an event and may read what it is about, each with the address
   * it is sent to. Asked again before each attempt, so that a removal also ends what still waits.
   */
  const listening = Effect.fn("ApplicationListeners.listening")(function* (
    { tenantId, event, legalEntityId }: Told,
    applicationId?: string,
  ) {
    const read = reads.get(event)

    if (read === undefined) return []

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: applications.id,
            manifest: applications.manifest,
            place: applicationCapabilities.legalEntityId,
          })
          .from(applications)
          .innerJoin(
            applicationCapabilities,
            and(
              eq(applicationCapabilities.tenantId, applications.tenantId),
              eq(applicationCapabilities.applicationId, applications.id),
              eq(applicationCapabilities.capability, read),
            ),
          )
          .where(
            and(
              eq(applications.tenantId, tenantId),
              isNull(applications.removedAt),
              applicationId === undefined ? undefined : eq(applications.id, applicationId),
            ),
          )
          .orderBy(asc(applications.id)),
      "authorization.application.listening",
    )

    const reached = rows.filter(({ place }) => place === null || place === legalEntityId)

    const found = yield* Effect.forEach(reached, ({ id, manifest }) =>
      Schema.decodeUnknownEffect(ApplicationManifest)(manifest).pipe(
        Effect.map(({ listens = [], deliverTo }) =>
          deliverTo !== undefined && listens.includes(event)
            ? [{ applicationId: id, deliverTo }]
            : [],
        ),
        Effect.mapError(
          (cause) =>
            new DatabaseFailure({ operation: "authorization.application.listening", cause }),
        ),
      ),
    )

    return found.flat()
  })

  return { offered, listening }
})

export type ApplicationListeners = Effect.Success<typeof makeApplicationListeners>

export const ApplicationListeners = Context.Service<ApplicationListeners>(
  "tumaata/ApplicationListeners",
)

export const ApplicationListenersLive = Layer.effect(ApplicationListeners, makeApplicationListeners)
