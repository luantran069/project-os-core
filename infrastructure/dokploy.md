# Dokploy

How to lay out a product on [Dokploy](https://dokploy.com) through its API,
following the provider-neutral [infrastructure model](README.md). Read that first.

Drawn from the Always-With-You project, whose layout was read through the Dokploy
API in December 2026. Endpoint names and required fields were checked against
Dokploy `v0.31.8`'s own OpenAPI document. Check again before relying on a field
in a different version.

## Roles on Dokploy

| Role       | Dokploy object                 | Settings                                                                                     |
| ---------- | ------------------------------ | -------------------------------------------------------------------------------------------- |
| project    | Project                        | One per product                                                                              |
| `database` | Database → PostgreSQL          | Image such as `postgres:18`, named volume, **no external port**                              |
| `api`      | Application (Dockerfile build) | Dockerfile + context, build stage `api`, domain, zero-downtime update config                 |
| `worker`   | Application (Dockerfile build) | Same Dockerfile and context, build stage `worker`, no domain, stop grace period, file mounts |
| `web`      | Application (Dockerfile build) | `web/Dockerfile`, context `web`, public `VITE_*` as build arguments, domain on port 80       |
| `board`    | Application (Dockerfile build) | Dockerfile `.project-os/board/Dockerfile`, context `.`, see [board](../docs/board.md)        |
| `special`  | Compose                        | Only for what an Application cannot do, such as a TURN relay with `network_mode: host`       |

The reference project, by role:

| Service    | Build                                                      | Domain → port | Redeploys on                     |
| ---------- | ---------------------------------------------------------- | ------------- | -------------------------------- |
| `postgres` | `postgres:18`, one named volume                            | none          | manual                           |
| `api`      | `backend/Dockerfile`, context `backend`, stage `api`       | API → 8787    | `backend/**`                     |
| `worker`   | `backend/Dockerfile`, context `backend`, stage `worker`    | none          | `backend/**`                     |
| `web`      | `web/Dockerfile`, context `web`                            | website → 80  | `web/**`                         |
| `board`    | `.project-os/board/Dockerfile`, context `.`                | board → 8080  | `project.yaml`, `.project-os/**` |
| `turn`     | Compose file in the repository, coturn on the host network | none (UDP)    | its compose file                 |

All Applications use the GitHub provider, the default branch, `triggerType: push`
and `autoDeploy: true`. Media lives in external object storage, so the only
persistent volume is the database's.

## Dokploy specifics

- **Internal names.** Dokploy gives each service an `appName` of the form
  `<project>-<service-without-dashes>-<random>`. Apps on the Dokploy network
  reach the database at
  `postgresql://<user>:<password>@<database appName>:5432/<database>`. Read the
  `appName` from `postgres.one`; do not guess it.
- **Stop-first by default.** Dokploy stops the old container before starting the
  new one, so every deploy causes 502s. On the api and web services set
  `updateConfigSwarm` to
  `{"Parallelism":1,"Delay":10000000000,"FailureAction":"rollback","Order":"start-first"}`
  (times are nanoseconds). The image's `HEALTHCHECK` decides when the new
  container is ready; Alpine images have `wget`, not `curl`.
- **Stop grace period.** Set `stopGracePeriodSwarm` on workers, in nanoseconds
  (`150000000000` is 150 s). Without it Docker kills the worker about 10 s after
  SIGTERM.
- **Secret files** are `file` mounts (`mounts.create`), for example at
  `/run/secrets/<name>`, readable by the image's non-root user.
- **Build-time values** go in `buildArgs` (public) or `buildSecrets`; changing
  them needs a redeploy.
- **TLS.** Use `certificateType: "letsencrypt"` when Dokploy terminates TLS, or
  `"none"` with `https: true` behind an edge proxy such as Cloudflare that holds
  the certificate.
- **Backups** need an S3 destination (`destination.all`); create one in the UI
  if none exists.

## Access

- **Base URL** `DOKPLOY_URL`: the dashboard URL, or `http://localhost:3000` on
  the Dokploy host. Endpoints are `$DOKPLOY_URL/api/<router>.<procedure>`.
- **Auth** header `x-api-key: $DOKPLOY_API_KEY`. Create the key under Profile →
  API/CLI. A key sees only its own user's and organization's projects: check with
  `project.all` before writing.
- Keep both in the project's ignored `.env` or the shell environment. Never commit
  the key, echo it, or put it on a logged command line.
- **Reads** are `GET` with query parameters, **writes** `POST` with a JSON body.
  The full schema is at `GET /api/settings.getOpenApiDocument`.
- **Responses contain secrets.** `project.all` and every `*.one` return
  environment values, database passwords, mounted file contents (private keys)
  and Git tokens. Extract fields before printing:

```sh
dok() { # dok GET router.proc 'query' | dok POST router.proc '{json}'
  if [ "$1" = GET ]; then
    curl -fsS -H "x-api-key: $DOKPLOY_API_KEY" "$DOKPLOY_URL/api/$2${3:+?$3}"
  else
    curl -fsS -X POST -H "x-api-key: $DOKPLOY_API_KEY" \
      -H 'content-type: application/json' --data "$3" "$DOKPLOY_URL/api/$2"
  fi
}
# Print only names and IDs:
dok GET project.all | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const p of JSON.parse(s))console.log(p.name,p.projectId)})'
```

## Procedure

Follow the [general procedure](README.md#procedure): look up each name before
creating it, stop on the first failure, and record every returned ID.

### 1. Check access

```sh
dok GET settings.getDokployVersion
dok GET project.all             # extract names and IDs only
dok GET github.githubProviders  # the githubId whose app can read the repository
```

### 2. Project and environment

```sh
dok POST project.create '{"name":"<Project Name>","description":"<one line>"}'
dok GET project.all   # the new projectId and its production environmentId
```

Add another environment with `environment.create` (`name`, `projectId`) only when
the owner asks.

### 3. Database

```sh
dok POST postgres.create '{
  "name":"<slug>-postgres","appName":"<slug>-postgres",
  "databaseName":"<db_name>","databaseUser":"<db_user>",
  "databasePassword":"<generated>","dockerImage":"postgres:18",
  "environmentId":"<environmentId>"}'
dok POST postgres.deploy '{"postgresId":"<postgresId>"}'
dok GET postgres.one 'postgresId=<postgresId>'   # read appName only
```

Generate the password with `openssl rand -hex 24` (hex needs no URL encoding) and
keep it out of logs.

### 4. Applications

For each of api, worker, web and board:

```sh
dok POST application.create '{"name":"<slug>-api","environmentId":"<environmentId>"}'

dok POST application.saveGithubProvider '{
  "applicationId":"<id>","githubId":"<githubId>",
  "owner":"<github-owner>","repository":"<repo>","branch":"<branch>",
  "buildPath":"/","triggerType":"push","watchPaths":["backend/**"]}'

dok POST application.saveBuildType '{
  "applicationId":"<id>","buildType":"dockerfile",
  "dockerfile":"backend/Dockerfile","dockerContextPath":"backend",
  "dockerBuildStage":"api","herokuVersion":null,"railpackVersion":null}'

dok POST application.saveEnvironment '{
  "applicationId":"<id>","createEnvFile":true,
  "env":"KEY=value\nOTHER=value","buildArgs":null,"buildSecrets":null}'

dok POST application.update '{
  "applicationId":"<id>","autoDeploy":true,
  "updateConfigSwarm":{"Parallelism":1,"Delay":10000000000,"FailureAction":"rollback","Order":"start-first"}}'
```

- **worker:** stage `worker`; in `application.update` use
  `"stopGracePeriodSwarm":150000000000` instead of `updateConfigSwarm`. Add secret
  files with
  `mounts.create` (`{"type":"file","serviceType":"application","serviceId":"<id>","filePath":"<name>","mountPath":"/run/secrets/<name>","content":"..."}`).
- **web:** no stage; public `VITE_*` values in `buildArgs` as `KEY=value` lines.
- **board:** see [board](../docs/board.md) for its variables.

Build `env` from values the owner supplied. Never write a secret into the
repository, the chat or a log.

### 5. Domains

```sh
dok POST domain.create '{
  "applicationId":"<id>","domainType":"application","host":"<domain>",
  "path":"/","port":8787,"https":true,"certificateType":"letsencrypt"}'
```

### 6. Special services (Compose)

```sh
dok POST compose.create '{"name":"<slug>-<purpose>","environmentId":"<environmentId>","composeType":"docker-compose","sourceType":"github"}'
dok POST compose.update '{
  "composeId":"<id>","githubId":"<githubId>","owner":"<github-owner>",
  "repository":"<repo>","branch":"<branch>","composePath":"./<path>/compose.yaml",
  "watchPaths":["<path>/compose.yaml"],"triggerType":"push","autoDeploy":true,
  "env":"KEY=value"}'
```

Host firewall ports (UDP ranges for a TURN relay) are outside the Dokploy API:
list them for the owner.

### 7. Backups

```sh
dok GET destination.all
dok POST backup.create '{
  "postgresId":"<postgresId>","databaseType":"postgres","database":"<db_name>",
  "destinationId":"<destinationId>","schedule":"<cron>","prefix":"<slug>/",
  "keepLatestCount":14,"enabled":true}'
```

Ask the owner for the schedule and retention (`keepLatestCount`), then run a test
restore.

### 8. Deploy and verify

```sh
dok POST application.deploy '{"applicationId":"<id>"}'
dok POST compose.deploy '{"composeId":"<id>"}'
dok GET deployment.all 'applicationId=<id>'   # extract status only
curl -fsS https://<api-domain>/ready
```

Deploy in release order and verify as in [the model](README.md#verification).
Then fill in the project's `docs/infrastructure.md`.

## Gaps in the reference project

Do not copy these:

- No database backups, and no backup destination on the server.
- No stop grace period on the worker.
- Zero-downtime update config on the api only, not on the web service.
- Leftover website variables after the site switched to proxying `/api`.
