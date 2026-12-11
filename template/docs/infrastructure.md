# Infrastructure

Where `__PROJECT_NAME__` runs. The layout follows the core's
[infrastructure model](https://github.com/luantran069/project-os-core/tree/master/infrastructure);
the provider guide there has the exact procedure. This file records what actually
exists. Environment variables are listed by **name only**: values stay in the
provider's secret store.

TODO(owner): choose the provider (`dokploy` or `aws`, see the core's
[choosing a provider](https://github.com/luantran069/project-os-core/tree/master/infrastructure#choosing-a-provider)),
set `infrastructure.provider` in `project.yaml`, and fill in this file once the
services exist.

## Provider

| Item                        | Value                                                     |
| --------------------------- | --------------------------------------------------------- |
| Provider and version        | TODO(owner): for example Dokploy v0.31.8                  |
| Dashboard / API base URL    | TODO(owner)                                               |
| Credentials                 | Name of the variable in the ignored `.env`, never a value |
| Project name and ID         | TODO(owner)                                               |
| Environments and IDs        | `production`                                              |
| Service name prefix (slug)  | `__PROJECT_SLUG__`                                        |
| Who terminates TLS          | TODO(owner): the provider or an edge proxy                |
| Last read from the provider | TODO(owner): date                                         |

## Services

| Role     | Name                        | Provider ID | Source (Dockerfile, context, stage) | Domain → port | Redeploys on | Environment (names) |
| -------- | --------------------------- | ----------- | ----------------------------------- | ------------- | ------------ | ------------------- |
| database | `__PROJECT_SLUG__-postgres` |             |                                     | none          | manual       |                     |
| api      | `__PROJECT_SLUG__-api`      |             |                                     |               |              |                     |
| worker   | `__PROJECT_SLUG__-worker`   |             |                                     | none          |              |                     |
| web      | `__PROJECT_SLUG__-web`      |             |                                     |               |              |                     |

Remove the roles the product does not use and add any others, such as `board`.

## Secret files and storage

- Mounted secret files (name, mount path, which service):
- Object storage (provider, bucket name, region):

## Backups

- Destination, schedule, retention:
- Last restore test (date, result):

## Owner actions outside the provider API

DNS records, firewall ports and third-party consoles (OAuth origins, storage CORS)
that the owner must set by hand.

## Changes

| Date | Change | By  |
| ---- | ------ | --- |
