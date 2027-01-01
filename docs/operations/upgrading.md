# Upgrading

> **Status:** Operational guide
>
> **Owns:** the steps of an upgrade of a self-hosted installation.
>
> **Related documents**
>
> - Decision: [`../decisions/0308-turn-changes-on-by-company-and-rehearse-upgrades.md`](../decisions/0308-turn-changes-on-by-company-and-rehearse-upgrades.md)
> - Versions and builds: [`../development/releasing.md`](../development/releasing.md)
> - Production gates: [`../roadmap/production.md`](../roadmap/production.md)

An upgrade is tried on a copy first. The copy comes from your last backup, so this also proves that the backup works. No
version before 1.0.0 promises that an upgrade is supported; the rehearsal tells you about your own data.

## Before the day

1. Read the notes of every version between yours and the new one, above all what needs action and which features come.
2. Unpack the new archive beside the old one, and [check where it came from](../development/releasing.md#the-build).
3. Restore the last backup as a new database, such as `tumaata_copy`, on a server that is not the production one if you can.
4. Rehearse from the folder of the new archive. This changes the copy, so its name is asked twice:

   ```sh
   export TUMAATA_DISPOSABLE_DATABASE_URL=postgresql://.../tumaata_copy
   export TUMAATA_CONFIRM_DISPOSABLE_DATABASE=tumaata_copy
   export TUMAATA_REHEARSAL_REPORT=/path/to/rehearsal.json
   node runtime/rehearse.js
   ```

5. It says how long the migrations took and what they lost or changed. With a problem, stop and report it. Do not change the
   report.
6. Start the new version on the copy and try the daily work.

## On the day

1. Stop the API and the workers.
2. Make a backup. There is no way back after the migrations; going back means restoring it.
3. Migrate. The report may be at most 14 days old, and has to be of this same upgrade:

   ```sh
   export DATABASE_URL=postgresql://.../tumaata
   export TUMAATA_REHEARSAL_REPORT=/path/to/rehearsal.json
   node runtime/migrator.js
   ```

4. Start the API and the workers of the new version.

## After it

A change to existing work comes turned off. Somebody with the right `features.feature.configure` turns it on when the people who
do that work are ready, and can go back until the day on which it is on for all.

## When the migrator refuses

| It says                                      | Do                                                          |
| -------------------------------------------- | ----------------------------------------------------------- |
| rehearse it on a copy                        | rehearse, and name the report in `TUMAATA_REHEARSAL_REPORT` |
| the rehearsal was of another version         | rehearse again with a copy of today and this archive        |
| the rehearsal found problems                 | do not upgrade; report the problem                          |
| more than 14 days old                        | rehearse again                                              |
| an extension fits tumaata from ... up to ... | get the version of that extension for this tumaata          |

A development database upgrades without a report, because `TUMAATA_UPGRADE_POLICY` is `direct` in the repository and
`rehearsed` in a build.
