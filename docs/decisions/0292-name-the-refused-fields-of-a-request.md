# ADR-0292: Name the Refused Fields of a Request

- Status: Accepted
- Implementation: Implemented
- Date: 2026-12-31
- Amends: None
- Compatible with: ADR-0027, ADR-0240
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/api.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Transport failures: [`../architecture/api.md`](../architecture/api.md)

## Context

A form can only mark the wrong field when the server says which one it is. It did not. A request that did
not fit the contract got an empty 400. A value that a service refused came back as a conflict with the
code `invalid_request`, the same status as a real conflict, and also without a field.

The application checks its own fields before it sends them, but it is not the only caller: imports, agents,
and other programs send requests as well, and a rule can change on the server first.

## Decision

1. **A request that cannot be taken gets 400 with `ApiInvalidRequest`.** It holds a code and a list of
   refused fields. 409 is left for real conflicts: the state changed, or a business rule refuses.
2. **Each field has a path and a problem.** The path goes from the outside in, such as
   `["lines", 0, "quantity"]`. The problem is `missing`, `unexpected`, or `invalid`. The caller already
   knows its own form, so it writes the words.
3. **The refused value is never repeated**, because it may be a secret or somebody's data.
4. **All problems come at once**, at most 50, so that a person corrects a form in one go.
5. **Both ways to be refused look the same.** The transport names the parts of the body, the query, the
   path, and the headers; a service that refuses its input goes through the same function.
6. **Only a signed-in caller reads the list.** Authentication runs first.
7. **A business rule that one value breaks by itself also gives 400**, with its own code and no fields, such as
   `InvalidBankAccountNumber`.

## Options

- **Add the message of the schema library.** It repeats the refused value, is in English, and changes with
  the library.
- **Use RFC 9457 problem details.** Its fields for one error are fine, but the list of refused fields would
  still be our own extension, and every other error of this API has another shape.

## Consequences

- The generated client has one error more, and each endpoint can return it.
- A caller that looked for 409 with `invalid_request` must look for 400. The application maps the new error
  to its existing kind for refused input; no screen changes.
- Marking the field in a form follows with the screens from January 2027.
