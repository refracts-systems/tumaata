# ADR-0311: Let an Outside Application Sign In with Its Own Key

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-01
- Amends: ADR-0058 (an installed application is a machine identity that tumaata itself admits), ADR-0169 (the API accepts one
  more kind of token)
- Compatible with: ADR-0019, ADR-0185, ADR-0187, ADR-0199, ADR-0277, ADR-0310
- Supersedes: None
- Amended by: ADR-0312 (a manifest can name events and where they go), ADR-0315 (a manifest can name kinds of reports), ADR-0316 (a token can name a person, and an approval can set limits), ADR-0317 (an extension offers changes of its own)
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/architecture/authorization.md`, `docs/architecture/api.md`,
  `docs/architecture/integration-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Identity and principals: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - Identity provider by deployment: [`./0169-select-the-identity-provider-by-deployment-model.md`](./0169-select-the-identity-provider-by-deployment-model.md)
> - Extensions inside the build: [`./0310-let-an-extension-declare-its-capabilities-roles-and-situations.md`](./0310-let-an-extension-declare-its-capabilities-roles-and-situations.md)

## Context

A courier, a marketplace, or an attendance service runs on the server of its maker and reaches tumaata through the API. Until now only
the account of a person could sign in. An application with the account of a person has all the rights of that person, its work looks like
theirs in every record, and it stops when they leave.

ADR-0058 gave machine identities to the identity provider. That does not fit an application of somebody else: a company may use a
provider where its tumaata administrator can add nothing, each provider does it in another way, and removing the application would
then need two systems.

## Decision

1. **An administrator installs an application in one tenant.** They approve its manifest, which names the scopes it cannot work without, the
   optional ones, and its public keys. The manifest asks, and the approval gives. It can be limited to some legal entities.

2. **An application signs its own tokens.** It sends a JWT as the bearer token, with the header `typ: tumaata-application+jwt`, the installation as
   `iss`, `tumaata` as `aud`, and a life of at most five minutes. It is signed with Ed25519, ES256, or ML-DSA-65, by one of the keys in
   the manifest. tumaata keeps no secret of an application, and there is no endpoint that hands out tokens.

3. **Each request reads the installation.** When an administrator removes the application, or approves a manifest without an old key, the next
   request is refused. Two or three keys can hold together while one takes over from another.

4. **An application is not a member.** It has its own table of capabilities. No role, team, or direct grant can name it, and it is in no list of
   members or of people who can do some work. Its installation id stands where the account of a person would, and `authentication` of the
   Principal says which of both it is.

5. **The capabilities that an application can have are a list in the core.** They are reading business data, and changes that record something
   from outside or that a person still confirms. Paying, posting, moving stock, approving, and everything about access is not in the
   list. A new capability is not offered until somebody adds it, except that a new right to read business data is.

6. **Installing and changing need `authorization.capability.grant`,** because they give capabilities, and a fresh sign-in where step-up is
   on. Removing needs no fresh sign-in, so that it is quick. An approval that holds two duties which a rule keeps apart is refused.

7. **Each change is kept with its reason**, as in ADR-0277, with the manifest and the capabilities before and after. A removed installation
   stays in the list, because records name it. Installing the application again gives it another id.

8. **A manifest with a part that nothing reads yet is refused**, such as events, situations, steps, and places.

## Alternatives Considered

- **Client credentials at the identity provider** (ADR-0058): rejected for applications of others, for the reasons above. It stays the way for a
  machine of the operator.
- **A secret key that the administrator copies:** rejected. It is easier to use from a command line, but it lives long, is copied by hand, and
  opens the API for whoever reads it in a log or a stolen backup.
- **An account of a person with a mark:** rejected. Each list of people, holders, and recipients would have to leave it out, and one that forgets
  would give work or a role to an application.
- **Every capability, with a warning for dangerous ones:** rejected. An administrator who is in a hurry approves a warning.

## Consequences

- An application needs a library that signs JWTs, which every common language has.
- A maker may use one key for all its customers. When that key leaks, every customer has to change it, so one key for each is better.
- Who may grant capabilities can also install an application whose key they hold. This is no more than they can do today with a second account, and
  the history shows who installed it.
- A rule about duties that is made later does not end an approval that is already there.
- An installation that is limited to legal entities cannot have capabilities that hold for the whole tenant only, such as `party.create`.

## Implementation status

Compared with the code on 2027-01-02.

- [x] Installing, changing, removing, and the history (decisions 1, 3, 6, 7, 8)
- [x] Tokens, and capabilities apart from members (decisions 2, 4, 5)
- [x] An application that acts for a person, with only what both may do (ADR-0316)
- [x] A limit on the number of requests of one application (ADR-0316)

## Validation

- `framework/modules/authorization/tests/applications.postgres.test.ts` covers the approval, another tenant, another legal entity, changed and expired
  tokens, a change of keys, and the removal.
- `tests/chains/applications-http.postgres.test.ts` does the same through the HTTP API.
