import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { migrationSteps } from "../../../../tests/support/migration-steps.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]

// ADR-0174: a withdrawn request leaves room for one that counts; existing requests stay as they are.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps existing requests, and one request that counts per subject",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "withdraw_approval_request")
        yield* before

        yield* run(`
          insert into auth.tenants (id, slug)
          values ('018f3000-0000-7000-8000-000000000001', 'setuju');
          insert into approvals.approval_requests
            (tenant_id, subject_type, subject_id, amount, reason, status, requested_by, decided_by,
              decided_at)
          select '018f3000-0000-7000-8000-000000000001', 'procurement.purchase_order',
            subject::uuid, 10, 'order', status::approvals.approval_status, 'buyer', decider,
            case when decider is not null then now() end
          from (values
            ('018f3000-0000-7000-8000-000000000002', 'pending', null),
            ('018f3000-0000-7000-8000-000000000003', 'approved', 'boss'),
            ('018f3000-0000-7000-8000-000000000004', 'rejected', 'boss')
          ) as saved (subject, status, decider)`)

        yield* fromHere

        const statuses = yield* run(
          `select status::text as status, withdrawn_at from approvals.approval_requests
            order by subject_id`,
        )

        assert.deepStrictEqual(
          statuses.map((row) => [row["status"], row["withdrawn_at"]]),
          [
            ["pending", null],
            ["approved", null],
            ["rejected", null],
          ],
        )

        const copyPending = `
          insert into approvals.approval_requests
            (tenant_id, subject_type, subject_id, amount, reason, requested_by)
          select tenant_id, subject_type, subject_id, amount, reason, requested_by
          from approvals.approval_requests
          where subject_id = '018f3000-0000-7000-8000-000000000002'`

        const refused = (statement: string) =>
          Effect.tryPromise({
            try: () => client.unsafe(statement),
            catch: postgresConstraint,
          }).pipe(Effect.flip)

        assert.strictEqual(yield* refused(copyPending), "approval_requests_subject_key")
        assert.strictEqual(
          yield* refused(
            `update approvals.approval_requests set status = 'withdrawn' where status = 'pending'`,
          ),
          "approval_requests_withdrawn_check",
        )

        yield* run(`update approvals.approval_requests
          set status = 'withdrawn', withdrawn_at = now() where status = 'pending'`)
        yield* run(copyPending)
      }),
    ),
)
