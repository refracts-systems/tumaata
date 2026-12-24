import * as Schema from "effect/Schema"

import { Uuid } from "../../../../framework/foundation/mod.ts"

/** Somebody set this target after it was read; nothing is saved until it is read again. */
export class KpiTargetVersionConflict extends Schema.TaggedError<KpiTargetVersionConflict>()(
  "KpiTargetVersionConflict",
  { tenantId: Uuid, kpi: Schema.String, expectedVersion: Schema.Int },
) {}
