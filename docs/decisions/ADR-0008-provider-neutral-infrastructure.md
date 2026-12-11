# ADR-0008: Infrastructure is a provider-neutral model with one guide per provider

- Status: accepted
- Date: 2026-12-11
- Decided by: Luan Tran (owner), who asked for the Always-With-You Dokploy layout to
  become the core's starting point for new projects, with Dokploy as one kind of
  infrastructure. Drafted by Claude.

## Context

Always-With-You runs on Dokploy as one project with a database service and one
application per process (api, worker, web, board), plus a Compose service for a
host-network relay. New projects should start from that layout, and agents should
be able to create it through the provider's API. Dokploy is the provider in use
today, but projects may run elsewhere later, and the core is public.

## Decision

- `infrastructure/README.md` holds the provider-neutral model: service roles,
  naming (`<slug>-<role>`), rules, inputs to collect, procedure order, verification
  and safety rules for agents.
- `infrastructure/<provider>.md` maps the model onto one provider. The owner asked
  for a choice of providers: Dokploy (API calls checked against its OpenAPI
  document) and AWS (ECS Fargate, RDS, ALB; CLI commands checked against the AWS
  CLI) are the first two, and `infrastructure/README.md` compares them.
- Each project chooses one: `new-project --infrastructure <provider>` writes
  `infrastructure.provider` in `project.yaml` (default `null`) and accepts only
  providers with a guide. The check accepts any lowercase name and warns when the
  core has no guide for it.
- Each project records its actual services, IDs and environment variable names in
  `docs/infrastructure.md`, from the template. Hosts, IDs and secrets never go into
  the core.

## Consequences

- A new provider is a new guide plus one entry in `infrastructureProviders`; the
  model and the project record stay the same.
- Existing projects are unaffected until they add the field and the record.
- Creating infrastructure stays behind the `deploy` module's autonomy and gate G3.
  The guides describe how, not permission.
