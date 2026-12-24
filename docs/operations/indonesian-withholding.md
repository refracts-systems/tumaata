# Income tax withheld from suppliers

How an Indonesian legal entity withholds income tax from supplier bills
([ADR-0208](../decisions/0208-withhold-income-tax-as-its-own-document.md)).

## Once

Set each tax object the company uses: `PUT /localization-id/withholding-objects/{code}/{effectiveFrom}` with the name, the
rate, the liability account (`2-1500` in the Indonesian chart), and `doubledWithoutNumber`, which is true for
PPh 23. Take codes and rates from Coretax or your tax adviser. A new rate is a new `effectiveFrom`.

## Each month

1. Look at the service lines without a withholding: `GET /localization-id/withholdings/unwithheld` with the legal entity and
   the period. Lines that need none stay in the list. Rent or construction bought as another type of product is not
   in it.
2. Withhold: `PUT /localization-id/withholdings/{id}` with a new UUID, the bill, its lines, the tax object, and the day.
   Pay the supplier what the bill then has open.
3. Make the certificates in Coretax from `GET /localization-id/withholdings`, and record each number with
   `PUT /localization-id/withholdings/{id}/certificate`.
4. Declare and pay the tax. The payment to the authority is a journal against the liability account.

## A mistake

`POST /localization-id/withholdings/{id}/cancel` with the day and the reason opens the bill again. Then withhold again. If the
certificate already exists, cancel it in Coretax too.
