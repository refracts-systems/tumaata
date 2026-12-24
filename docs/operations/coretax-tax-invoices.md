# Coretax tax invoices

How to report customer invoices of an Indonesian legal entity to Coretax by file
([ADR-0206](../decisions/0206-exchange-indonesian-tax-invoices-by-file.md)).

## Once

1. Record the NPWP of the legal entity's organization, and the NITKU of each place that delivers, as shown in
   Coretax (`POST /parties/{id}/registered-places`).
2. Do the same for each customer that is a taxpayer. A person without an NPWP needs a NIK and a billing address.
3. Look at the unit codes (`GET /localization-id/unit-codes`) and set the ones that are missing
   (`PUT /localization-id/unit-codes/{unit}`).

## Each period

1. Ask what is ready: `GET /localization-id/tax-invoices/proposal` with the legal entity, our place, and the first
   and last day. Each invoice lists its problems. `incomplete` means that the period has too many documents for
   one answer; ask for a shorter one.
2. Make the file with the invoices without problems: `PUT /localization-id/tax-invoice-files/{id}`, where the id is
   a new UUID. Save `xml` from the answer as an `.xml` file. `GET` on the same address returns it again.
3. Import the file in Coretax and sign the invoices there.
4. Record what Coretax answered: `POST /localization-id/tax-invoices/outcomes`, with the 17-digit number or the reason
   of a rejection. A rejected invoice is in the next proposal again.

`GET /localization-id/tax-invoices?status=exported` lists what still waits for an answer.

## The first time

No file of this version has been imported into the real Coretax yet. Start with one invoice, and compare every
field in Coretax with the invoice before you import more.

## By hand

Enter these in Coretax yourself: `advance-received`, `credited`, `from-previous-system`, `rate-not-supported`,
`untaxed-line`, and `mixed-rates`. The system does not make tax invoices for them.
