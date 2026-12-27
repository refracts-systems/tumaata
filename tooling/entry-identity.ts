/**
 * Prepares ZITADEL for the entry profile (ADR-0169). `prepare` runs before ZITADEL and writes its
 * secrets once. `configure` runs after it, registers tumaata, and writes the settings the API reads.
 * `password` prints the administrator's first password, and `unlock [e-mail]` opens a locked account
 * (ADR-0241). `rotate` replaces every key (ADR-0243). With `TUMAATA_IDENTITY_ROLE=emergency` it does this for the emergency issuer, which only
 * lets people in with a security key and has no `unlock`.
 */
import { createSign, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto"
import { access, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import * as Schema from "effect/Schema"

const secretsDirectory = "/identity/secrets"

/** The login pages read this folder and see no other secret. */
const loginDirectory = "/identity/login"

/** The API reads this folder; ZITADEL gets only the public half of the key. */
const apiDirectory = "/identity/api"

/** Only the copy of the sign-in history reads this folder. */
const historyDirectory = "/identity/history"

const isEmergency = process.env["TUMAATA_IDENTITY_ROLE"] === "emergency"
const settingsFile = `/identity/settings/${isEmergency ? "emergency" : "oidc"}.env`
const datesFile = `/identity/settings/${isEmergency ? "emergency-" : ""}secret-dates.env`
const stepsFile = `${secretsDirectory}/steps.yaml`
const setupTokenFile = `${secretsDirectory}/setup.pat`
const operatorKeyFile = `${secretsDirectory}/operator.key`
const projectName = "tumaata"
const prefix = isEmergency ? "TUMAATA_EMERGENCY_OIDC" : "TUMAATA_OIDC"
const instanceName = isEmergency ? "tumaata emergency" : projectName

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

const required = (name: string) => {
  const value = process.env[name]?.trim()

  if (value === undefined || value === "") throw new Error(`${name} is required`)

  return value
}

/** A crash halfway must not leave a file that the next start takes for complete. */
const write = async (path: string, content: string, mode: number) => {
  await writeFile(`${path}.partial`, content, { mode })
  await rename(`${path}.partial`, path)
}

const writeOnce = async (path: string, content: string, mode: number) => {
  if (!(await exists(path))) await write(path, content, mode)
}

type KeyPair = {
  /** The name in the list of dates, and in `docs/operations/secrets.md`. */
  readonly name: string
  readonly publicFile: string
  readonly privateFile: string
  readonly format: (privateKey: KeyObject) => string
}

const derBase64 = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "der" }).toString("base64")

const signInPagesKey: KeyPair = {
  name: "login-client",
  publicFile: `${secretsDirectory}/login-client.pub`,
  privateFile: `${loginDirectory}/login-client.key`,
  format: (key) => key.export({ type: "pkcs8", format: "pem" }).toString(),
}

/** What each key is for: ADR-0241, ADR-0242, and ADR-0243. The emergency issuer has only the first. */
const keyPairs: ReadonlyArray<KeyPair> = isEmergency
  ? [signInPagesKey]
  : [
      signInPagesKey,
      {
        name: "sign-in-rules",
        publicFile: `${secretsDirectory}/sign-in-rules.pub`,
        privateFile: `${apiDirectory}/rules.env`,
        format: (key) => `TUMAATA_ZITADEL_RULES_KEY=${derBase64(key)}\n`,
      },
      {
        name: "sign-in-history",
        publicFile: `${secretsDirectory}/sign-in-history.pub`,
        privateFile: `${historyDirectory}/history.env`,
        format: (key) => `TUMAATA_ZITADEL_HISTORY_KEY=${derBase64(key)}\n`,
      },
      {
        name: "operator",
        publicFile: `${secretsDirectory}/operator.pub`,
        privateFile: operatorKeyFile,
        format: derBase64,
      },
    ]

/** ZITADEL's configuration says what the holder of the private half may do. */
const writeKeyPair = async ({ publicFile, privateFile, format }: KeyPair) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 })

  // The private half goes last: without it the next start makes a new pair.
  await write(publicFile, publicKey.export({ type: "spki", format: "pem" }).toString(), 0o600)
  await write(privateFile, format(privateKey), 0o600)
}

const cookieFile = `${loginDirectory}/.env`
const cookieSetting = "ZITADEL_SESSION_COOKIE_SECRET="
const newCookieSecret = () => randomBytes(32).toString("base64url")

/** When each secret was made, for the process that reminds people to replace it (ADR-0243). */
const writeDates = async () => {
  const files = [
    ...keyPairs.map(({ name, privateFile }) => [name, privateFile] as const),
    ["login-cookie", cookieFile] as const,
  ]

  const dates = await Promise.all(
    files.map(async ([name, path]) => {
      const { mtime } = await stat(path)

      return `${isEmergency ? "emergency-" : ""}${name}=${mtime.toISOString().slice(0, 10)}`
    }),
  )

  const setting = isEmergency ? "TUMAATA_EMERGENCY_SECRET_DATES" : "TUMAATA_IDENTITY_SECRET_DATES"
  await write(datesFile, `${setting}="${dates.join(" ")}"\n`, 0o644)
}

const prepare = async () => {
  // Mixed character classes, for ZITADEL's default password policy.
  const password = `${randomBytes(18).toString("base64url")}-Aa1`
  const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString()

  // ZITADEL reads YAML, and JSON is YAML. It applies these steps on its first start only.
  const steps = {
    FirstInstance: {
      InstanceName: instanceName,
      PatPath: setupTokenFile,
      Org: {
        Name: projectName,
        Human: {
          UserName: required("TUMAATA_BOOTSTRAP_EMAIL"),
          FirstName: "tumaata",
          LastName: "Administrator",
          Email: { Address: required("TUMAATA_BOOTSTRAP_EMAIL"), Verified: true },
          Password: password,
          PasswordChangeRequired: true,
        },
        Machine: {
          Machine: { Username: "tumaata-setup", Name: "tumaata setup" },
          Pat: { ExpirationDate: nextYear },
        },
      },
    },
  }

  await writeOnce(`${secretsDirectory}/masterkey`, randomBytes(16).toString("hex"), 0o600)
  await writeOnce(cookieFile, `${cookieSetting}${newCookieSecret()}\n`, 0o600)
  await writeOnce(stepsFile, JSON.stringify(steps), 0o600)

  for (const pair of keyPairs) {
    if (!(await exists(pair.privateFile))) await writeKeyPair(pair)
  }

  await writeDates()
}

/** Replaces every key at once. The old ones work until ZITADEL and those who use them restart. */
const rotate = async () => {
  for (const pair of keyPairs) await writeKeyPair(pair)

  // The sign-in pages sign with the first and still accept the second, so nobody has to sign in again.
  const [current] = (await readFile(cookieFile, "utf8"))
    .trim()
    .replace(cookieSetting, "")
    .split(",")

  await write(cookieFile, `${cookieSetting}${newCookieSecret()},${current}\n`, 0o600)
  await writeDates()
  console.log("new keys are written; restart ZITADEL and the services that use it")
}

const Discovery = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  jwks_uri: Schema.String,
})

const Me = Schema.Struct({ user: Schema.Struct({ id: Schema.String }) })

const Users = Schema.Struct({
  result: Schema.optionalKey(Schema.Array(Schema.Struct({ userId: Schema.String }))),
})

const Projects = Schema.Struct({
  projects: Schema.optionalKey(Schema.Array(Schema.Struct({ projectId: Schema.String }))),
})

const Organization = Schema.Struct({ org: Schema.Struct({ id: Schema.String }) })
const CreatedProject = Schema.Struct({ projectId: Schema.String })

const CreatedApplication = Schema.Struct({
  oidcConfiguration: Schema.Struct({ clientId: Schema.String }),
})

type Request = <S extends Schema.ConstraintDecoder<unknown, never>>(
  schema: S,
  path: string,
  body?: Schema.Json,
  method?: "DELETE",
) => Promise<S["Type"]>

const answer = async (path: string, response: Response) => {
  const text = await response.text()

  if (!response.ok) throw new Error(`ZITADEL answered ${response.status} to ${path}: ${text}`)

  return text
}

const requestAs =
  (issuer: string, token: string): Request =>
  async (schema, path, body, method) => {
    const response = await fetch(`${issuer}${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: body === undefined ? null : JSON.stringify(body),
    })

    return Schema.decodeUnknownSync(Schema.fromJsonString(schema))(await answer(path, response))
  }

const findUser = async (request: Request, email: string) => {
  const found = await request(Users, "/zitadel.user.v2.UserService/ListUsers", {
    queries: [{ emailQuery: { emailAddress: email, method: "TEXT_QUERY_METHOD_EQUALS" } }],
  })

  const user = found.result?.[0]

  if (user === undefined) throw new Error(`ZITADEL has no user with the e-mail ${email}`)

  return user.userId
}

const findOrCreateProject = async (request: Request) => {
  const found = await request(Projects, "/zitadel.project.v2.ProjectService/ListProjects", {
    filters: [{ projectNameFilter: { projectName, method: "TEXT_FILTER_METHOD_EQUALS" } }],
  })

  const existing = found.projects?.[0]

  if (existing !== undefined) return existing.projectId
  const organization = await request(Organization, "/management/v1/orgs/me")

  const created = await request(
    CreatedProject,
    "/zitadel.project.v2.ProjectService/CreateProject",
    { organizationId: organization.org.id, name: projectName },
  )

  return created.projectId
}

/**
 * A run that stopped before the settings were written leaves an application behind. It is public and
 * holds no secret, so the next run adds another one.
 */
const createApplication = async (request: Request, projectId: string, redirectUri: string) => {
  const created = await request(
    CreatedApplication,
    "/zitadel.application.v2.ApplicationService/CreateApplication",
    {
      projectId,
      name: `tumaata web ${new Date().toISOString()}`,
      oidcConfiguration: {
        redirectUris: [redirectUri],
        responseTypes: ["OIDC_RESPONSE_TYPE_CODE"],
        grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
        applicationType: "OIDC_APP_TYPE_USER_AGENT",
        authMethodType: "OIDC_AUTH_METHOD_TYPE_NONE",
        accessTokenType: "OIDC_TOKEN_TYPE_JWT",
        // ZITADEL refuses a redirect to plain HTTP otherwise.
        developmentMode: redirectUri.startsWith("http:"),
      },
    },
  )

  return created.oidcConfiguration.clientId
}

const SecondFactors = Schema.Struct({ result: Schema.optionalKey(Schema.Array(Schema.String)) })

/** A code from an app can be phished; a security key or passkey cannot (ADR-0169 decision 8). */
const allowOnlySecurityKeys = async (request: Request) => {
  const path = "/admin/v1/policies/login/second_factors"
  const { result = [] } = await request(SecondFactors, `${path}/_search`, {})

  for (const factor of result.filter((name) => name !== "SECOND_FACTOR_TYPE_U2F")) {
    await request(Schema.Struct({}), `${path}/${factor}`, undefined, "DELETE")
  }
}

/** The first administrator of the normal issuer becomes the first account of tumaata. */
const bootstrapSettings = (issuer: string, email: string, administratorId: string) =>
  isEmergency
    ? {}
    : {
        TUMAATA_AUTH_PROFILE: "oidc",
        TUMAATA_BOOTSTRAP_EMAIL: email,
        TUMAATA_BOOTSTRAP_EXTERNAL_ISSUER: issuer,
        TUMAATA_BOOTSTRAP_EXTERNAL_SUBJECT: administratorId,
      }

const register = async (issuer: string, request: Request) => {
  const redirectUri = required("TUMAATA_OIDC_REDIRECT_URI")
  const email = required("TUMAATA_BOOTSTRAP_EMAIL")
  const discovery = await request(Discovery, "/.well-known/openid-configuration")

  if (discovery.issuer !== issuer) throw new Error(`ZITADEL names itself ${discovery.issuer}`)
  const administratorId = await findUser(request, email)
  const projectId = await findOrCreateProject(request)
  const clientId = await createApplication(request, projectId, redirectUri)

  const settings = {
    [`${prefix}_ISSUER_URL`]: issuer,
    [`${prefix}_AUDIENCE`]: projectId,
    [`${prefix}_CLIENT_ID`]: clientId,
    [`${prefix}_AUTHORIZATION_ENDPOINT`]: discovery.authorization_endpoint,
    [`${prefix}_TOKEN_ENDPOINT`]: discovery.token_endpoint,
    [`${prefix}_JWKS_URI`]: discovery.jwks_uri,
    [`${prefix}_REDIRECT_URI`]: redirectUri,
    [`${prefix}_SCOPES`]: `openid profile email urn:zitadel:iam:org:project:id:${projectId}:aud`,
    ...bootstrapSettings(issuer, email, administratorId),
  }

  await writeOnce(
    settingsFile,
    Object.entries(settings)
      .map(([name, value]) => `${name}="${value}"\n`)
      .join(""),
    0o644,
  )
}

const configure = async () => {
  if (!(await exists(setupTokenFile))) return
  const issuer = required("TUMAATA_OIDC_ISSUER_URL")
  const request = requestAs(issuer, (await readFile(setupTokenFile, "utf8")).trim())

  if (isEmergency) await allowOnlySecurityKeys(request)

  if (!(await exists(settingsFile))) await register(issuer, request)

  // The setup account may administer all of ZITADEL and has nothing left to do.
  const me = await request(Me, "/auth/v1/users/me")
  await request(Schema.Struct({}), "/zitadel.user.v2.UserService/DeleteUser", {
    userId: me.user.id,
  })
  await rm(setupTokenFile)
}

const Steps = Schema.Struct({
  FirstInstance: Schema.Struct({
    Org: Schema.Struct({ Human: Schema.Struct({ Password: Schema.String }) }),
  }),
})

/** Prints the first password of the administrator, which ZITADEL has them replace at sign-in. */
const password = async () => {
  const steps = Schema.decodeUnknownSync(Schema.fromJsonString(Steps))(
    await readFile(stepsFile, "utf8"),
  )

  console.log(steps.FirstInstance.Org.Human.Password)
}

const base64UrlJson = (value: Schema.Json) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

/** The way back in when the only administrator is locked out. */
const unlock = async () => {
  const issuer = required("TUMAATA_OIDC_ISSUER_URL")
  const email = process.argv[3] ?? required("TUMAATA_BOOTSTRAP_EMAIL")
  const user = "tumaata-operator"
  const issuedAt = Math.floor(Date.now() / 1_000)

  const claims = { iss: user, sub: user, aud: issuer, iat: issuedAt, exp: issuedAt + 60 }
  const signed = `${base64UrlJson({ alg: "RS256", typ: "JWT" })}.${base64UrlJson(claims)}`

  const signature = createSign("RSA-SHA256")
    .update(signed)
    .sign({
      key: Buffer.from(await readFile(operatorKeyFile, "utf8"), "base64"),
      type: "pkcs8",
      format: "der",
    })

  const request = requestAs(issuer, `${signed}.${signature.toString("base64url")}`)
  const userId = await findUser(request, email)
  await request(Schema.Struct({}), "/zitadel.user.v2.UserService/UnlockUser", { userId })
  console.log(`${email} can sign in again`)
}

const commands = { prepare, configure, password, unlock, rotate }
const command = process.argv[2]

if (
  command !== "prepare" &&
  command !== "configure" &&
  command !== "password" &&
  command !== "unlock" &&
  command !== "rotate"
) {
  throw new Error("usage: entry-identity.ts prepare|configure|password|rotate|unlock [e-mail]")
}

await commands[command]()
