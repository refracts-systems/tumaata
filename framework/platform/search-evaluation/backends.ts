// Benchmark adapters for the PostgreSQL-first search evaluation.
export type SearchRecord = {
  id: string
  tenant_id: string
  entity_type: string
  title: string
  content: string
  number: string
  customer_name: string
  customer_id: string
  customer_tier: string
  status: string
  created_at: number
  amount: number
  priority: number
}

export type SearchQuery = {
  text: string
  tenant: string
  kind?: string
  status?: string
  filtered?: boolean
  latest?: boolean
  tier?: string
}

type Result = { ids: string[]; count: number; facets: Record<string, number> }

export interface SearchBackend {
  readonly name: string
  reset(): Promise<void>
  upsert(records: readonly SearchRecord[]): Promise<void>
  remove(id: string): Promise<void>
  search(query: SearchQuery): Promise<Result>
}

type TypesenseField = {
  name: string
  type: string
  facet?: boolean
  sort?: boolean
  reference?: string
}

type RequestBody =
  | Readonly<Record<string, string | number | readonly string[] | readonly TypesenseField[]>>
  | readonly SearchRecord[]

const request =
  (url: string, header: [string, string]) =>
  async (path: string, method = "GET", body?: string, contentType = "application/json") => {
    const options: RequestInit = {
      method,
      headers: { [header[0]]: header[1], "content-type": contentType },
      signal: AbortSignal.timeout(60_000),
    }

    if (method !== "GET" && body !== undefined) options.body = body

    const response = await fetch(url + path, options)

    const text = await response.text()

    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`)

    return text
  }

const jsonRequest =
  (send: ReturnType<typeof request>) =>
  async (path: string, method = "GET", body?: RequestBody): Promise<object> =>
    JSON.parse(await send(path, method, body === undefined ? undefined : JSON.stringify(body)))

const searchable = ["title", "number", "customer_name", "content"]
const filterFields = ["tenant_id", "entity_type", "status", "customer_tier", "created_at", "amount"]
const collection = "tumaata_eval"
const reference = "tumaata_eval_customers"
export const cutoff = 1_736_000_000

const filterParts = (
  query: SearchQuery,
  equals: (field: string, value: string) => string,
  compound: string,
) => {
  const filter = [equals("tenant_id", query.tenant)]

  if (query.kind) filter.push(equals("entity_type", query.kind))

  if (query.status) filter.push(equals("status", query.status))

  if (query.filtered) filter.push(compound)

  return filter
}

const typesenseFacets = (facet?: { counts: { value: string; count: number }[] }) =>
  Object.fromEntries(facet?.counts.map(({ value, count }) => [value, count]) ?? [])

const typesenseParams = (query: SearchQuery, filter: string[]) => {
  const params = new URLSearchParams({
    q: query.text || "*",
    query_by: searchable.join(","),
    query_by_weights: "8,8,4,1",
    filter_by: filter.join(" && "),
    per_page: "10",
    include_fields: "id",
    drop_tokens_threshold: "0",
  })

  if (query.filtered) params.set("facet_by", "status")

  if (query.latest) params.set("sort_by", "created_at:desc,priority:desc")

  return params
}

export const typesense = (
  url: string,
  key: string,
): SearchBackend & {
  seedCustomers(customers: readonly object[]): Promise<void>
  searchJoin(query: SearchQuery): Promise<Result>
} => {
  const raw = request(url, ["X-TYPESENSE-API-KEY", key])
  const api = jsonRequest(raw)

  const create = (name: string, fields: TypesenseField[]) =>
    api("/collections", "POST", { name, fields })

  const send = async (name: string, rows: readonly object[]) => {
    const body = rows.map((row) => JSON.stringify(row)).join("\n")

    const response = await raw(
      `/collections/${name}/documents/import?action=upsert`,
      "POST",
      body,
      "text/plain",
    )

    const outcomes = response.trim().split("\n")

    const failure = outcomes.find((line) => JSON.parse(line)?.success !== true)

    if (outcomes.length !== rows.length || failure)
      throw new Error(failure ?? "Typesense import returned a different number of outcomes")
  }

  const find = async (query: SearchQuery, join: boolean): Promise<Result> => {
    const filter = filterParts(
      query,
      (field, value) => `${field}:=${value}`,
      `(status:=approved || status:=archived) && created_at:>=${cutoff} && (amount:>=100 || entity_type:=document)`,
    )

    if (query.tier)
      filter.push(
        join
          ? `$${reference}(tier:=${query.tier} && tenant_id:=${query.tenant})`
          : `customer_tier:=${query.tier}`,
      )

    const params = typesenseParams(query, filter)

    // SAFETY: The benchmark uses the search response schema of the pinned Typesense server.
    const data = (await api(`/collections/${collection}/documents/search?${params}`)) as {
      hits: { document: { id: string } }[]
      found: number
      facet_counts?: { counts: { value: string; count: number }[] }[]
    }

    return {
      ids: data.hits.map((hit) => hit.document.id),
      count: data.found,
      facets: typesenseFacets(data.facet_counts?.[0]),
    }
  }

  return {
    name: "Typesense",
    async reset() {
      // SAFETY: The pinned server returns a collection array for this successful GET.
      const indexes = (await api("/collections")) as { name: string }[]

      for (const name of [collection, reference]) {
        if (indexes.some((index) => index.name === name))
          await api(`/collections/${name}`, "DELETE")
      }

      await create(
        reference,
        ["tier", "tenant_id"].map((name) => ({ name, type: "string", facet: true })),
      )
      await create(collection, [
        ...[
          ...searchable,
          ...filterFields.filter((name) => name !== "created_at" && name !== "amount"),
        ].map((name) => ({ name, type: "string", facet: filterFields.includes(name) })),
        { name: "customer_id", type: "string", reference: `${reference}.id` },
        ...["created_at", "amount", "priority"].map((name) => ({
          name,
          type: "int32",
          sort: true,
        })),
      ])
    },
    seedCustomers: (rows) => send(reference, rows),
    upsert: (rows) => send(collection, rows),
    async remove(id) {
      await api(`/collections/${collection}/documents/${id}`, "DELETE")
    },
    search: (query) => find(query, false),
    searchJoin: (query) => find(query, true),
  }
}

const statusFacetDistribution = (facets?: { status: Record<string, number> }) =>
  facets?.status ?? {}

export const meilisearch = (url: string, key: string): SearchBackend => {
  const api = jsonRequest(request(url, ["Authorization", `Bearer ${key}`]))
  const index = `/indexes/${collection}`

  const task = async (path: string, method: string, body?: RequestBody) => {
    // SAFETY: Each Meilisearch write endpoint used by this benchmark returns a task ID.
    const { taskUid } = (await api(path, method, body)) as { taskUid: number }
    const deadline = Date.now() + 60_000

    do {
      // SAFETY: The pinned server returns the task status for a successful lookup by ID.
      const status = (await api(`/tasks/${taskUid}`)) as { status: string }

      if (status.status === "succeeded") return

      if (["failed", "canceled"].includes(status.status)) throw new Error(JSON.stringify(status))
      await new Promise((resolve) => setTimeout(resolve, 20))
    } while (Date.now() < deadline)

    throw new Error(`Index task ${taskUid} timed out`)
  }

  return {
    name: "Meilisearch",
    async reset() {
      // SAFETY: The pinned server returns an index page with a results array.
      const { results } = (await api("/indexes")) as { results: { uid: string }[] }

      if (results.some((entry) => entry.uid === collection)) await task(index, "DELETE")
      await task("/indexes", "POST", { uid: collection, primaryKey: "id" })
      await task(`${index}/settings`, "PATCH", {
        searchableAttributes: searchable,
        filterableAttributes: filterFields,
        sortableAttributes: ["created_at", "priority"],
      })
    },
    upsert: (rows) => task(`${index}/documents`, "POST", rows),
    remove: (id) => task(`${index}/documents/${id}`, "DELETE"),
    async search(query) {
      const filter = filterParts(
        query,
        (field, value) => `${field} = "${value}"`,
        `(status = approved OR status = archived) AND created_at >= ${cutoff} AND (amount >= 100 OR entity_type = document)`,
      )

      if (query.tier) filter.push(`customer_tier = "${query.tier}"`)

      // SAFETY: The benchmark uses the search response schema of the pinned Meilisearch server.
      const data = (await api(`${index}/search`, "POST", {
        q: query.text,
        filter,
        limit: 10,
        matchingStrategy: "all",
        attributesToRetrieve: ["id"],
        facets: query.filtered ? ["status"] : [],
        sort: query.latest ? ["created_at:desc", "priority:desc"] : [],
      })) as {
        hits: { id: string }[]
        estimatedTotalHits: number
        facetDistribution?: { status: Record<string, number> }
      }

      return {
        ids: data.hits.map((hit) => hit.id),
        count: data.estimatedTotalHits,
        facets: statusFacetDistribution(data.facetDistribution),
      }
    },
  }
}
