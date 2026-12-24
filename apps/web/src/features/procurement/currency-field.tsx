import { untrack, useContext } from "solid-js"
import { QueryBoundary, reloaded } from "../../shared/request-feedback.tsx"
import { ApiRuntime } from "../../shared/runtime.ts"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { createBaseCurrencyQuery } from "./documents-queries.ts"

function Proposed(props: { query: ReturnType<typeof createBaseCurrencyQuery>; disabled: boolean }) {
  return (
    <FormField
      label="Currency"
      required
      helperText={
        props.query.data === null
          ? "This legal entity has no base currency yet. Configure it in Finance first."
          : `The legal entity keeps its books in ${props.query.data}.`
      }
    >
      {(fieldProps) => (
        <Input
          {...fieldProps}
          name="currency"
          autocomplete="off"
          defaultValue={props.query.data ?? ""}
          required
          disabled={props.disabled}
        />
      )}
    </FormField>
  )
}

/** The currency of an order or a price, proposed as the legal entity's base currency (ADR-0188). */
export function CurrencyField(props: { legalEntityId: string; disabled: boolean }) {
  const scope = useContext(ApiRuntime)
  const legalEntityId = untrack(() => props.legalEntityId)
  const query = createBaseCurrencyQuery(scope, legalEntityId)

  return (
    <QueryBoundary label="base currency" retry={() => reloaded(query.refetch())}>
      <Proposed query={query} disabled={props.disabled} />
    </QueryBoundary>
  )
}
