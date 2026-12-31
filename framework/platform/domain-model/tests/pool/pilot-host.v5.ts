import * as Layer from "effect/Layer"

import { layerDomainModelCluster } from "../../mod.ts"
import { ReadProofHandlers, ReadProofModel } from "./read-proof-model.ts"
import { clusterOptions } from "./pilot-host.ts"

/** The read proof model hosted on the pool; the pool's runners load this default export. */
export default ReadProofModel.layer(ReadProofHandlers).pipe(
  Layer.provide(layerDomainModelCluster(clusterOptions(import.meta.url))),
)
