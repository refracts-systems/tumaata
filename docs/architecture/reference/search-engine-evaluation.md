# Typesense and Meilisearch evaluation for Tumaata

> **Status:** Experimental evidence from 6 December 2026.
> PostgreSQL remains the system of record. [Search architecture](../search-architecture.md)

## Test setup

The same PostgreSQL 19rc1 fixture provided 50,000 synthetic records across 20 tenants. It included
documents, customers, invoices, purchase orders and processes. The JSON projection was 32.8 MB
before indexing. The document-content case used synthetic OCR-like text stored in a document's
body. The benchmark did not time OCR. The corpus is a controlled volume scenario. Production
corpus sizes and feedback from Tumaata users were unavailable.

The engines ran sequentially on the same Linux amd64 Docker host, which reported two CPUs and
7.76 GiB of RAM. The datastores used tmpfs because the host disk was full. Timings therefore
describe this local run rather than SSD, network, Cloudflare or production latency. Versions were
Typesense 30.2 and Meilisearch 1.56.1. Typesense used four server threads and Meilisearch used two
indexing threads. Both imported batches of 5,000. Typesense also indexed 40 customer references for
the JOIN. The search client warmed the query cases and then issued 2,800 requests per engine across
eight concurrent streams using the same 14-case mix. Each query requested up to ten IDs.

## Performance and resources

| Measurement | Typesense 30.2 | Meilisearch 1.56.1 |
| --- | ---: | ---: |
| Build from an empty index, including setup | 3.095 s | 7.572 s |
| Client-observed query latency p50 / p95 / p99 | 7.65 / 23.41 / 36.90 ms | 5.71 / 10.48 / 17.74 ms |
| Observed query throughput | 788 requests/s | 1,257 requests/s |
| Peak sampled container CPU during import | 180.80% | 197.87% |
| Peak sampled container CPU during query load | 262.55% | 163.46% |
| Peak resident memory of the engine process | 298 MiB | 385 MiB |
| Index filesystem usage after update drills | 85.6 MiB | 238.8 MiB |
| Commit-to-observed search lag p50 / p95 / p99 | 56 / 63 / 63 ms | 341 / 653 / 653 ms |

CPU is the raw Docker percentage with short sampling windows. It is distinct from elapsed time
or CPU-seconds. The memory figure is Linux process high-water RSS. The filesystem figure is allocated
space reported by `du`, including engine bookkeeping. Index files on tmpfs also consume host memory.
The lag sample has 13 observations per engine. It includes the 50 ms polling wait on each of 12
upserts, one replay after a simulated lost acknowledgement, task completion, and verification
queries. The deletion was polled immediately. The small sample gives the same p95 and p99.

## Relevance and features

Each query had one predetermined relevant record in its entity type. Rank 1 means that record was
first. A miss means it was absent from the first ten. Ranking used the configured field order and
vendor typo rules. The relevancy result applies to these fixtures and settings.

| Query case | Typesense | Meilisearch |
| --- | ---: | ---: |
| Clean document, customer, invoice, purchase order and process queries | 5/5 at rank 1 | 5/5 at rank 1 |
| Document body text | Rank 1 | Rank 1 |
| Document typo, `penerimaan gudnag` | Rank 1 | Rank 1 |
| Customer typo, `Cahya Nusantara` | Rank 1 | Rank 1 |
| Invoice customer typo, `Cahaya Nusntara` | Rank 1 | Rank 1 |
| Purchase order typo, `ordr kardus` | Rank 1 | Miss |
| Process typo, `retur pmasok` | Rank 1 | Rank 1 |

For the document and invoice scenarios, the results matched PostgreSQL for compound tenant, type,
status, date and amount conditions, the first ten records sorted by date and priority, and status
facets. The document query returned facet counts of 120 approved and 104 archived. The invoice
query returned 109 approved and 92 archived. The document branch of the compound filter permits
documents regardless of amount.

The customer-tier JOIN initially found 251 gold-tier invoices, matching both denormalized
projections. After the referenced customer changed to silver, one Typesense reference update took
the JOIN count to zero. The unchanged denormalized field still returned 251. The tested Meilisearch
path applied 1,254 updated projection records across entity types and then returned zero. The
Typesense JOIN averaged 3.58 ms over 100 sequential requests for that filter. This demonstrates
the effect of updating a shared customer attribute. The JOIN path requires a reference collection
and correctly ordered indexing. [Typesense JOIN documentation](https://typesense.org/docs/30.2/api/joins.html)

## Integration and operations

- The trial used a common `SearchBackend` interface and two HTTP adapters in
  [framework/platform](../../../framework/platform/search-evaluation/backends.ts). Both take the same
  PostgreSQL projection. No production composition, dependencies, or database migrations were
  added.
- Typesense accepts schema configuration and returns an outcome per record in its bulk import
  response. The adapter had to check all outcomes. Meilisearch requires index and settings
  changes, then returns a task ID for writes. The adapter waited for successful task completion
  before advancing its checkpoint. Those were distinct integration steps. Implementation time
  was not measured separately.
- The test wrote source rows and outbox entries in one PostgreSQL transaction. Both engines
  exposed each indexed update, recovered one replay after simulated acknowledgement loss, and
  reflected deletion. After access was revoked and before deletion reached the indexes,
  PostgreSQL revalidation suppressed a stale candidate on both paths. The cross-tenant fixture
  also confirmed that the tenant predicate returned only the requested tenant's copy.
- The benchmark rebuilt both indexes after a restart with empty tmpfs. It did not exercise
  persistent-volume restart, sustained outbox backlog, concurrent producers, backup/restore
  or live maintenance. The polling cursor was in memory for this test. A product integration
  would need persisted progress and current authorization through the owning domain.
- The Tumaata repository uses Apache 2.0. The Typesense server uses GPLv3. The Meilisearch v1.56.1
  release labels Community code MIT and Enterprise code BUSL-1.1. The tested HTTP paths used
  Community features. Bundled dependency licenses and redistribution were outside this test.
  [Tumaata license](../../../LICENSE) · [Typesense 30.2 license](https://github.com/typesense/typesense/blob/v30.2/LICENSE.txt) · [Meilisearch v1.56.1 license](https://github.com/meilisearch/meilisearch/blob/v1.56.1/LICENSE)

## Reproduce

Use disposable PostgreSQL 19.0, Typesense 30.2 and Meilisearch 1.56.1 instances. The measurements
above describe the original run. The script resets the benchmark indexes `tumaata_eval` and
`tumaata_eval_customers`. Set `SEARCH_EVAL_PG`,
`SEARCH_EVAL_TYPESENSE`, `SEARCH_EVAL_MEILI` and the shared fixture key `SEARCH_EVAL_KEY`, then run
`pnpm exec tsx tooling/search-evaluation/benchmark.ts` from the repository root. The
[benchmark](../../../tooling/search-evaluation/benchmark.ts) prints phase timestamps and results.
Capture `docker stats` during each phase, engine peak RSS from Linux process status, and index
space from `du` after the final drill.
