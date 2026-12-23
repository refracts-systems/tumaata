import { and, eq } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { approvalRequests, approvalRequestSteps } from "../../../../db/schema/approvals.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { AuthorizationServiceContract } from "../../authorization/mod.ts"
import { WithdrawApprovalInput } from "./contract.ts"
import {
  ApprovalAlreadyDecided,
  ApprovalRequestNotFound,
  ApprovalWithdrawalForbidden,
} from "./errors.ts"

/** Closes a pending request for its requester; the row stays, and no longer counts for its subject. */
export const makeWithdrawal = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
) =>
  Effect.fn("ApprovalService.withdraw")(function* (
    input: Schema.Codec.Encoded<typeof WithdrawApprovalInput>,
  ) {
    const { principal, tenantId, requestId } =
      yield* Schema.decodeUnknownEffect(WithdrawApprovalInput)(input)

    const requester = principal.userAccountId

    // No owner module stands in front of this command, so membership is checked here.
    const members = yield* authorization.listMembers({
      tenantId,
      status: "active",
      userAccountIds: [requester],
    })

    if (members.length === 0) {
      return yield* Effect.fail(new ApprovalWithdrawalForbidden({ tenantId, requestId }))
    }

    const now = new Date((yield* Clock.Clock).currentTimeMillisUnsafe())

    const isRequest = and(
      eq(approvalRequests.tenantId, tenantId),
      eq(approvalRequests.id, requestId),
    )

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* database.query(
          (db) => db.select().from(approvalRequests).where(isRequest).for("update"),
          "approvals.request.withdraw.lock",
        )

        if (row === undefined) {
          return yield* Effect.fail(new ApprovalRequestNotFound({ tenantId, requestId }))
        }

        if (row.requestedBy !== requester) {
          return yield* Effect.fail(new ApprovalWithdrawalForbidden({ tenantId, requestId }))
        }

        if (row.status !== "pending") {
          return yield* Effect.fail(
            new ApprovalAlreadyDecided({ tenantId, requestId, status: row.status }),
          )
        }

        yield* database.query(
          (db) =>
            db
              .update(approvalRequestSteps)
              .set({ status: "withdrawn" })
              .where(
                and(
                  eq(approvalRequestSteps.tenantId, tenantId),
                  eq(approvalRequestSteps.requestId, requestId),
                  eq(approvalRequestSteps.status, "pending"),
                ),
              ),
          "approvals.request.withdraw.steps",
        )

        const [withdrawn] = yield* database.query(
          (db) =>
            db
              .update(approvalRequests)
              .set({ status: "withdrawn", withdrawnAt: now })
              .where(isRequest)
              .returning(),
          "approvals.request.withdraw",
        )

        return withdrawn!
      }),
      "approvals.request.withdraw.atomic",
    )
  })
