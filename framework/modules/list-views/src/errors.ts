import * as Schema from "effect/Schema"

/** No installed module has a list with that name. */
export class ListNotFound extends Schema.TaggedError<ListNotFound>()("ListNotFound", {
  list: Schema.String,
}) {}

/** There is no such view, or it is somebody else's. */
export class ListViewNotFound extends Schema.TaggedError<ListViewNotFound>()("ListViewNotFound", {
  tenantId: Schema.String,
  viewId: Schema.String,
}) {}

/** The person, or the company, already has a view of this list with that name. */
export class ListViewNameTaken extends Schema.TaggedError<ListViewNameTaken>()(
  "ListViewNameTaken",
  { tenantId: Schema.String, name: Schema.String },
) {}

export class TooManyListViews extends Schema.TaggedError<TooManyListViews>()("TooManyListViews", {
  tenantId: Schema.String,
  maximum: Schema.Int,
}) {}
