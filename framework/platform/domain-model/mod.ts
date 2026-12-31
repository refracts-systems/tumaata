/**
 * Effect Cluster host for the domain model port (ADR-0124, phase 0).
 *
 * A thin pass-through to the host's `layerEntities`, on the entity that `layerObjectHost` deploys to
 * a pool. The host opens its own PostgreSQL pool from `CLUSTER_DATABASE_URL` and keeps aggregate
 * state in `alchemy_domain_objects`. The pool is passed in, so this adapter pulls in no deployment
 * package. Only the pool tests use it: no aggregate moves (ADR-0124, phase 5).
 */
import { layerEntities } from "@alchemy.run/domain/EffectCluster"
import { layerObjectHost, type ObjectHostOptions } from "@alchemy.run/effect-cluster"
import * as Layer from "effect/Layer"

export type DomainModelClusterOptions<PoolReq> = ObjectHostOptions<PoolReq> & {
  /** The entity that holds every object of the model: its type in the cluster. */
  readonly name: string
}

export const layerDomainModelCluster = <PoolReq>({
  name,
  ...host
}: DomainModelClusterOptions<PoolReq>) =>
  layerEntities().pipe(Layer.provide(layerObjectHost(name, host)))

/** The runner pool the host deploys its entity to; callers build it with their pool provider. */
export type { PoolLayer as DomainModelPool } from "@alchemy.run/effect-cluster/Pool"
