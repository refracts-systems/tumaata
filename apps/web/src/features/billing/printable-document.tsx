import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"
import type { Names } from "../../shared/party-names.ts"
import { formatDecimal } from "../../ui/foundations/format.ts"
import { layout } from "../../ui/foundations/layout.ts"
import { printedColumns, printedFields, printSettings } from "./print-layout.ts"
import type { BillingDocument, PrintFacts } from "./service.ts"

const titles: Record<BillingDocument["kind"], string> = {
  customer_invoice: "Invoice",
  customer_credit_note: "Credit note",
  supplier_bill: "Supplier bill",
  supplier_credit_note: "Supplier credit note",
}

function Detail(props: { term: string; children: JSX.Element }) {
  return (
    <div class={layout.detailItem}>
      <dt class={layout.detailTerm}>{props.term}</dt>
      <dd class={[layout.detailValue, layout.printText]}>{props.children}</dd>
    </div>
  )
}

/**
 * The document as it prints: who issued it, who it is for, its lines and totals. It is hidden on
 * screen and is the only thing the browser prints, so "Print" can also save it as a PDF without a
 * rendering service. The issuer and the other party swap for supplier documents. A customer
 * invoice issued with a print layout follows that layout (ADR-0173); every other document prints
 * the built-in sheet.
 */
export function PrintableDocument(props: {
  document: BillingDocument
  names: Names
  facts?: PrintFacts | undefined
}) {
  const issuedByUs = () => props.document.kind.startsWith("customer")
  const us = () => props.names.legalEntities.get(props.document.legalEntityId) ?? "Your company"
  const them = () => props.names.parties.get(props.document.partyId) ?? props.document.partyId
  const fromAndTo = () => (issuedByUs() ? [us(), them()] : [them(), us()])
  const settings = () => printSettings(props.facts)
  const columns = () => printedColumns(props.facts)
  const fields = () => printedFields(props.facts)

  return (
    <section
      data-print-sheet=""
      data-print-paper={settings()?.paperSize}
      aria-label="Printable document"
    >
      <Show when={settings()?.headerText}>
        {(header) => <p class={layout.printText}>{header()}</p>}
      </Show>
      <h1>
        {titles[props.document.kind]} {props.document.number}
      </h1>
      <dl class={layout.detailList}>
        <Detail term="From">{fromAndTo()[0]}</Detail>
        <Detail term="To">{fromAndTo()[1]}</Detail>
        <Detail term="Date">{props.document.invoiceDate}</Detail>
        <Show when={props.document.supplierReference}>
          {(reference) => <Detail term="Supplier reference">{reference()}</Detail>}
        </Show>
        <For each={fields()}>{(field) => <Detail term={field.term}>{field.value}</Detail>}</For>
      </dl>
      <table>
        <thead>
          <tr>
            <For each={columns()}>{(column) => <th scope="col">{column.header}</th>}</For>
          </tr>
        </thead>
        <tbody>
          <For each={props.document.lines}>
            {(line) => (
              <tr>
                <For each={columns()}>
                  {(column, index) =>
                    index() === 0 ? (
                      <th scope="row" class={column.numeric ? layout.numeric : undefined}>
                        {column.cell(line)}
                      </th>
                    ) : (
                      <td class={column.numeric ? layout.numeric : undefined}>
                        {column.cell(line)}
                      </td>
                    )
                  }
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <dl class={layout.detailList}>
        <div class={layout.detailItem}>
          <dt class={layout.detailTerm}>Subtotal</dt>
          <dd class={[layout.detailValue, layout.numeric]}>
            {formatDecimal(props.document.subtotal)}
          </dd>
        </div>
        <div class={layout.detailItem}>
          <dt class={layout.detailTerm}>Tax</dt>
          <dd class={[layout.detailValue, layout.numeric]}>
            {formatDecimal(props.document.taxTotal)}
          </dd>
        </div>
        <div class={layout.detailItem}>
          <dt class={layout.detailTerm}>Total</dt>
          <dd class={[layout.detailValue, layout.numeric]}>
            <strong>{formatDecimal(props.document.total)}</strong>
          </dd>
        </div>
      </dl>
      <Show when={settings()?.footerText}>
        {(footer) => <p class={layout.printText}>{footer()}</p>}
      </Show>
    </section>
  )
}
