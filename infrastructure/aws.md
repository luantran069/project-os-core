# AWS

How to lay out a product on Amazon Web Services, following the provider-neutral
[infrastructure model](README.md). Read that first.

This guide uses containers on **ECS Fargate** behind one **Application Load
Balancer**, **RDS for PostgreSQL**, **ECR** for images and **Secrets Manager** for
secrets. AWS CLI commands and options were checked against `aws-cli/2.36.2` help in
December 2026. No project runs on AWS with this guide yet: the first project to use
it should record what differed in its `memory/learnings.md` and propose fixes here.

## Roles on AWS

| Role       | AWS resources                                                                                 | Notes                                                                            |
| ---------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| project    | Tag `Project=<slug>` on every resource, names prefixed `<slug>-`; ideally its own AWS account | A separate account (AWS Organizations) isolates cost and access best             |
| env        | One VPC per environment, tag `Environment=production`                                         | Add `staging` only when the owner asks                                           |
| `database` | RDS PostgreSQL in private subnets, `--no-publicly-accessible`, encrypted, automated backups   | Master password managed by RDS in Secrets Manager                                |
| `api`      | ECS Fargate service, image in ECR, target group on the shared ALB, host-header rule           | Circuit breaker with rollback, 100 % / 200 % for start-first deploys             |
| `worker`   | ECS Fargate service with no load balancer                                                     | `stopTimeout` is **at most 120 s** on Fargate, so jobs must survive being killed |
| `web`      | ECS Fargate service (nginx image) behind the ALB                                              | A static site can also be S3 + CloudFront; that needs its own `/api` routing     |
| `board`    | ECS Fargate service behind the ALB                                                            | See [board](../docs/board.md)                                                    |
| `special`  | Decide per case: UDP needs a Network Load Balancer or a small EC2 instance with an Elastic IP | Ask the owner; there is no single default                                        |
| TLS, DNS   | ACM certificate (DNS validation) on the ALB's HTTPS listener; Route 53 or the owner's DNS     | HTTP listener only redirects to HTTPS                                            |
| Storage    | S3 bucket per project, private, CORS only for the web origin                                  |                                                                                  |
| Logs       | One CloudWatch log group per service, with a retention period                                 | The default is to keep logs forever                                              |

Differences from a Dokploy project:

- **AWS does not build from Git.** CI (for example GitHub Actions with an OIDC role,
  no long-lived keys) builds each image, pushes it to ECR and updates the ECS
  service. Limit each workflow to its service's paths, as Dokploy's watch paths do.
- **Secret files** (service-account JSON, signing keys) cannot be mounted from
  Secrets Manager. Inject the content as a secret environment variable and let the
  entrypoint write it to `/run/secrets/<name>` at start, or use EFS.
- **Fixed costs.** The ALB, RDS and any NAT gateway are billed while idle. Tasks in
  private subnets need a NAT gateway or VPC endpoints to reach ECR, Secrets Manager
  and the internet; public subnets with `assignPublicIp` avoid that cost but expose
  task IPs (security groups must then allow only the ALB). The owner chooses; check
  the AWS Pricing Calculator before creating anything.

## Access

- Use an IAM Identity Center (SSO) profile or a dedicated IAM role, never the root
  user and never keys in the repository. Select it with `AWS_PROFILE` and
  `AWS_REGION` in the shell or the ignored `.env`.
- Check who you are before writing: `aws sts get-caller-identity`. Confirm the
  account ID with the owner.
- Least privilege: the agent's role needs only the services below; the ECS task
  execution role reads only this project's ECR repositories, log groups and
  secrets (`<slug>/*`).
- Output can contain secrets: `secretsmanager get-secret-value`,
  `ecs describe-task-definition` (plain environment values) and RDS connection
  details. Use `--query` to select fields and never print secret values.

## Procedure

Follow the [general procedure](README.md#procedure): look up each name first,
stop on the first failure, and record every ID and ARN. `<slug>`, `<region>` and
IDs below are placeholders.

### 1. Check access and look up existing resources

```sh
aws sts get-caller-identity --query Account --output text
aws resourcegroupstaggingapi get-resources --tag-filters Key=Project,Values=<slug> \
  --query 'ResourceTagMappingList[].ResourceARN'
aws ec2 describe-vpcs --filters Name=tag:Project,Values=<slug> --query 'Vpcs[].VpcId'
```

### 2. Network

Create the VPC with two public and two private subnets in two availability zones
(the VPC console's "VPC and more" does this in one step), tagged `Project=<slug>`.
Then one security group per tier:

```sh
aws ec2 create-security-group --group-name <slug>-alb --description "<slug> load balancer" \
  --vpc-id <vpc> --tag-specifications 'ResourceType=security-group,Tags=[{Key=Project,Value=<slug>}]'
# Repeat for <slug>-app (tasks) and <slug>-db, then allow only the next tier in:
aws ec2 authorize-security-group-ingress --group-id <app-sg> --protocol tcp --port 8787 --source-group <alb-sg>
aws ec2 authorize-security-group-ingress --group-id <db-sg>  --protocol tcp --port 5432 --source-group <app-sg>
```

The ALB group allows 80 and 443 from the internet; the database group allows only
the app group.

### 3. Database

```sh
aws rds create-db-subnet-group --db-subnet-group-name <slug>-db \
  --db-subnet-group-description "<slug> database" --subnet-ids <private-a> <private-b> \
  --tags Key=Project,Value=<slug>
aws rds create-db-instance --db-instance-identifier <slug>-postgres \
  --engine postgres --engine-version <version> --db-instance-class <class> \
  --allocated-storage <gb> --storage-encrypted --db-name <db_name> \
  --master-username <db_user> --manage-master-user-password \
  --no-publicly-accessible --db-subnet-group-name <slug>-db \
  --vpc-security-group-ids <db-sg> --backup-retention-period <days> \
  --deletion-protection --copy-tags-to-snapshot --tags Key=Project,Value=<slug>
aws rds wait db-instance-available --db-instance-identifier <slug>-postgres
aws rds describe-db-instances --db-instance-identifier <slug>-postgres \
  --query 'DBInstances[0].[Endpoint.Address,MasterUserSecret.SecretArn]'
```

Ask the owner for the engine version, instance class, storage and backup
retention. RDS keeps the master password in Secrets Manager; apps get
`DATABASE_URL` from a separate secret built from it, or from a dedicated app user.
Prefer `sslmode=verify-full` with the RDS CA bundle.

### 4. Shared resources

```sh
aws ecs create-cluster --cluster-name <slug> --settings name=containerInsights,value=enabled \
  --tags key=Project,value=<slug>
aws ecr create-repository --repository-name <slug>/api --image-tag-mutability IMMUTABLE \
  --image-scanning-configuration scanOnPush=true --tags Key=Project,Value=<slug>
aws logs create-log-group --log-group-name /<slug>/api --tags Project=<slug>
aws logs put-retention-policy --log-group-name /<slug>/api --retention-in-days <days>
aws secretsmanager create-secret --name <slug>/api/DATABASE_URL --secret-string file://<private-file> \
  --tags Key=Project,Value=<slug>
```

Repeat the repository, log group and secrets per service. Read secret values from
a private file or the owner's input, never from the command line history or chat.

Roles: a **task execution role** (trusts `ecs-tasks.amazonaws.com`, has
`arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy`, plus
`secretsmanager:GetSecretValue` on `<slug>/*`) and, per service, a **task role**
with only what the code calls (for example the S3 bucket). Create them with
`aws iam create-role`, `attach-role-policy` and `put-role-policy`.

### 5. Load balancer, certificate and domains

```sh
aws acm request-certificate --domain-name <web-domain> --subject-alternative-names <api-domain> \
  --validation-method DNS --tags Key=Project,Value=<slug>
aws acm describe-certificate --certificate-arn <cert> \
  --query 'Certificate.DomainValidationOptions[].ResourceRecord'   # owner adds these DNS records
aws elbv2 create-load-balancer --name <slug> --type application --scheme internet-facing \
  --subnets <public-a> <public-b> --security-groups <alb-sg> --tags Key=Project,Value=<slug>
aws elbv2 create-target-group --name <slug>-api --protocol HTTP --port 8787 --vpc-id <vpc> \
  --target-type ip --health-check-path /ready --tags Key=Project,Value=<slug>
aws elbv2 create-listener --load-balancer-arn <alb> --protocol HTTPS --port 443 \
  --certificates CertificateArn=<cert> --ssl-policy <policy> \
  --default-actions Type=fixed-response,FixedResponseConfig='{StatusCode=404}'
aws elbv2 create-rule --listener-arn <https-listener> --priority 10 \
  --conditions Field=host-header,Values=<api-domain> \
  --actions Type=forward,TargetGroupArn=<api-tg>
```

Add a port 80 listener that redirects to HTTPS, and a rule and target group per
public service. Point each domain at the ALB (Route 53 alias, or a CNAME at the
owner's DNS).

### 6. Task definitions and services

Register one task definition per service with `aws ecs register-task-definition
--cli-input-json file://<slug>-api.json`. Keep these files in the project's
repository, with secret **ARNs** only:

```json
{
  "family": "<slug>-api",
  "requiresCompatibilities": ["FARGATE"],
  "networkMode": "awsvpc",
  "cpu": "<cpu>",
  "memory": "<memory>",
  "executionRoleArn": "<execution-role>",
  "taskRoleArn": "<api-task-role>",
  "containerDefinitions": [
    {
      "name": "api",
      "image": "<account>.dkr.ecr.<region>.amazonaws.com/<slug>/api:<git-sha>",
      "portMappings": [{ "containerPort": 8787 }],
      "environment": [{ "name": "PORT", "value": "8787" }],
      "secrets": [
        {
          "name": "DATABASE_URL",
          "valueFrom": "<secret-arn-for-slug/api/DATABASE_URL>"
        }
      ],
      "stopTimeout": 30,
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/<slug>/api",
          "awslogs-region": "<region>",
          "awslogs-stream-prefix": "api"
        }
      }
    }
  ]
}
```

```sh
aws ecs create-service --cluster <slug> --service-name <slug>-api --task-definition <slug>-api \
  --desired-count 1 --launch-type FARGATE \
  --network-configuration 'awsvpcConfiguration={subnets=[<private-a>,<private-b>],securityGroups=[<app-sg>],assignPublicIp=DISABLED}' \
  --load-balancers targetGroupArn=<api-tg>,containerName=api,containerPort=8787 \
  --deployment-configuration 'deploymentCircuitBreaker={enable=true,rollback=true},maximumPercent=200,minimumHealthyPercent=100' \
  --health-check-grace-period-seconds 60 --propagate-tags SERVICE --tags key=Project,value=<slug>
```

- **worker:** no `portMappings`, no `--load-balancers`, `stopTimeout` up to `120`.
- **web, board:** their own target group, rule and port (80, 8080).
- `minimumHealthyPercent=100` with `maximumPercent=200` starts the new task, waits
  for the target group health check, then stops the old one: the model's
  zero-downtime rule. The circuit breaker rolls back a deploy that never gets
  healthy.

### 7. Backups

RDS automated backups follow `--backup-retention-period`. Test a restore into a
new instance before there is real data, then delete the copy with the owner's
approval:

```sh
aws rds restore-db-instance-to-point-in-time --source-db-instance-identifier <slug>-postgres \
  --target-db-instance-identifier <slug>-restore-test --use-latest-restorable-time \
  --db-subnet-group-name <slug>-db --vpc-security-group-ids <db-sg>
```

For backups that survive the account, ask the owner about AWS Backup with a copy to
another account or region.

### 8. Deploy and verify

CI pushes an image tagged with the Git commit, registers a new task definition
revision and runs:

```sh
aws ecs update-service --cluster <slug> --service <slug>-api --task-definition <slug>-api:<revision>
aws ecs wait services-stable --cluster <slug> --services <slug>-api
aws ecs describe-services --cluster <slug> --services <slug>-api \
  --query 'services[0].deployments[].[status,rolloutState,runningCount]'
curl -fsS https://<api-domain>/ready
```

Deploy in release order and verify as in [the model](README.md#verification).
Then fill in the project's `docs/infrastructure.md`, with ARNs and names but no
secret values.

## Not covered yet

- Infrastructure as code. Once a project's layout settles, move it into
  CloudFormation, CDK or Terraform in the project's repository so it can be
  reviewed and recreated; this guide's CLI steps are the first pass.
- Autoscaling, WAF, and a CI workflow template for building and deploying.
