// The gate of ADR-0294: the shapes of tumaata's own flows, and a built file that matches its source.
import { readFile } from "node:fs/promises"

import ELK, { type ElkNode } from "elkjs"
import { assert, describe, it } from "vitest"

import { bundle } from "../scripts/build.mjs"

const elk = new ELK()

const WIDTH = 260

const HEIGHT = 70

const layout = (edges: ReadonlyArray<readonly [string, string]>): ReadonlyMap<string, ElkNode> => {
  const graph = elk.layoutSync({
    id: "flow",
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "DOWN", "elk.spacing.nodeNode": "100" },
    children: [...new Set(edges.flat())].map((id) => ({
      id,
      width: WIDTH,
      height: HEIGHT,
      layoutOptions: { "elk.portConstraints": "FIXED_POS" },
      ports: [
        { id: `${id}.in`, x: WIDTH / 2, y: 0, width: 0, height: 0, layoutOptions: { "elk.port.side": "NORTH" } },
        { id: `${id}.out`, x: WIDTH / 2, y: HEIGHT, width: 0, height: 0, layoutOptions: { "elk.port.side": "SOUTH" } },
      ],
    })),
    edges: edges.map(([from, to], index) => ({
      id: `e${index}`,
      sources: [`${from}.out`],
      targets: [`${to}.in`],
    })),
  })

  return new Map(graph.children?.map((node) => [node.id, node]))
}

const flows = {
  "order to cash": [
    ["order", "credit"],
    ["credit", "manager"],
    ["credit", "review"],
    ["review", "manager"],
    ["manager", "stock"],
    ["manager", "board"],
    ["board", "stock"],
    ["stock", "invoice"],
  ],
  "procure to pay": [
    ["order", "approval"],
    ["approval", "receipt"],
    ["approval", "director"],
    ["director", "receipt"],
    ["receipt", "match"],
    ["match", "pay"],
    ["match", "difference"],
    ["difference", "pay"],
  ],
  "record to report": [
    ["journal", "bank"],
    ["bank", "check"],
    ["check", "close"],
    ["check", "complete"],
    ["complete", "close"],
    ["close", "report"],
  ],
} as const

describe("elkjs", () => {
  it.each(Object.entries(flows))("puts every step of %s below the step before it, without overlap", (_name, edges) => {
    const nodes = layout(edges)

    for (const [from, to] of edges) {
      assert.isAtLeast(nodes.get(to)!.y!, nodes.get(from)!.y! + HEIGHT)
    }

    const placed = [...nodes.values()]

    for (const [index, a] of placed.entries()) {
      for (const b of placed.slice(index + 1)) {
        assert.isTrue(Math.abs(a.x! - b.x!) >= WIDTH || Math.abs(a.y! - b.y!) >= HEIGHT, `${a.id} covers ${b.id}`)
      }
    }
  })

  it("gives the same positions for the same flow", () => {
    assert.deepStrictEqual([...layout(flows["order to cash"])], [...layout(flows["order to cash"])])
  })

  it("lays out a flow with a step back to an earlier one", () => {
    const nodes = layout([
      ["a", "b"],
      ["b", "c"],
      ["c", "a"],
    ])

    assert.strictEqual(new Set([...nodes.values()].map((node) => node.y)).size, 3)
  })

  it("is built from the source beside it", async () => {
    assert.strictEqual(await readFile(new URL("../lib/elk.mjs", import.meta.url), "utf8"), await bundle())
  })
})
