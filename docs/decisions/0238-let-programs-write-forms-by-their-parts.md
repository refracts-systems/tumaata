# ADR-0238: Let Programs Write Forms by Their Parts

- Status: Accepted
- Implementation: Implemented
- Implemented in: `514cdae5` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0236 (decision 7: a changed source can also be pasted)
- Compatible with: ADR-0063, ADR-0176, ADR-0235, ADR-0237
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/document-rendering.md`, `docs/document-designer/06-agents.md`,
  `erp/modules/billing/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - AI boundary: [`./0063-define-governed-ai-recommendation-and-agent-boundary.md`](./0063-define-governed-ai-recommendation-and-agent-boundary.md)
> - Simple and advanced forms: [`./0237-keep-simple-and-advanced-forms-apart.md`](./0237-keep-simple-and-advanced-forms-apart.md)
> - Guide with examples: [`../document-designer/06-agents.md`](../document-designer/06-agents.md)

## Context

The maintainer wants both form screens to be easy for agents: an assistant should be able to design a form
for the person it works for. A form was already plain data behind an API, but a program had to guess its
shape, send a whole form of a thousand lines to change one word, and learn of a mistake at publishing, by a
code without a reason.

An agent reaches a form in one of three ways: through the API, through the page in a browser, or through a
person who copies text between two windows.

## Decision

1. **The shape is readable.** `GET /document-templates/:documentType/schema` gives JSON Schema documents of a
   simple form, an advanced form, and an edit. They list the fields the owner released and name the units.
   `…/fields` gives their labels and the sample documents.
2. **A draft can be checked without keeping it.** `POST …/check` takes any JSON and answers with every
   problem: its kind, the id of the part, and a detail. A draft of the wrong shape is an answer too, not a
   failed request.
3. **A form is edited by the ids of its parts.** `POST …/templates/:id/edits` takes up to 200 edits: `change`
   (a JSON Merge Patch, RFC 7386), `move`, `insert`, and `remove`. All of them apply, or none. The request
   names the revision it was made for, and the answer holds the form and what still keeps it from being
   published.
4. **A refusal says what and where.** Refused edits and a refused publication carry the same list of
   problems.
5. **A part has one id everywhere**: in an edit, in a problem, and on the page. A part of a simple form is
   named by what it is, such as `title` or `columns.quantity`. A node of an advanced form has its own id.
6. **The page can be read without sight.** Every block is a button or a tree item with a name and its id as
   its description. Everything a drag does, a key or a button does too. Results are said in text, in a
   status or an alert.
7. **A form has an address**, `/document-designer?type=…&form=…`, which opens the screen of its level.
8. **Both screens show the whole form as text and take a changed one back.** The text is checked first, has
   to be of the same level and document type, and can be undone.
9. **A program has no rights of its own.** It acts with the rights of its user or of a service identity
   (ADR-0063). Designing and publishing are two capabilities, so a program can be left with drafts only.
   Nothing here calls a model.

## Alternatives Considered

- **JSON Patch (RFC 6902):** its paths count positions, so one insertion moves the target of the next edit.
- **WebMCP tools on the page:** in December 2026 it is an experiment of one browser, and Gecko and WebKit
  have taken no position. The edits of decision 3 can become such tools when it is settled.
- **An MCP server of our own:** it would be a second way into the same service. The API already publishes an
  OpenAPI document that such a server can be made from.
- **An assistant inside the designer:** it needs a provider, which ADR-0063 leaves for a later decision.
- **Instructions for agents in the page:** hidden text that only programs read cannot be checked by the person
  it works for.

## Consequences

### Positive

- An agent changes one label with one short request, and knows at once whether the form can be published.
- The same names and keys help people who use a screen reader or a keyboard.

### Negative

- Ids and kinds of problems are now a contract. A new kind may be added, and an existing one keeps its
  meaning.

### Risks

- **A program writes a misleading form.** Mitigation: only released fields print, amounts come from the owner,
  and a person with the capability publishes.

## Validation

- Tests cover each edit on both levels, each refusal, and that a refused list changes nothing.
- A test with a database writes a form with the right to design only, and publishing is denied.
- The browser test opens a form by its address, finds blocks by name, moves a column with a key, and pastes a
  wrong and a right form.

## Implementation status

Compared with the code on 2026-12-25.

- [x] Decisions 1 to 9
