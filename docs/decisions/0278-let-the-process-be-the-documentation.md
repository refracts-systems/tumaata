# ADR-0278: Let the Process Be the Documentation

- Status: Accepted
- Implementation: Partial (phase 1, by ADR-0277)
- Date: 2026-12-30
- Compatible with: ADR-0018, ADR-0027, ADR-0091, ADR-0107, ADR-0178, ADR-0277
- Amends: None
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`, `docs/roadmap/process-studio.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Phase 1: [`./0277-keep-why-a-rule-changed.md`](./0277-keep-why-a-rule-changed.md)
> - Process Studio, and why its engine waits: [`./0018-adopt-typed-process-studio.md`](./0018-adopt-typed-process-studio.md),
>   [`./0091-adopt-framework-and-flagship-erp.md`](./0091-adopt-framework-and-flagship-erp.md)
> - The chain of documents: [`./0107-read-document-chains-through-a-documents-module.md`](./0107-read-document-chains-through-a-documents-module.md)
> - Next steps by fixed rules: [`./0178-suggest-the-next-step-for-a-situation-by-fixed-rules.md`](./0178-suggest-the-next-step-for-a-situation-by-fixed-rules.md)

## Context

A manual with screenshots is wrong after the first change, and nobody notices. On 2026-12-30 the maintainer brought a
proposal of five phases that makes Process Studio the lasting documentation: a history of decisions, three levels of
display, a process panel on transactions, generated summaries, and one search with an archive for throwaway material.

What its sources support, as far as they could be read (details under [References](#references)):

- **Practice moves this way.** Interviews with 23 ERP practitioners found documentation moving from formal records to
  messages and recordings [[1]](https://doi.org/10.1016/j.ijinfomgt.2023.102717). Only its abstract was read.
- **Process views inside ERP screens are promising, not proven.** The Bentley prototype [[3]](https://cis.bentley.edu/ERP/papers/desrist14.pdf) was later tried with 12 students and
  no comparison group [[2]](https://doi.org/10.1057/s41303-017-0060-3).
- **Large, dense models are harder to understand.** The review by Figl [[4]](https://doi.org/10.1007/s12599-016-0460-2)
  links more nodes and more connections to lower accuracy, though one study found no effect of size. Cognitive load mostly
  explains these results and was seldom measured. This is the strongest reason for levels.
- **Hiding detail in levels has mixed results** in the same review. It spares the reader what is not needed, yet questions
  about a part were answered better when that part was open. A newer review of 47 studies still finds gaps
  [[5]](https://doi.org/10.3390/brainsci15050505).
- **A diagram helps only a trained reader.** In two experiments of the review, process models beat written text for trained or
  experienced people and made no difference for others.
- **A tidy layout helps.** 37 people read diagrams that follow layout guidelines with less load and fewer mistakes than
  diagrams that break them on purpose [[6]](https://doi.org/10.1016/j.displa.2025.103236). Only its abstract was read.
- **Documentation that comes from the running system** is the idea of living documentation [[7]](https://www.informit.com/store/living-documentation-continuous-knowledge-sharing-by-9780134689326), a book and not a study.

The process engine is deferred (ADR-0091), so a plan that starts in Process Studio would leave everything waiting for it.

## Decision

1. **What runs is what documents.** The lasting documentation of how a company works is its processes, its rules, and why
   they are so. tumaata keeps no separate manual that repeats them.
2. **Each fact stays with its owner.** Process Studio, a panel, a summary, and the search show it and never keep a copy
   that can differ.
3. **Rules change, invariants do not.** A rule, such as an approval limit, is set by the company and changes with a reason. An
   invariant, such as a balanced journal, belongs to its module; Process Studio may show it and never owns or changes it.
4. **The phases are built by what they need, not by their number:**

   | Order | Phase                                    | What it is                                                                                     | Waits for          |
   | ----- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
   | 1     | 1. History of decisions                  | Why a rule changed (ADR-0277). A process step later shows this history and has none of its own | Nothing            |
   | 2     | 3. Process panel on a transaction        | Where the document stands, the next step, and who takes it                                     | The screens (2027) |
   | 3     | 5. One search                            | Rules and their reasons beside documents and people                                            | The screens (2027) |
   | 4     | 2. Overview, domain, detail; and by role | Three levels of one process model                                                              | The process engine |
   | 5     | 4. Summaries and walkthroughs            | Text made from the process model                                                               | Phase 2            |

5. **The panel is piloted on the supplier bill and the sales order.** It reads the chain of documents and the open approval, so
   it needs no process engine. It names a person only to someone who may see that, and says when a next step is unknown. It speaks in short
   sentences and steps, not in the symbols of a process model, because most of its readers never learned them.
6. **A level or a role filter hides detail, never a restriction.** A reader can always open the full process they may see, and
   is told that something is hidden.
7. **A summary names the version it was made from,** and is made again when that changes. It is never edited by hand, or it
   would become the manual that decision 1 avoids.
8. **No archive of chats and recordings.** The reason of a change may link to one (ADR-0277).

## Alternatives

- **The phases in their given order.** Phase 2 needs the process engine and would hold up the panel and the search.
- **Wait for Process Studio with all of it.** Every rule changed until then would stay unexplained.
- **A wiki inside tumaata.** It is free to write and free to be wrong, because nothing ties it to what runs.
- **An archive for throwaway material.** It needs its own retention, search, and privacy rules, and the tools that hold
  chats and recordings already exist.

## Consequences

- A company that needs a written procedure, for an auditor for example, has none generated until phase 4.
- A link to a chat can stop working when the other tool deletes it. The reason itself is therefore written in tumaata.
- Phases 2 and 4 have no date. They follow the return of the process engine.
- The panel and the levels are tried with people from finance and the warehouse before they spread, because the evidence for
  both is thin.

## Implementation status

- [x] Phase 1: why a rule changed, in the backend and without the credit limit of a customer (ADR-0277)
- [ ] Phase 3: the process panel on the supplier bill and the sales order
- [ ] Phase 5: rules and their reasons in the search
- [ ] Phase 2: three levels and the filter by role
- [ ] Phase 4: summaries and walkthroughs

## References

1. Nakayama, M., Hustad, E., Sutcliffe, N., Beckfield, M. (2024). Organic transformation of ERP documentation practices:
   Moving from archival records to dialogue-based, agile throwaway documents. _International Journal of Information
   Management_, 74, 102717. <https://doi.org/10.1016/j.ijinfomgt.2023.102717>,
   [abstract at the University of Agder](https://uia.brage.unit.no/uia-xmlui/handle/11250/3115233?show=full)
2. Babaian, T., Xu, J., Lucas, W. (2018). ERP prototype with built-in task and process support. _European Journal of
   Information Systems_, 27(2), 189-206. <https://doi.org/10.1057/s41303-017-0060-3>,
   [preprint](https://cis.bentley.edu/tbabaian/papers/EJIS-SpecialIssue-prepublicationVersion.pdf)
3. Babaian, T., Lucas, W., Xu, J. (2014). Task and process support in ERP systems. _DESRIST 2014_, Lecture Notes in Computer
   Science 8463, 443-448. [Paper](https://cis.bentley.edu/ERP/papers/desrist14.pdf), an earlier report on the same prototype
4. Figl, K. (2017). Comprehension of procedural visual business process models: A literature review. _Business & Information
   Systems Engineering_, 59(1), 41-67. <https://doi.org/10.1007/s12599-016-0460-2>,
   [full text](https://link.springer.com/content/pdf/10.1007/s12599-016-0460-2.pdf),
   [AIS eLibrary](https://aisel.aisnet.org/bise/vol59/iss1/4/)
5. Möller, M., Winter, M., Reichert, M. (2025). Cognitive factors in process model comprehension: A systematic literature
   review. _Brain Sciences_, 15(5), 505. <https://doi.org/10.3390/brainsci15050505>,
   [full text](https://www.mdpi.com/2076-3425/15/5/505)
6. Albuquerque, L. M. de S., Silveira, D. S. da, Bezerra, Â. T. (2026). Verifying the understandability of BPMN diagrams: a
   biometric study on the cognitive impact of layout guidelines. _Displays_, 91, 103236.
   <https://doi.org/10.1016/j.displa.2025.103236>
7. Martraire, C. (2019). _Living Documentation: Continuous Knowledge Sharing by Design_. Addison-Wesley. ISBN 978-0-13-468932-6.
   [Publisher](https://www.informit.com/store/living-documentation-continuous-knowledge-sharing-by-9780134689326)
