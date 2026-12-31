import * as Layer from "effect/Layer"

import { layerDomainModelCluster } from "../../mod.ts"
import { ClaimProofModel } from "./claim-proof-model.ts"
import { clusterOptions } from "./pilot-host.ts"

/** The claim model hosted on the pool; the pool's runners load this default export. */
export default ClaimProofModel.layer(Layer.empty).pipe(
  Layer.provide(layerDomainModelCluster(clusterOptions(import.meta.url))),
)
