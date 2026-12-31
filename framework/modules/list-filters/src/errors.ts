import * as Schema from "effect/Schema"

/** A condition that the list does not have for this reader; it names what is allowed instead. */
export class ListConditionRefused extends Schema.TaggedError<ListConditionRefused>()(
  "ListConditionRefused",
  {
    tenantId: Schema.String,
    field: Schema.String,
    wrong: Schema.Literals(["field", "operator", "value"]),
    allowed: Schema.Array(Schema.String),
  },
) {}
