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
`untaxed-line`, `mixed-rates`, and `delivered-in-another-month`. The system does not make tax invoices for them.

### Money received before the invoice

The import file has no field for an advance or for the final invoice. The tax authority's help desk
[said in 2025](https://x.com/kring_pajak/status/1972872122671509613) that these are typed in. We read that answer only
in a search result. Its [guide](https://pajak.go.id/id/coretaxpedia/faktur-pajak-uang-muka-dan-pelunasan) says how:

1. **The first advance:** tick "Uang Muka" and enter all lines of the order at their full price, with 11/12 of it as
   "DPP Nilai Lain" where the rate is 11 percent. Below the lines, enter the amount received.
2. **Each later advance:** tick "Uang Muka" and enter the number of the **first** tax invoice.
3. **The final invoice:** tick "Pelunasan" and enter the number of the first tax invoice. Coretax fills in the rest.

A tax invoice for an advance is due when the money comes in, also before anything is delivered.

### One invoice for a month

One tax invoice may cover the deliveries to one buyer within one calendar month, and is made at the latest at the
end of that month ([PER-11/PJ/2025](https://ortax.org/ketentuan-terbaru-dalam-membuat-faktur-pajak-gabungan)). So date
a joined invoice in the month of its deliveries. One that joins another month stays out of the file with
`delivered-in-another-month`; enter it by hand, one tax invoice for each month.
