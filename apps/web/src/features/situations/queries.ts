import { useMutation, useQueryClient } from "@tanstack/solid-query"
import type { RequestFailure } from "../../shared/api.ts"
import type { Situation } from "../../shared/contracts/generated/situations.ts"
import { type ApiScope, runRequest } from "../../shared/runtime.ts"
import { createServerQuery, serverQueryKey } from "../../shared/server-query.ts"
import { listOpenSituations, type OpenSituations, takeSituation } from "./service.ts"

const situationsKey = ["situations"] as const

export function createOpenSituationsQuery(scope: ApiScope, userId: string) {
  return createServerQuery<OpenSituations | null, RequestFailure>({
    tenantId: scope.tenantId,
    key: [...situationsKey, "open", userId],
    cache: "collection",
    load: ({ signal }) => runRequest(scope, listOpenSituations(userId), signal),
  })
}

export function createTakeMutation(
  scope: ApiScope,
  userId: string,
  taken: (situationId: string) => void,
) {
  const client = useQueryClient()

  return useMutation<readonly Situation[], RequestFailure, string>(() => ({
    mutationFn: (situationId) => runRequest(scope, takeSituation(situationId, userId)),
    onSuccess: (_, situationId) => {
      taken(situationId)

      return client.invalidateQueries({ queryKey: serverQueryKey(scope.tenantId, situationsKey) })
    },
  }))
}
