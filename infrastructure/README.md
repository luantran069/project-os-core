# Infrastructure

How a Project OS product is laid out where it runs, independent of the hosting
provider. Each provider has its own guide that maps this model onto that provider's
objects and API. Read this file first, then the guide for the project's
`infrastructure.provider` in `project.yaml`.

Each project chooses one provider, with `--infrastructure <provider>` when it is
created or later in `project.yaml`:

| `provider` | Guide                    | Status                                                         |
| ---------- | ------------------------ | -------------------------------------------------------------- |
| `dokploy`  | [dokploy.md](dokploy.md) | In use; drawn from the Always-With-You project (December 2026) |
| `aws`      | [aws.md](aws.md)         | Written and CLI-checked; no project runs on it yet             |
| others     | Not written yet          | Add one with [Adding a provider](#adding-a-provider)           |

## Choosing a provider

The owner decides; an agent can lay out the trade-offs with this table and the
project's expected traffic, team and budget.

| Consideration      | Dokploy                                                         | AWS                                                                 |
| ------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------- |
| What you run       | One server (VPS) you maintain, with Dokploy on it               | Managed services; no server to patch for ECS Fargate and RDS        |
| Cost shape         | The server's fixed price, shared by all projects on it          | Per resource; load balancer, database and NAT are billed while idle |
| Deploys            | Dokploy builds from Git on push                                 | CI builds images, pushes to ECR and updates ECS                     |
| Scaling and uptime | Limited to the server; one machine is a single point of failure | Multiple availability zones, autoscaling                            |
| Database backups   | Configure a destination yourself                                | Automated RDS backups and point-in-time restore                     |
| Setup effort       | Low: one API, minutes per service                               | Higher: network, IAM, load balancer, certificates                   |
| Good fit           | Early products, prototypes, low traffic, tight budget           | Products that need availability, compliance or growth headroom      |

A project can start on one provider and move later: the model, the service roles
and the `docs/infrastructure.md` record stay the same, so a move is a new provider
procedure plus a data migration.

What belongs where:

- **Here (public core):** the model, rules and procedures that apply to every
  project. Never put hosts, domains, account names, IDs or secrets here.
- **In the project:** `docs/infrastructure.md` (from the template) records the
  provider, the actual services, their IDs, domains and environment variable
  **names**. Values stay in the provider's secret store.

## The model

A **product** gets one isolated **project** on the provider, holding one or more
**environments** (`production` first; add `staging` only when the owner asks).
Inside an environment, every deployable process is its own **service**, with one
of these roles:

| Role       | What it is                                                         | Public entry   | Example name       |
| ---------- | ------------------------------------------------------------------ | -------------- | ------------------ |
| `database` | Managed database service (PostgreSQL by default) with a volume     | Never          | `<slug>-postgres`  |
| `api`      | HTTP API; applies database migrations on start                     | Yes, HTTPS     | `<slug>-api`       |
| `worker`   | Background process with no port: queues, media, push notifications | Never          | `<slug>-worker`    |
| `web`      | Website: static build served by a web server, proxies `/api`       | Yes, HTTPS     | `<slug>-web`       |
| `board`    | The Project OS board for the owner ([board](../docs/board.md))     | Yes, protected | `<slug>-board`     |
| `special`  | Anything the standard roles cannot do, such as a UDP relay         | Only if needed | `<slug>-<purpose>` |

`<slug>` is a short prefix for the product (for example `awy` for
Always-With-You). Name every service `<slug>-<role>`, and add a suffix for a second
service with the same role (`<slug>-worker-media`).

```mermaid
flowchart LR
  B[Browser] -->|web domain| W[slug-web]
  M[Mobile apps] -->|api domain| A[slug-api]
  W -->|/api| A
  A --> D[(slug-postgres)]
  K[slug-worker] --> D
  K --> P[Push / external providers]
  A --> S[(Object storage)]
  K --> S
```

## Rules

1. **One project per product, one service per process.** Processes that share
   code build from the same repository and Dockerfile with different build
   stages (`api`, `worker`), not from separate repositories.
2. **Deploy from the repository.** Each service builds from the project's
   repository and default branch. Limit each service's redeploys to its own paths
   (for example `backend/**` for api and worker, `web/**` for web).
3. **The database is a managed service, not a container inside an app.** Apps use
   its internal address on the provider's private network. It has no public port
   unless the owner needs one, and then only behind a VPN or an IP allowlist.
4. **Public domains only on entry points** (web, api, board), always HTTPS.
   Workers and databases have none.
5. **Secrets live in the provider:** values in each service's environment, secret
   files (service-account JSON, signing keys) mounted read-only. Never in the
   image or the repository. Build-time values (`VITE_*` and similar) end up in
   public assets, so they never hold secrets.
6. **No dropped requests on redeploy.** HTTP services start the new container,
   wait for its health check, then stop the old one. Workers get a long stop grace
   period, and every job is idempotent and safe to run again after a kill.
7. **Budget database connections.** Old and new containers run together during a
   redeploy, so the database's connection limit must cover both. A typical
   starting point is about 32 for the API and 4 per worker.
8. **Large files go to object storage**, not to service volumes. The database's
   volume is the only persistent volume.
9. **Backups from day one.** Schedule database backups to storage outside the
   server and restore once before there is real data.
10. **Release order:** database, then api and workers (migrations stay
    compatible with the running version), then web, then the rest.

## Inputs to collect

Ask the owner for each value before creating anything. Do not invent domains, app
IDs, credentials, sizes or schedules.

| Input                                         | Notes                                                            |
| --------------------------------------------- | ---------------------------------------------------------------- |
| Provider and its access                       | For example a Dokploy URL and API key, kept in an ignored `.env` |
| Project name and slug                         | The slug prefixes every service                                  |
| Repository and branch                         | The provider must have read access                               |
| Services needed                               | Drop roles the product does not use                              |
| Per service: Dockerfile, context, build stage | Must match the repository                                        |
| Per service: container port and domain        | DNS must point at the provider before HTTPS works                |
| Who terminates TLS                            | The provider, or an edge proxy such as Cloudflare                |
| Database engine, version, name and user       | Generate the password; never print it                            |
| Environment variable names and secret files   | Values come from the owner through a private channel, not chat   |
| Backup destination, schedule and retention    |                                                                  |

## Procedure

The provider guide gives the exact calls. The order is the same everywhere:

1. Check access: the credentials see the expected account, and the repository
   is reachable.
2. Look up existing resources by name. Never create a duplicate; if a step fails,
   stop and report instead of deleting and retrying.
3. Create the project and environment.
4. Create and start the database. Read its internal address from the provider.
5. Create each service: source, build settings, environment, secret files, update
   strategy.
6. Add domains to entry points.
7. Create special services, and list for the owner what the API cannot do (DNS,
   firewall ports).
8. Configure backups.
9. Deploy in release order and verify.
10. Record the result in the project's `docs/infrastructure.md`.

## Verification

A deployment is done only when each service's latest deployment succeeded, public
health routes return 200 over HTTPS, the website loads without CORS errors, and
workers log no startup errors. A successful API call does not prove any of these.
Report every check that did not run.

## Safety rules for agents

- Creating or changing infrastructure is outward-facing and follows the `deploy`
  module's autonomy in `project.yaml`. Production changes wait for gate G3 unless
  `gates.release` is `auto`.
- Read-only calls are always allowed. Never delete, stop or restart a service, and
  never touch another project's resources, unless the owner asks for that action.
- Provider responses often contain secrets (environment values, passwords, mounted
  file contents, Git tokens). Extract the fields you need before printing anything.
  Never commit, log or paste a secret.
- A drawn-from project is a reference, not a source of truth for a new project.
  Copy its pattern, never its hosts, IDs or secrets.

## Adding a provider

Write `infrastructure/<provider>.md` with:

1. How each role in [the model](#the-model) maps onto the provider's objects.
2. Access: where credentials come from, how to check them, what responses can leak.
3. The [procedure](#procedure) as exact calls, checked against the provider's own
   API reference, with the provider version and date you checked.
4. Provider-specific defaults that break the rules (for example, stopping the old
   container before starting the new one), and how to fix them.
5. Known gaps in the project the guide was drawn from.

Then add the provider to the tables at the top and to `infrastructureProviders` in
[`scripts/new-project.mjs`](../scripts/new-project.mjs).
