# ADR-0291: Prove the Pure Money and Stock Decisions

- Status: Accepted
- Implementation: Implemented
- Implemented in: `2d6df9e8` (2026-12-31)
- Date: 2026-12-31
- Amends: ADR-0124 (what the domain packages are used for, and where they are installed)
- Compatible with: ADR-0091, ADR-0164
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `AGENTS.md`, `docs/operations/database-roles.md`, `docs/roadmap/alchemy-domain.md`,
  `erp/modules/billing/RULES.md`, `erp/modules/inventory/RULES.md`, `erp/modules/procurement/RULES.md`,
  `erp/modules/sales/RULES.md`, `erp/modules/tax/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The domain model: [`./0124-adopt-alchemy-domain-in-phases.md`](./0124-adopt-alchemy-domain-in-phases.md)
> - The roadmap: [`../roadmap/alchemy-domain.md`](../roadmap/alchemy-domain.md)
> - Verifying a model (external): <https://alchemy.run/domain/verifying-models>

## Context

ADR-0124 adopted the domain packages of Alchemy. All its phases are accepted, and the owner kept every
aggregate on the PostgreSQL tables. The models and their stories stay, and only tests load them.

A story or a unit test states an example. A mistake at a value that nobody thought of passes. The money
and stock rules are the ones where one such value costs the most.

Version `2.0.0-beta.88` of the package (2026-12-03) can prove a rule. It reads the TypeScript of a
decision, turns it into logic, and asks a solver for a state and an input that break the rule. When there
is none, the rule holds for all of them. It then runs the inputs that it picked through the real code, to
check that it read the code correctly. It needs Effect 4.2.

The production services already ask pure functions for these decisions (`settlement-decision.ts`,
`stock-rules.ts`, `order-lifecycle.ts`), so a proof can ask the same functions and no copy is needed.

## Decision

1. **A pure decision about money or stock has a proof when the prover can read it.** The proof is a small
   aggregate in `tests/<name>.proof.ts` that calls the production function and states what may never
   happen as invariants and transitions. It adds to the stories and PostgreSQL tests and replaces none.
2. **Every rule in a proof file must be proved.** A rule that only held in the sequences tried fails the
   test. `proveRules` in `framework/foundation/domain-proof/mod.ts` asks for all of them.
3. **Rules are locked.** Each proof has a lock file beside it. A rule that is removed or allows more fails.
   Only the owner decides to change one; nobody runs `UPDATE_VERIFY_LOCK=1` to make a test pass.
4. **The Alchemy packages are development dependencies.** `tests/architecture/production-bundles.test.ts`
   refuses an import of them in the seven production programs.
5. **Decisions across aggregates, event rewrites, and compaction are not adopted.** They serve aggregates
   that live in event streams, and ours stay in tables. Rules over several rows stay on one PostgreSQL
   transaction, as decided on 2026-11-24.
6. **Nothing here changes ADR-0164.** Deployment with the `alchemy` package is another use of it, and is not built.

### What is proved

| Rules | For every state and input |
| --- | --- |
| `BIL-SET-1` | The open amount is never negative; open and settled make the total; a settlement never raises the open amount; the posted total never changes. |
| `INV-STOCK-1`, `INV-STOCK-4`, `INV-COND-1`, `INV-COND-2` | No quantity is negative; reserved never exceeds on hand; inspection and blocked never exceed on hand; a change of condition moves no stock; a reservation takes only available stock; a reservation closes once and stays as it was closed. |
| `SAL-ORDER-1`, `SAL-ORDER-2`, `PRC-PO-1`, `PRC-PO-3` | An order is confirmed at most once, never goes back, and keeps its confirmation key. |
| `TAX-CALC-1` | Tax is never negative, and is the exact product rounded half up to the cent. |

### What is not proved

- **SQL.** The proof covers the decision and not the statement, lock, or constraint around it. The condition
  of a fulfilment is SQL in the store; the proof states it a second time and the PostgreSQL tests hold the
  two together. The release of a settlement is not in the proof.
- **Text.** The prover does not read how a decimal string becomes minor units. The tax function was split,
  so that the arithmetic is in `taxMinorOn` and the text around it is not. For the same reason the approval
  cover of a purchase order (`PRC-REL-1`) has tests and no proof.
- **Lists of any length.** The choice of a rate period (`TAX-RATE-1`) goes over a list, which the prover
  tries with a few items only.

## Alternatives Considered

- **Only property tests.** They try random values and stay useful for lists and text. They can miss the one
  value that breaks a rule.
- **Prove the existing models.** Most of them build a state with a schema constructor or look up a record by
  a key, and the prover reads neither. Rewriting them would change what the stories say.
- **Stay on beta.87.** It works, and cannot prove.

## Consequences

### Positive

- A wrong comparison in a money or stock decision fails with the shortest example that breaks the rule.
- A rule cannot be weakened without a visible change of its lock file.
- The beta packages are no longer listed as production dependencies.

### Negative

- The package is a beta, and an error of the prover can hide a mistake. The run against the real code and
  the other tests limit that.
- A proof reserves about 8.5 GB of memory on Windows while it runs. Two at once ended one process on a
  computer with 16 GB, so the Vitest project `proof` runs them one at a time and after the other tests.
- Changing a proven rule on purpose takes one more step.

## Validation

- Both pool tests of the cluster host passed on beta.88 with PostgreSQL 19.0 and Docker Swarm on 2026-12-31: of
  25 claims at once on each of 20 keys one wins, and a read that asks for a write waits for it or fails. The kernel of
  that machine has no IPVS, so the services used DNS round robin and host ports in place of Swarm's virtual addresses.
- The five proof tests prove 21 rules: in 16 seconds on Linux and 28 on Windows, one at a time.
- Eight mistakes were made on purpose, one at a time: seven in the production functions, such as settling
  one cent more than is open, and one in a rule. The proof tests failed for each of them.
- The host table has the column and the index that beta.88 looks for, and a role without `CREATE` can start
  on it and write to it.
