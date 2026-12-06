import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import postgres from "postgres"

import {
  cutoff,
  meilisearch,
  typesense,
  type SearchBackend,
  type SearchQuery,
  type SearchRecord,
} from "../../framework/platform/search-evaluation/backends.ts"

const settings = (name: string) => {
  const value = process.env[name]

  if (!value) throw new Error(`Set ${name} to a disposable benchmark service`)

  return value
}

const database = postgres(settings("SEARCH_EVAL_PG"), { max: 1 })
const key = settings("SEARCH_EVAL_KEY")
const ts = typesense(settings("SEARCH_EVAL_TYPESENSE"), key)
const ms = meilisearch(settings("SEARCH_EVAL_MEILI"), key)
const tenant = "tenant1"
const kinds = ["document", "customer", "invoice", "purchase_order", "process"]

const labels = [
  ["document", "SOP Penerimaan Gudang", "Receiving Pallets", "formulir pemeriksaan segel"],
  ["customer", "Cahaya Nusantara", "CUST47021", "distributor grosir"],
  ["invoice", "Invoice Cahaya Nusantara", "INV58021", "billing March"],
  ["purchase_order", "Purchase Order Kardus", "PO69021", "bulk carton order"],
  ["process", "Proses Retur Pemasok", "PROC42021", "supplier return workflow"],
] as const

const make = (
  id: string,
  kind: string,
  title: string,
  number: string,
  content: string,
  tenantId = tenant,
): SearchRecord => ({
  id,
  tenant_id: tenantId,
  entity_type: kind,
  title,
  number,
  content,
  customer_name: "Cahaya Nusantara",
  customer_id: `${tenantId}_a`,
  customer_tier: "gold",
  status: "approved",
  created_at: 1_745_000_000,
  amount: 220,
  priority: 10,
})

const expected = labels.flatMap(([kind, title, number, content]) => [
  make(`gold_${kind}`, kind, title, number, content),
  make(`other_${kind}`, kind, title, number, content, "tenant2"),
])

const normal = [
  "penerimaan gudang",
  "Cahaya Nusantara",
  "INV58021",
  "PO69021",
  "proses retur pemasok",
]

const typo = [
  "penerimaan gudnag",
  "Cahya Nusantara",
  "Cahaya Nusntara",
  "ordr kardus",
  "retur pmasok",
]

const query = (text: string, kind?: string): SearchQuery => ({ text, kind, tenant })
const typed = (text: string, i: number) => query(text, kinds[i])
const filtered = { ...query("", "document"), filtered: true, latest: true }
const filteredInvoice = { ...filtered, kind: "invoice" }
const tierQuery = { ...query("", "invoice"), tier: "gold" }
const corpusSize = 50_000

const percentile = (sorted: readonly number[], n: number) =>
  Number(sorted[Math.ceil(sorted.length * n) - 1]!.toFixed(2))

const latency = (ms: number[]) => {
  ms.sort((a, b) => a - b)

  return {
    n: ms.length,
    p50: percentile(ms, 0.5),
    p95: percentile(ms, 0.95),
    p99: percentile(ms, 0.99),
  }
}

const fromDb = async () =>
  (await database<{ data: SearchRecord }[]>`select data from evaluation_rows order by id`).map(
    ({ data }) => data,
  )

const seed = async () => {
  await database`create temporary table evaluation_rows(id text primary key, data jsonb not null, visible boolean not null default true)`
  await database`create temporary table evaluation_outbox(seq bigint generated always as identity, id text, action text, committed_at timestamptz default clock_timestamp())`

  for (const row of expected)
    await database`insert into evaluation_rows (id, data) values (${row.id}, ${database.json(row)})`
  await database`
    insert into evaluation_rows (id, data)
    select 'row_' || g, jsonb_build_object(
      'id', 'row_' || g,
      'tenant_id', 'tenant' || (g % 20 + 1),
      'entity_type', (${kinds}::text[])[(g / 20) % 5 + 1],
      'title', (array['Warehouse receipt', 'Customer statement', 'Invoice delivery', 'Purchase order', 'Approval process'])[(g / 20) % 5 + 1] || ' ' || g,
      'content', repeat((array['Receiving warehouse pallet inspection ', 'Sales warehouse export shipment ', 'Document archives and signatures ', 'Purchase order delivery quantity ', 'Review workflow approval status '])[g % 5 + 1] || md5(g::text) || ' ', case when (g / 20) % 5 = 0 then 20 else 2 end),
      'number', 'REF' || g,
      'customer_name', 'Customer ' || (g % 2400),
      'customer_id', 'tenant' || (g % 20 + 1) || case when ((g / 100) % 2) = 0 then '_a' else '_b' end,
      'customer_tier', case when ((g / 100) % 2) = 0 then 'gold' else 'silver' end,
      'status', (array['draft', 'review', 'approved', 'archived'])[(g / 31) % 4 + 1],
      'created_at', 1734000000 + g * 480,
      'amount', g % 1000,
      'priority', g % 11
    )
    from generate_series(1, ${corpusSize - expected.length}::integer) g
  `
}

const measure = async (backend: SearchBackend) => {
  const cases = [
    ...normal.map(typed),
    ...typo.map(typed),
    query("formulir pemeriksaan segel", "document"),
    filtered,
    filteredInvoice,
    tierQuery,
  ]

  for (const search of cases) await backend.search(search)
  console.log("LOAD START", backend.name, new Date().toISOString())
  const start = performance.now()

  const data = await Promise.all(
    Array.from({ length: 8 }, async (_, stream) => {
      const samples: number[] = []

      for (let i = 0; i < 350; i++) {
        const t = performance.now()
        await backend.search(cases[(i + stream) % cases.length]!)
        samples.push(performance.now() - t)
      }

      return samples
    }),
  )

  const elapsed = performance.now() - start
  const samples = data.flat()
  console.log("LOAD END", backend.name, new Date().toISOString())

  return { ...latency(samples), qps: Math.round(samples.length / (elapsed / 1000)) }
}

const rank = async (backend: SearchBackend, terms: string[]) =>
  await Promise.all(
    terms.map(
      async (text, i) => (await backend.search(typed(text, i))).ids.indexOf(`gold_${kinds[i]}`) + 1,
    ),
  )

const pgFilters = async (kind: string) =>
  await database<{ id: string; status: string }[]>`
  select id, data->>'status' as status from evaluation_rows
    where data->>'tenant_id' = ${tenant} and data->>'entity_type' = ${kind}
    and data->>'status' in ('approved', 'archived') and (data->>'created_at')::integer >= ${cutoff}
    and ((data->>'amount')::integer >= 100 or data->>'entity_type' = 'document')
  order by (data->>'created_at')::integer desc, (data->>'priority')::integer desc
`

const poll = async (backend: SearchBackend, checkpoint: number, afterWrite?: () => void) => {
  const [event] = await database<{ seq: number; id: string; action: string; committed_at: Date }[]>`
    select seq::integer, id, action, committed_at from evaluation_outbox where seq > ${checkpoint} order by seq limit 1
  `

  if (!event) return checkpoint
  let status: string | undefined

  if (event.action === "delete") await backend.remove(event.id)
  else {
    const [row] = await database<
      { data: SearchRecord }[]
    >`select data from evaluation_rows where id = ${event.id}`

    assert.ok(row)
    await backend.upsert([row.data])
    status = row.data.status
  }

  afterWrite?.()
  const result = await backend.search({ ...query("Lagfocus", "document"), status })
  assert.equal(result.ids.includes(event.id), event.action !== "delete")
  syncSamples.push(Date.now() - event.committed_at.getTime())

  return event.seq
}

const syncSamples: number[] = []

const drill = async (backend: SearchBackend) => {
  await database`truncate evaluation_outbox restart identity`
  syncSamples.length = 0
  let checkpoint = 0
  const row = make("test_sync", "document", "Lagfocus New", "", "revision")

  for (let i = 0; i < 12; i++) {
    await database.begin(async (tx) => {
      const next = { ...row, status: `sync_revision_${i}` }
      await tx`insert into evaluation_rows (id, data) values (${row.id}, ${database.json(next)}) on conflict(id) do update set data = excluded.data`
      await tx`insert into evaluation_outbox (id, action) values (${row.id}, 'upsert')`
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    if (i === 0) {
      const lost = new Error("simulated loss of acknowledgement")
      await assert.rejects(
        poll(backend, checkpoint, () => {
          throw lost
        }),
        lost,
      )
    }

    checkpoint = await poll(backend, checkpoint)
  }

  await database.begin(async (tx) => {
    await tx`update evaluation_rows set visible = false where id = ${row.id}`
    await tx`insert into evaluation_outbox(id, action) values (${row.id}, 'delete')`
  })
  const stale = await backend.search(query("Lagfocus", "document"))
  assert.ok(stale.ids.includes(row.id))

  const visible =
    await database`select id from evaluation_rows where id = any(${stale.ids}::text[]) and visible and data->>'tenant_id' = ${tenant}`

  assert.deepEqual([...visible], [])
  await poll(backend, checkpoint)
  await database`delete from evaluation_rows where id = ${row.id}`

  return latency(syncSamples)
}

try {
  const [server] = await database<
    { version: string }[]
  >`select current_setting('server_version') as version`

  await seed()
  const source = await fromDb()
  console.log(
    "CORPUS",
    JSON.stringify({
      postgres: server?.version,
      rows: source.length,
      payloadBytes: Buffer.byteLength(JSON.stringify(source)),
    }),
  )

  const references = Array.from({ length: 20 }, (_, i) =>
    ["a", "b"].map((suffix) => ({
      id: `tenant${i + 1}_${suffix}`,
      tenant_id: `tenant${i + 1}`,
      tier: suffix === "a" ? "gold" : "silver",
    })),
  ).flat()

  for (const backend of [ts, ms]) {
    console.log("INDEX START", backend.name, new Date().toISOString())
    const t = performance.now()
    await backend.reset()

    if (backend === ts) await ts.seedCustomers(references)

    for (let i = 0; i < source.length; i += 5000) await backend.upsert(source.slice(i, i + 5000))
    const indexMs = Math.round(performance.now() - t)
    console.log("INDEX END", backend.name, new Date().toISOString())
    const normalRank = await rank(backend, normal)
    const typoRank = await rank(backend, typo)
    const contentIds = (await backend.search(query("formulir pemeriksaan segel", "document"))).ids

    const otherTenant = await backend.search({
      ...query(normal[0]!, "document"),
      tenant: "tenant2",
    })

    assert.ok(otherTenant.ids.includes("other_document"))
    assert.ok(!otherTenant.ids.includes("gold_document"))
    const filtering = []

    for (const filter of [filtered, filteredInvoice]) {
      const result = await backend.search(filter)
      const truth = await pgFilters(filter.kind!)

      const facets: Record<string, number> = {}

      for (const { status } of truth) facets[status] = (facets[status] ?? 0) + 1

      assert.deepEqual(result.facets, facets)
      assert.deepEqual(
        result.ids,
        truth.slice(0, 10).map(({ id }) => id),
      )
      filtering.push({ kind: filter.kind, facets })
    }

    const tierCount = (await backend.search(tierQuery)).count
    const perf = await measure(backend)
    const sync = await drill(backend)
    console.log(
      "RESULT",
      JSON.stringify({
        engine: backend.name,
        indexMs,
        normalRank,
        typoRank,
        contentRank: contentIds.indexOf("gold_document") + 1,
        filtering,
        tierCount,
        perf,
        sync,
      }),
    )
  }

  const joined = await ts.searchJoin(tierQuery)
  const flat = await ts.search(tierQuery)
  assert.equal(joined.count, flat.count)
  assert.equal((await ms.search(tierQuery)).count, flat.count)
  const before = performance.now()

  for (let i = 0; i < 100; i++) await ts.searchJoin(tierQuery)
  const joinMs = (performance.now() - before) / 100

  const changed = await database<{ data: SearchRecord }[]>`
    update evaluation_rows set data = jsonb_set(data, '{customer_tier}', '"silver"'::jsonb)
    where data->>'customer_id' = 'tenant1_a' returning data
  `

  await ts.seedCustomers([{ id: "tenant1_a", tenant_id: "tenant1", tier: "silver" }])
  assert.equal((await ts.searchJoin(tierQuery)).count, 0)
  assert.equal((await ts.search(tierQuery)).count, flat.count)
  assert.ok(flat.count > 0)
  assert.equal((await ms.search(tierQuery)).count, flat.count)
  await ms.upsert(changed.map(({ data }) => data))
  assert.equal((await ms.search(tierQuery)).count, 0)
  console.log(
    "JOIN",
    JSON.stringify({
      matchingBefore: joined.count,
      matchingAfterReferenceUpdate: 0,
      flatStillMatching: flat.count,
      meilisearchProjectionUpdates: changed.length,
      meanMs: Number(joinMs.toFixed(2)),
    }),
  )
} finally {
  await database.end()
}
