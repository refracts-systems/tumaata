import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

import type { AccountType, PostingRole } from "./general-ledger-contract.ts"

export type TemplateAccount = {
  readonly code: string
  readonly name: string
  readonly type: AccountType
  readonly parentCode?: string
}

export type ChartTemplate = {
  readonly accounts: ReadonlyArray<TemplateAccount>
  readonly postingRules: Readonly<Record<PostingRole, string>>
}

/**
 * A jurisdiction-neutral chart for a trading company. Localization modules supply their own
 * templates (for example an Indonesian chart) through the same mechanism.
 */
const neutralTrading: ChartTemplate = {
  accounts: [
    { code: "1000", name: "Assets", type: "asset" },
    { code: "1100", name: "Cash and bank", type: "asset", parentCode: "1000" },
    { code: "1200", name: "Accounts receivable", type: "asset", parentCode: "1000" },
    { code: "1300", name: "Inventory", type: "asset", parentCode: "1000" },
    { code: "1400", name: "Input tax receivable", type: "asset", parentCode: "1000" },
    { code: "1500", name: "Advances to suppliers", type: "asset", parentCode: "1000" },
    { code: "1600", name: "Claims on suppliers", type: "asset", parentCode: "1000" },
    { code: "1900", name: "Migration clearing", type: "asset", parentCode: "1000" },
    { code: "2000", name: "Liabilities", type: "liability" },
    { code: "2100", name: "Accounts payable", type: "liability", parentCode: "2000" },
    { code: "2200", name: "Output tax payable", type: "liability", parentCode: "2000" },
    { code: "2300", name: "Goods received not invoiced", type: "liability", parentCode: "2000" },
    { code: "2400", name: "Customer advances", type: "liability", parentCode: "2000" },
    { code: "3000", name: "Equity", type: "equity" },
    { code: "3100", name: "Owner's equity", type: "equity", parentCode: "3000" },
    { code: "3200", name: "Retained earnings", type: "equity", parentCode: "3000" },
    { code: "4000", name: "Revenue", type: "revenue" },
    { code: "4100", name: "Sales revenue", type: "revenue", parentCode: "4000" },
    { code: "5000", name: "Expenses", type: "expense" },
    { code: "5100", name: "Cost of goods sold", type: "expense", parentCode: "5000" },
    { code: "5200", name: "Purchase price variance", type: "expense", parentCode: "5000" },
    { code: "5300", name: "Inventory adjustments", type: "expense", parentCode: "5000" },
    { code: "5400", name: "Cash over and short", type: "expense", parentCode: "5000" },
    { code: "5500", name: "Operating expenses", type: "expense", parentCode: "5000" },
    { code: "5600", name: "Goods not received", type: "expense", parentCode: "5000" },
  ],
  postingRules: {
    cash: "1100",
    migration_clearing: "1900",
    receivable: "1200",
    inventory: "1300",
    input_tax: "1400",
    payable: "2100",
    output_tax: "2200",
    goods_received_not_invoiced: "2300",
    revenue: "4100",
    cost_of_goods_sold: "5100",
    purchase_price_variance: "5200",
    inventory_adjustment: "5300",
    cash_over_short: "5400",
    customer_advance: "2400",
    supplier_advance: "1500",
    operating_expense: "5500",
    supplier_claim: "1600",
    goods_not_received: "5600",
  },
}

export const chartTemplates = { neutral_trading: neutralTrading } as const

/**
 * Charts contributed by localization modules, by template id. The runtime provides it from the
 * installed localizations (ADR-0111); without it only the built-in neutral chart exists.
 */
export interface ChartTemplateRegistry {
  readonly templates: Readonly<Record<string, ChartTemplate>>
}

export const ChartTemplateRegistry = Context.Service<ChartTemplateRegistry>(
  "tumaata/ChartTemplateRegistry",
)

/** Adds the charts of one localization to those that the Layers under it contribute. */
export const contributeChartTemplates = (added: ChartTemplateRegistry["templates"]) =>
  Layer.effect(
    ChartTemplateRegistry,
    Effect.map(Effect.serviceOption(ChartTemplateRegistry), (others) => ({
      templates: { ...Option.getOrUndefined(others)?.templates, ...added },
    })),
  )

const builtIn = new Map<string, ChartTemplate>(Object.entries(chartTemplates))

/** The built-in templates and any a localization contributed; a contribution never replaces one. */
export const templateById = (
  contributed: Readonly<Record<string, ChartTemplate>>,
  id: string,
): ChartTemplate | undefined =>
  builtIn.get(id) ?? Object.entries(contributed).find(([key]) => key === id)?.[1]
