# Terraform

Terraform modules that deploy the same pipeline as the CDK app in this
repository, for teams that manage their AWS accounts with Terraform. The CDK app
(`deploy.sh`) stays the primary path; both are built from the same sources and
released under the same tags.

```
terraform/
  modules/
    artifacts/          artifact S3 bucket, ECR repositories, CodeBuild projects that build a release
    pipeline/           everything the CDK app deploys (Lambdas, Step Functions, APIs, AgentCore, ...)
  examples/standalone/  root module that deploys both into one account (start here)
  tests/                terraform test files (mocked AWS provider) and the parity allowlist
```

## CDK or Terraform

| | CDK (`deploy.sh`) | Terraform (`terraform/`) |
|---|---|---|
| Builds code and images | on the machine that deploys (npm, Docker, FFmpeg download) | in your account, by the `artifacts` module's CodeBuild projects; Terraform runs need no Docker or npm |
| Secrets | filled from `parameters.json` by a script after deploy | written by Terraform as write-only values, never in state |
| Account-wide settings | behind `manageAccountSettings` (`ManageAccountSettings`) | behind `manage_account_settings` |
| Mimir registration | custom resource on every deploy | `aws_lambda_invocation`, on apply and destroy, behind `register_mimir_integrations` |
| Naming | fixed `msai-` prefix | `name_prefix` and `ssm_prefix`, so two copies fit in one account |

Both create the same resources with the same names (with `name_prefix =
"msai"`). Do not manage one deployment with both tools.

Shared sources: Lambda code (`lambda/`), agents (`agents/`), state machine
definitions (`state-machines/*.asl.json`, read by CDK and rendered by Terraform
with `templatefile`), Lottie templates (`graphics/templates/`) and the build
script (`scripts/build-artifacts.sh`).

## Modules

### `artifacts`

Creates the artifact bucket, one ECR repository per image and the CodeBuild
projects that check out this repository at a tag and run
`scripts/build-artifacts.sh`. A build writes:

```
s3://<artifact_bucket>/<version>/lambda/<lambda-key>.zip
s3://<artifact_bucket>/<version>/layers/<layer-key>.zip
s3://<artifact_bucket>/<version>/manifest.json
<repository>:<version>   (images)
```

Outputs: `bucket_id`, `bucket_arn`, `image_repository_urls` (by image key),
`codebuild_project_names`.

### `pipeline`

Main inputs (see `modules/pipeline/variables*.tf` for all of them, with
descriptions and validation):

| Input | Purpose |
|---|---|
| `name_prefix`, `ssm_prefix`, `tags` | naming and tags (every taggable resource gets `tags`) |
| `artifact_bucket`, `artifact_version` | which build to deploy; the module reads `<version>/manifest.json` |
| `artifact_manifest` | the manifest as an object instead (tests) |
| `mimir_instance`, `mimir_allowed_tenant`, `mimir_allowed_issuer`, `mimir_allowed_audience` | Mimir API and custom-action JWT checks |
| `manage_secret_values`, `mimir_api_key`, `saga_api_key`, `saga_api_url`, `secret_values_version` | API keys (write-only, see below) |
| `mimir_api_key_secret_arn`, `saga_api_key_secret_arn`, `saga_api_url_secret_arn`, `kms_key_arns` | reuse secrets that already exist instead (see [Existing secrets](#existing-secrets)) |
| `enable_saga_feeds` | deploy the Saga wire feeds (default `true`, CDK `enableSagaFeeds`; see [Saga feeds](#saga-feeds)) |
| `manage_account_settings` | account-wide singletons (see below) |
| `register_mimir_integrations`, `mimir_action_suffix` | Mimir custom actions and webhooks |
| `enable_mcp_gateway`, `mcp_gateway_target_name`, `alarm_sns_topic_arn`, `force_destroy` | MCP gateway (the target name prefixes every tool name; the default matches CDK), the failure alarms' SNS topic (null creates one, as CDK does), teardown |
| `summary_field_name`, `graphics_template_prefix`, `embeddings_filter_*`, `visibility_group_map` | the same options as the CDK context keys |
| `mimir_content_type_field_id`, `mimir_clip_type_field_id`, `mimir_raw_content_type_value`, `mimir_social_post_content_type_value` | your tenant's Mimir field IDs and content type values for clip classification and the Reframe social-post tag (CDK `mimirContentTypeFieldId` and the others; defaults `""`, `""`, `raw`, `02_social_post`). Field IDs are unique per tenant; an empty content type field ID turns off both steps, an empty clip type field ID turns off clip classification. See the main README, [Mimir metadata field IDs](../README.md#mimir-metadata-field-ids) |
| `source_media_bucket_arns` | customer media bucket ARNs (IAM wildcards allowed, e.g. `arn:aws:s3:::example-upload-*`) that Summarize, Chapterize, Embed and Rough Cut read the Mimir proxy, else the original, from in place (list both buckets), and that the Reframe actions read the original from in place: `s3:GetObject` on `<arn>/*` for seven Lambda roles and the MediaConvert service role only (CDK `sourceMediaBucketArns`; default `[]`, no grant). See the main README, [Customer-owned S3 media](../README.md#customer-owned-s3-media) |
| `video_model_id` | Bedrock model for Summarize, Chapterize and the Reframe Custom scene analysis (CDK `videoModelId`): `us.amazon.nova-pro-v1:0` (default) or `us.amazon.nova-2-lite-v1:0`; any other value is refused. The text-only calls stay on Nova Pro. With inference profiles on, those workflows get `<prefix>-<workflow>-nova-pro` or `-nova-2-lite` profiles |
| `agent_model_id` | Bedrock model the Rough Cut agent plans with (CDK `agentModelId`): `us.anthropic.claude-sonnet-4-6` (default), `us.anthropic.claude-sonnet-5-5`, `us.anthropic.claude-haiku-5-5`, `us.amazon.ergo-1.0` (the account needs Bedrock access to Ergo) or `us.anthropic.claude-opus-5-5` (Claude Opus 5.5; its thinking tokens count against the agent's 16,000 max tokens); any other value is refused. With inference profiles on, a model other than the default gets a `<prefix>-rough-cut-agent-model-<model>` profile |
| `staged_media_retention_days` | days staged media copies are kept (CDK `stagedMediaRetentionDays`; whole number, 1 or more, default 3): reframe outputs in the reframed-videos bucket, current and noncurrent versions, and the staged video copies under `videos/`, `summarizer/`, `chapterize/`, `vertical-reframe/`, `reframe-custom/` and `live-flat/` in the staging bucket. Transcripts, embeddings and other derived data keep 7 days |
| `headline_model_id` | Bedrock model that writes the Reframe + Graphics overlay lines (CDK `headlineModelId`): `us.amazon.nova-pro-v1:0` (default), `us.amazon.nova-2-lite-v1:0`, `us.openai.gpt-6.2-sol` or `us.anthropic.claude-haiku-5-5`; any other value is refused. With inference profiles on, the Reframe + Graphics and Reframe Custom workflows get a `<prefix>-reframe-graphics-<model>` and `<prefix>-reframe-custom-<model>` profile for it (`nova-pro`, `nova-2-lite`, `gpt-6-2-sol`, `haiku-5-5`) |
| `rough_cut_embed_concurrency` | how many clips the rough cut embeds at once when a story has clips with no embeddings (CDK `roughCutEmbedConcurrency`; integer 1-30, default 10). Each clip holds one Nova 2 Multimodal Embeddings async job for about 31 s, and Bedrock allows 30 such jobs per account and Region, shared with the `embed-video-content` state machine, so keep it well under 30 |
| `lambda_insights_layer_arn` | optional CloudWatch Lambda Insights layer for every zip-packaged app Lambda of the layer's architecture, plus `CloudWatchLambdaInsightsExecutionRolePolicy` on its role (the container-image Lambda is skipped) |
| `log_bucket_id`, `log_prefix` | optional S3 server access logging for every pipeline bucket, under `<log_prefix><bucket key>/` (S3 Vectors buckets have no access logging) |

Outputs include `api_urls`, `lambda_function_names`, `lambda_function_arns`,
`summarizer_handler_role_arn`, `chapterize_handler_role_arn`,
`video_to_s3_handler_role_arn`, `transcribe_handler_role_arn`,
`embedding_trigger_handler_role_arn`, `live_flatten_handler_role_arn`,
`vertical_reframe_handler_role_arn`, `reframe_custom_cmaf_handler_role_arn`,
`media_convert_role_arn` (for media bucket policies),
`bucket_names`, `table_names`, `secret_arns`, `ssm_parameter_names`,
`state_machine_arns`, `agent_runtime_arns`, the MCP gateway URL and Cognito
client id, and `mimir_registration_result`.

## Name length

`name_prefix` takes up to 32 characters in both modules and the example. A
physical name that would go over its AWS limit (Lambda and IAM role 64, S3
bucket 63, state machine 80, AgentCore runtime and memory 48, log delivery
60, Cognito domain 63) keeps its first characters and ends in 8 hex
characters of the full name's SHA-1, so it stays unique and the same on every
plan (`modules/pipeline/names.tf`). With a prefix of 10 characters or fewer
nothing is shortened: names are the CDK names with `msai` replaced, which is
what `scripts/tf-parity.js` matches on.

## Using the modules from your own root module

Reference the modules with a git source pinned to a release tag. Upgrading is
bumping `ref` in both blocks, building that tag, and setting `artifact_version`
to it.

```hcl
module "media_pipeline_artifacts" {
  source = "git::https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines.git//terraform/modules/artifacts?ref=vX.Y.Z"

  name_prefix = "media"
  tags        = { Team = "media-platform" }
}

module "media_pipeline" {
  source = "git::https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines.git//terraform/modules/pipeline?ref=vX.Y.Z"

  name_prefix      = "media"
  ssm_prefix       = "/media-pipeline"
  tags             = { Team = "media-platform" }
  artifact_bucket  = module.media_pipeline_artifacts.bucket_id
  artifact_version = "vX.Y.Z"

  mimir_instance       = "your-instance"
  mimir_allowed_tenant = var.mimir_tenant_id

  manage_account_settings     = false # another stack owns them in this account
  register_mimir_integrations = true

  mimir_api_key = var.mimir_api_key # declare it sensitive = true, ephemeral = true
  saga_api_key  = var.saga_api_key
  saga_api_url  = var.saga_api_url
}
```

The two modules can live in one workspace (apply the artifacts module first, as
the standalone example does) or in two, with the bucket name passed between
them.

## Artifacts flow

1. Apply the `artifacts` module.
2. Build a tag: the artifacts project is a batch build, so run
   `aws codebuild start-build-batch --project-name <project>
   --environment-variables-override name=SOURCE_VERSION,value=vX.Y.Z
   name=ARTIFACT_VERSION,value=vX.Y.Z` for each project in
   `codebuild_project_names` (see `modules/artifacts/README.md`), and wait for
   the batch to succeed. `<version>/manifest.json` appears when it finishes.
3. Apply the `pipeline` module with `artifact_version = "vX.Y.Z"`. Lambda
   `source_code_hash` comes from the manifest, and images are referenced by tag
   or digest, so only what the build changed is updated.

No build runs inside `terraform apply`. The standalone example's
[README](examples/standalone/README.md) walks through these steps.

## Secrets

The Mimir and Saga API keys and the Saga URL are input variables marked
`sensitive` and `ephemeral`, and the module writes them only to
`aws_secretsmanager_secret_version.secret_string_wo`. Write-only values are
never stored in state or plan files (Terraform >= 1.11). Terraform sends them
only when `secret_values_version` changes, so bump it to rotate a key. Pass the
values from the environment (`TF_VAR_mimir_api_key`) or from your Terraform
platform's sensitive workspace variables, never from a committed file.

With `manage_secret_values = false` the secrets are created empty and you fill
them yourself, as the CDK path does. The webhook token and the Saga actions API
key are generated as ephemeral values and written the same way.

### Existing secrets

To reuse secrets that already exist in the account, give their ARNs:
`mimir_api_key_secret_arn`, `saga_api_key_secret_arn`,
`saga_api_url_secret_arn` (each optional, each a Secrets Manager secret ARN).
For each ARN set, the module creates neither that secret nor its value (the
matching `mimir_api_key` / `saga_api_key` / `saga_api_url` input is not used),
and every consumer reads the given ARN: Lambda environment variables,
`secretsmanager:GetSecretValue` in the IAM policies, the agent runtimes, the
state machine substitutions, the Mimir registration and the SSM
`infrastructure/*-arn` parameters. The Saga ARNs also replace the copy of the
Saga key and URL the feeds use (`saga-feeds-saga-api-*`). The generated
secrets, the Mimir webhook token and the Saga actions API key, are always
created by the module.

Each existing secret must hold the bare value as its secret string (the API
key or the URL, not JSON), as the module's own secrets do: the Lambdas and
agents read `SecretString` as is. The pipeline only reads these secrets and
never writes or rotates them.

If a secret is encrypted with a customer managed KMS key, list the key ARNs in
`kms_key_arns`: every role that reads one of the given secrets gets
`kms:Decrypt` on them, limited to calls through Secrets Manager
(`kms:ViaService`). The key policy must also allow those roles (or the
account) to use the key. Secrets encrypted with `aws/secretsmanager` need no
`kms_key_arns`.

The CDK app and the one-click pipeline have the same option:
`MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn` and
`SecretsKmsKeyArns` (see [Using existing secrets](../README.md#using-existing-secrets)).
The drift check compares both with these set (`--existing-secrets`).

What does reach state: the Cognito app client secret of the MCP gateway (a
computed attribute, marked sensitive) and the registration Lambda's input and
result, which hold ARNs and URLs only. Keep state encrypted and
access-controlled.

## Saga feeds

`enable_saga_feeds = false` (CDK: `-c enableSagaFeeds=false` or
`EnableSagaFeeds` in `parameters.json`) deploys without the Saga wire feeds,
for accounts that run feeds separately. Left out:

- the feed source and processed buckets, the ingestion state machine and its
  EventBridge rule (CDK `SagaFeedsStack`, which is not synthesized at all)
- the feeds Lambdas: `move-file-to-processed`, `parse-xml-feeddata`,
  `get-agentcore-parameters`, `invoke-xml-processor-agent`,
  `mimir-asset-handler`, `mimir-details-handler`, `update-mimir-title`,
  `saga-feed-handler`, `item-create-webhook`, `item-change-webhook`
- the `saga-feeds-saga-api-key` / `-url` secrets and the feed-items table with
  its SSM parameter
- the feeds webhook state machine and the `/webhook/item-create` and
  `/webhook/item-change` endpoints
- the `xml-processor-agent` runtime, its SSM parameters and (in the standalone
  example, through the artifacts module's `exclude_images`) its image build

Everything else stays, including the Mimir webhook API (`/webhook/item-embed`),
the Mimir and Saga secrets, the AgentCore memory and the other agents.
Switching an existing Terraform deployment to `false` destroys those
resources, the feed-items table and the feed buckets' contents included (a
bucket that still holds objects fails to delete unless `force_destroy`): back
up anything you need first. In CDK the switch drops `SagaFeedsStack` from the
app but does not delete it (delete the stack yourself), and the feed-items
table is kept (`RETAIN`).

A deployment that reuses existing secrets and runs feeds elsewhere:

```hcl
module "media_pipeline" {
  source = "git::https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines.git//terraform/modules/pipeline?ref=vX.Y.Z"

  name_prefix      = "media"
  ssm_prefix       = "/media-pipeline"
  artifact_bucket  = module.media_pipeline_artifacts.bucket_id
  artifact_version = "vX.Y.Z"
  mimir_instance   = "your-instance"

  enable_saga_feeds = false

  mimir_api_key_secret_arn = "arn:aws:secretsmanager:us-east-1:111122223333:secret:mimir/api-key-AbCdEf"
  saga_api_key_secret_arn  = "arn:aws:secretsmanager:us-east-1:111122223333:secret:saga/api-key-AbCdEf"
  saga_api_url_secret_arn  = "arn:aws:secretsmanager:us-east-1:111122223333:secret:saga/api-url-AbCdEf"
  kms_key_arns             = ["arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"]
}
```

Build the artifacts with `exclude_images = ["xml-processor-agent"]` on the
artifacts module to skip the feeds image.

## Account-wide settings

These exist once per account and Region, and Terraform takes over whatever is
already configured:

- API Gateway account CloudWatch Logs role
- Bedrock model invocation logging
- X-Ray trace segment destination and indexing rule (Transaction Search), with
  their log group and resource policy

`manage_account_settings = true` (the default) creates them. Set it to `false`
when another stack or team owns them, including a CDK deployment of this sample
in the same account and Region. The CDK app has the same switch,
`manageAccountSettings` (`ManageAccountSettings` in `parameters.json` and on the
one-click pipeline stack); `scripts/tf-drift-check.sh --account-settings-off`
compares the two with it off. Unlike `enable_agent_trace_delivery`, the CDK app
always attempts the AgentCore trace deliveries and ignores a failure.

The MediaConvert `Default` queue setting that Vertical Reframe (Smart Cropping)
needs in us-west-2 has no Terraform attribute; `deploy.sh` shows the one-time
CLI step.

## Cost allocation tags

`tags` (example and both modules) go on every taggable resource and, through
`COST_ALLOCATION_TAGS`, on the MediaConvert and Transcribe jobs the pipeline
starts; the example also sets them as provider `default_tags`. The pipeline
module adds the workflow tag (`workflow_tag_key`, default `MimirSagaWorkflow`,
`""` for none) from `cost-allocation/workflows.json`, the file the CDK app
reads, and creates one tagged Bedrock application inference profile per
workflow and model (`aws_bedrock_inference_profile.this`, off with
`enable_bedrock_inference_profiles = false`). The artifacts module's resources
(build bucket, ECR, CodeBuild) are `shared`. How to activate the tags in
Billing and what is and is not attributed: README
[Cost allocation](../README.md#cost-allocation).

## Tests and parity

- `terraform test` (from this directory) plans the example and the pipeline
  module with a mocked AWS provider and checks invariants: every Lambda takes its
  code from the manifest, secrets have no plaintext value, the account-settings
  and registration flags create nothing when off, resources carry the tags and
  the workflow tag, and the inference profiles copy the right model.
- `.github/workflows/terraform.yml` runs `terraform fmt`, `validate` for every
  module and example, `tflint` and `terraform test` on pull requests, once with
  the newest 6.x AWS provider and once with the 6.73.0 minimum.
- `scripts/tf-parity.js` compares the synthesized CDK templates with a
  Terraform plan or state (`terraform show -json`): Lambda settings, IAM actions
  per role, SSM names, state machine definitions, buckets, tables, secrets, API
  methods, AgentCore runtimes, the MCP gateway target name, the workflow tag
  on each of those resources and the Bedrock inference profiles, matched by name. Known differences are listed
  with reasons in `tests/parity-allowlist.json`:

  ```bash
  npx cdk synth --quiet
  terraform -chdir=terraform/examples/standalone plan -out=tfplan -var artifact_version=vX.Y.Z
  terraform -chdir=terraform/examples/standalone show -json tfplan > /tmp/plan.json
  node scripts/tf-parity.js --cdk-out cdk.out --tf-json /tmp/plan.json \
    --tf-prefix <name_prefix> --tf-ssm-prefix <ssm_prefix> \
    --cdk-ssm-prefix /<PascalCase productName> \
    --allowlist terraform/tests/parity-allowlist.json
  ```

  A plan leaves values that depend on new resources unknown (some IAM policies
  and API paths); those are reported as unknown. Run it against state after an
  apply for full coverage.
- `scripts/tf-drift-check.sh` (the "CDK/Terraform drift check" CI job) runs the
  same comparison with no AWS account: credential-free `cdk synth`, then the
  `pipeline_from_a_manifest` plan of `tests/standalone.tftest.hcl` (mocked
  provider) from `terraform test -json -verbose`, then `tf-parity.js
  --mocked-plan --fail-on-unknown`. With `--saga-feeds-off` it synthesizes with
  `-c enableSagaFeeds=false` and compares the `pipeline_without_saga_feeds`
  plan (`enable_saga_feeds = false`). With `--existing-secrets` it gives both
  sides the same existing secret and KMS key ARNs and compares the
  `pipeline_with_existing_secrets` plan. With `--account-settings-off` it
  synthesizes with `-c manageAccountSettings=false` and compares the
  `pipeline_from_a_manifest` plan without the allowlist entries for the
  account-wide settings. CI runs all four. What it covers and leaves
  out is in [CONTRIBUTING.md](../CONTRIBUTING.md#cdk-and-terraform).

## Tested

A side-by-side copy (its own `name_prefix` and `ssm_prefix`,
`manage_account_settings = false`, `register_mimir_integrations = false`) was
applied with the standalone example in an account that also runs the CDK
deployment, from images and zips built by the artifacts module's CodeBuild
batch.

Parity (`scripts/tf-parity.js` against the CDK synth, with
`tests/parity-allowlist.json`):

| Compared against | Mismatches | Allowed | Unknown |
|---|---:|---:|---:|
| Plan (487 resources to add) | 0 | 9 | 106 |
| Applied state (478 managed resources) | 0 | 9 | 0 |

From state: Lambda 38/38, IAM roles 58/56, SSM parameters 36/33, state machines
10/10, buckets 8/8, S3 Vectors 2/2, DynamoDB 1/1, secrets 7/7, APIs 2/2,
AgentCore runtimes 3/3. A follow-up plan after the apply reported no changes.

Smoke runs, each started with the input of the newest successful run of the
same state machine on the CDK deployment:

| Action | Terraform copy | CDK |
|---|---|---|
| Summarize | SUCCEEDED, 36 s, same output keys | SUCCEEDED, 36 s |
| Chapterize | SUCCEEDED, 35 s | SUCCEEDED, 34 s |
| Reframe 9:16 | SUCCEEDED, 34 s | SUCCEEDED, 35 s |
| Reframe + Graphics (3 ratios, public `graphics-overlay-*` templates) | SUCCEEDED, 313 s | SUCCEEDED, 296 s |
| Story Research | SUCCEEDED, 19 s | SUCCEEDED, 19 s |
| Embed video content | SUCCEEDED, 75 s | SUCCEEDED, 48 s |
| Rough cut: VO, VOSOT, AI VO, Package (`scripts/rough-cut-smoke.js check`) | 4/4 pass (second round: a story's first cut on a cold index could fail, fixed in v1.1.4, [#82](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/82)) | 4/4 pass |
| MCP gateway `tools/list` (Cognito client credentials) | HTTP 200, 15 tools, same names after the target prefix | 15 tools |

The smoke ran before the gateway target took the CDK name
(`mcp_gateway_target_name`, default `MimirSagaMcpServer`); tool names are now
identical, prefix included.

Not run against the Terraform copy: Reframe custom, Saga feed ingestion, and
Mimir registration (off for a side-by-side copy).

## Known gaps and differences from CDK

- **Allowed parity differences** (the 9 "allowed" rows above, explained in
  `tests/parity-allowlist.json`):
  - CDK's `WebhookStepFunctionsRole`, which no state machine uses; Terraform
    does not create it.
  - The artifacts bucket and the artifacts CodeBuild role: Terraform builds in
    its own artifacts module, CDK uses the bootstrap bucket and per-agent
    CodeBuild projects.
  - Three account-wide resources (Bedrock invocation logging role and bucket,
    API Gateway CloudWatch role), created only with
    `manage_account_settings = true`.
  - Three per-agent `<ssm_prefix>/agentcore/<agent>/codebuild-project-name` SSM
    parameters; nothing reads them and there is no per-agent project.
  - The EventBridge role of the feed ingestion rule has a different name (an
    alias, not counted). ECR repository names differ and are not compared.
- **MediaConvert `Default` queue feeds.** Vertical Reframe (Smart Cropping)
  needs `MaximumConcurrentFeeds` on the us-west-2 `Default` queue. The AWS
  provider has no attribute for it, so it stays a one-time step, as in
  `deploy.sh`:

  ```bash
  EP=$(aws mediaconvert describe-endpoints --region us-west-2 --query 'Endpoints[0].Url' --output text)
  aws mediaconvert update-queue --region us-west-2 --endpoint-url "$EP" --name Default --maximum-concurrent-feeds 2
  ```

- **Agent trace delivery needs X-Ray Transaction Search.** Delivering AgentCore
  traces to X-Ray works only when the account's trace segment destination is
  CloudWatch Logs (Transaction Search). `enable_agent_trace_delivery` defaults
  to `manage_account_settings`; set it to `false` when another owner keeps the
  destination at `XRay`. The CDK custom resource ignores the same error.
- **Reframe custom is not smoked** on a Terraform deployment yet.
- **Mimir registration was off** for the side-by-side copy
  (`register_mimir_integrations = false`), so the registration path has
  `terraform test` coverage only. Turn it on only for the deployment that
  should own the custom actions and webhooks.
