# ADR-0167: Select Search by Deployment Model

- Status: Accepted
- Date: 2026-12-06
- Implementation: Partial
- Implemented in: `e0df5d24` (2026-12-06), `d404b405` (2026-12-24)
- Amends: None
- Compatible with: ADR-0027, ADR-0091, ADR-0164, ADR-0166
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0306 (Typesense is the default of a self-hosted deployment)
- Changes: `docs/architecture/search-architecture.md`, `docs/deployment/README.md`

## Context

Tumaata has three operating models. Customers can run Docker themselves, run the application in
their Cloudflare account, or subscribe to a service operated by Tumaata. The managed offering
uses the Docker target from ADR-0164. Searching for an invoice by number and discovering an
unfamiliar record by name or document text serve different tasks.

In the synthetic comparison, Meilisearch returned the query mix faster. Typesense made index
updates visible sooner, matched one additional typo case, and supported a customer-tier JOIN
without rewriting each related projection record. The run used local containers and synthetic
data. [Search engine evaluation](../architecture/reference/search-engine-evaluation.md)

## Decision

- Use PostgreSQL for authoritative lookups, structured filtering, and access checks in every model.
  Start document discovery with PostgreSQL full-text search over eligible titles and extracted text.
- Select Typesense as the optional external search provider for self-hosted Docker and the
  Tumaata-managed Docker offering. Activate it only after a measured user need and the search
  production gates justify operating a separate index.
- Use PostgreSQL search through Hyperdrive for the initial Cloudflare Workers target. Native BM25
  extensions can be considered when an exact release supports PostgreSQL 19 and passes the
  extension gates on the deployment's database host.

## Alternatives considered

- **Offer an external search service on every deployment.** It gives customers the same index
  behavior everywhere and adds a service, synchronization, and recovery to the Workers baseline.
- **Select Meilisearch for Docker.** It returned the benchmark queries sooner. The Typesense
  update visibility and customer-tier JOIN better suit the cross-domain discovery workload
  selected for an optional provider.
- **Make a PostgreSQL BM25 extension mandatory.** It packages ranked search inside PostgreSQL
  and makes the database installation and upgrade path depend on the extension. Built-in text
  search gives the first document workflow a portable baseline.

## Consequences and validation

The Docker service owner is responsible for Typesense recovery when enabled. A deployment that
redistributes a Typesense image must review its GPLv3 obligations for that build. Local synthetic
results support evaluation. Production activation still requires representative relevance and
latency tests, authorization and revocation checks, and projection replay and recovery.
[Typesense server license](https://github.com/typesense/typesense/blob/v30.2/LICENSE.txt) ·
[Search production gates](../architecture/search-architecture.md#production-adoption-gates)

Hyperdrive is the selected PostgreSQL connection path for Workers. The published compatibility table
lists known PostgreSQL versions through 18.x at the time of this decision. Verify the actual
PostgreSQL 19 connection and transaction behavior as part of the Workers release gates.
[Hyperdrive database support](https://developers.cloudflare.com/hyperdrive/reference/supported-databases-and-features/)

## Implementation status

Compared with the code on 2026-12-25.

- [x] A benchmark of search providers, and search by name in PostgreSQL
- [ ] Full-text search in documents: there is no module for internal documents yet (ADR-0166)
- [ ] Typesense: waits for a measured need
