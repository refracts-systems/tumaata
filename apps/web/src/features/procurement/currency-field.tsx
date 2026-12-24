import { Errored, Loading, untrack, useContext } from "solid-js"
import { ApiRuntime } from "../../shared/runtime.ts"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { createBaseCurrencyQuery } from "./documents-queries.ts"

function CurrencyInput(props: { proposed: string; help: string; disabled: boolean }) {
  return (
    <FormField label="Currency" required helperText={props.help}>
      {(fieldProps) => (
        <Input
          {...fieldProps}
          name="currency"
          autocomplete="off"
          defaultValue={props.proposed}
          required
          disabled={props.disabled}
        />
      )}
    </FormField>
  )
}

function Proposed(props: { query: ReturnType<typeof createBaseCurrencyQuery>; disabled: boolean }) {
  return (
    <CurrencyInput
      proposed={props.query.data ?? ""}
      help={
        props.query.data === null
          ? "This legal entity has no base currency yet. Configure it in Finance first."
          : `The legal entity keeps its books in ${props.query.data}.`
      }
      disabled={props.disabled}
    />
  )
}

/**
 * The currency of an order or a price, proposed as the legal entity's base currency (ADR-0188).
 * The proposal is a help, so a caller who may not read it still enters the currency.
 */
export function CurrencyField(props: { legalEntityId: string; disabled: boolean }) {
  const scope = useContext(ApiRuntime)
  const legalEntityId = untrack(() => props.legalEntityId)
  const query = createBaseCurrencyQuery(scope, legalEntityId)

  return (
    <Errored
      fallback={() => (
        <CurrencyInput
          proposed=""
          help="The base currency could not be read. Enter the three-letter currency code."
          disabled={props.disabled}
        />
      )}
    >
      <Loading
        fallback={
          <p role="status" aria-busy="true">
            Loading base currency…
          </p>
        }
      >
        <Proposed query={query} disabled={props.disabled} />
      </Loading>
    </Errored>
  )
}
