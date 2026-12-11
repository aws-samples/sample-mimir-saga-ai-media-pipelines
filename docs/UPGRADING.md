# Upgrading

How to upgrade an existing deploy of this sample to a new release. There are
two ways to deploy it, and each upgrades differently:

- [Pipeline deploy](#pipeline-deploy): the CloudFormation stack from
  `scripts/deploy-pipeline.yaml` (for example `MSAI-DeployPipeline`), whose
  CodeBuild project clones the repository at `GitBranch` and runs
  `deploy.sh`.
- [Local deploy](#local-deploy): `./deploy.sh` from your own clone.

## Before you start

1. **Read the release's upgrade steps.** [CHANGELOG.md](../CHANGELOG.md)
   lists them under **Upgrade steps** for each version, and the
   [release notes](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/releases)
   repeat them. If you skip versions, read every version between yours and
   the new one. They name new parameters, actions to take in Mimir or Saga,
   and whether the pipeline template changed.
2. **Check the account and Region:**
   ```bash
   aws sts get-caller-identity
   ```
3. **Note the release you run now** (the pipeline stack's `GitBranch`, or
   the tag your clone is on), so you can roll back.

## Pipeline deploy

Set these shell variables first:

```bash
export AWS_REGION=<your-region>   # the Region of the pipeline stack
STACK=MSAI-DeployPipeline         # your pipeline stack name
TAG=<tag>                         # the release you're upgrading to, e.g. v1.1.0
PROJECT=$(aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='CodeBuildProjectName'].OutputValue" --output text)
```

A build deploys the code at `GitBranch` with the build steps already in the
pipeline stack. A new pipeline template (new parameters, changed build
steps, IAM changes) arrives only through a stack update. Each release's
upgrade steps say **Pipeline template changed: yes** or **no**. If you skip
versions, take the "no" path only when every release in between says no.

**Pin `GitBranch` to a release tag.** A rebuild then deploys the code you
tested, and rolling back is one parameter change. With `GitBranch=main`,
each build deploys whatever is on `main` when it starts.

### Pipeline template changed: no

- **`GitBranch` is a tag:** set it to the new tag, keeping the current
  template and every other parameter. The update starts a build, so don't
  start another one.
  ```bash
  aws cloudformation update-stack \
    --stack-name "$STACK" \
    --use-previous-template \
    --capabilities CAPABILITY_NAMED_IAM \
    --parameters ParameterKey=GitBranch,ParameterValue="$TAG" \
      $(aws cloudformation describe-stacks --stack-name "$STACK" \
          --query "Stacks[0].Parameters[?ParameterKey!='GitBranch'].ParameterKey" --output text \
        | xargs -n1 printf 'ParameterKey=%s,UsePreviousValue=true\n')
  aws cloudformation wait stack-update-complete --stack-name "$STACK"
  ```
  `update-stack` gives any parameter you don't list its template default,
  so the command lists every other parameter with `UsePreviousValue=true`.
- **`GitBranch` is `main`:** leave the stack as it is and start a build:
  ```bash
  aws codebuild start-build --project-name "$PROJECT"
  ```

### Pipeline template changed: yes

1. Download the new release's template:
   ```bash
   curl -fsSL "https://raw.githubusercontent.com/aws-samples/sample-mimir-saga-ai-media-pipelines/$TAG/scripts/deploy-pipeline.yaml" \
     -o deploy-pipeline.yaml
   ```
2. Update the stack with it. Keep every existing parameter, including
   `MimirApiKey` and `SagaApiKey`: a blank key creates no secret.
   Parameters that are new in this template take their defaults.
   ```bash
   aws cloudformation update-stack \
     --stack-name "$STACK" \
     --template-body file://deploy-pipeline.yaml \
     --capabilities CAPABILITY_NAMED_IAM \
     --parameters ParameterKey=GitBranch,ParameterValue="$TAG" \
       $(aws cloudformation describe-stacks --stack-name "$STACK" \
           --query "Stacks[0].Parameters[?ParameterKey!='GitBranch'].ParameterKey" --output text \
         | xargs -n1 printf 'ParameterKey=%s,UsePreviousValue=true\n')
   aws cloudformation wait stack-update-complete --stack-name "$STACK"
   ```
   If the upgrade steps say a parameter was removed, drop it from the list.
   Console: select the stack, choose **Update**, then **Replace existing
   template**, upload `deploy-pipeline.yaml`, set **GitBranch**, keep the
   other values, acknowledge that the template creates IAM resources with
   custom names, and choose **Update stack**.
3. A change to `GitBranch` or `RepoUrl` starts a build. If you left
   `GitBranch` at `main`, start one yourself:
   ```bash
   aws codebuild start-build --project-name "$PROJECT"
   ```

### Set new parameters

After the first build, the saved config in SSM (the stack's
`ConfigParameterName` output) is authoritative. The stack's parameters seed
it on the first build, so changing a stack parameter such as
`MimirAllowedTenant` doesn't change an existing deploy. Only `GitBranch`,
`RepoUrl`, `ProductName` and `VisibilityGroupMap` apply from the stack on
every build, and the existing-secret ARNs when they are set.

**A parameter new in this release** is the exception: the saved config has
no key for it, so the build adds it from the stack parameter. Set it when
you update the stack; the build log shows
`Adding parameter (stack, new key): <key>`, and later builds keep the value
from SSM. A parameter left blank on the stack is not added, so the app uses
its default.

> Deployments whose pipeline stack predates this fix (v1.3.4 and earlier
> templates) apply stack parameters on the first build only, so a new
> parameter set on the stack never reaches the saved config. Update the
> stack with the new template, or set the key with an override as below.

To change a parameter the saved config already has, start a build with an
override once the upgrade build has finished. The build saves the value to
SSM, so later builds keep it:

```bash
aws codebuild start-build --project-name "$PROJECT" \
  --environment-variables-override \
    name=MSAI_PARAM_OVERRIDES,value='{"MimirAllowedTenant":"<your-tenant-id>"}',type=PLAINTEXT
```

A value with a comma, such as `SourceMediaBucketArns`, breaks that shorthand
(the CLI splits it at the comma). Write the override to a JSON file and pass
the file:

```bash
cat > overrides.json <<'EOF'
[
  {
    "name": "MSAI_PARAM_OVERRIDES",
    "type": "PLAINTEXT",
    "value": "{\"SourceMediaBucketArns\":\"arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*\",\"VideoModelId\":\"us.amazon.nova-pro-v1:0\"}"
  }
]
EOF
aws codebuild start-build --project-name "$PROJECT" \
  --environment-variables-override file://overrides.json
```

Never put API keys in a `PLAINTEXT` override: override values are stored on
the build record. To change a key, see
[Security](../README.md#security) in the README.

### Follow the build

The stack's `BuildConsoleUrl` output links to the build history. From the
CLI:

```bash
BUILD=$(aws codebuild list-builds-for-project --project-name "$PROJECT" --query 'ids[0]' --output text)
aws codebuild batch-get-builds --ids "$BUILD" --query 'builds[0].[buildStatus,currentPhase]' --output text
```

The build ends with a Saga API smoke test and a Mimir smoke test; if one
fails, the build log names the `SagaApiUrl` or Mimir URL it tried and the
cause (key rejected, missing permissions, unknown host, or no Mimir token
issuer).

## Local deploy

1. Check out the release:
   ```bash
   git fetch --tags origin
   git checkout "$TAG"
   ```
2. Compare your `parameters.json` with `parameters.example.json` and add any
   new parameter you want to set. A parameter missing from `parameters.json`
   takes its default.
3. Deploy:
   ```bash
   ./deploy.sh
   ```
   `deploy.sh` installs dependencies, downloads the FFmpeg layer if it is
   missing, rebuilds from a clean `cdk.out`, and deploys the five stacks in
   order. Use it rather than a plain `cdk deploy`: it also derives the Mimir
   token issuer and audience and writes the API keys into Secrets Manager.

## Release notes

### v1.5.0

Pipeline template changed: **yes** (the new `HeadlineModelId` parameter).
These steps cover an upgrade from v1.4.1; from an earlier release, also read
the v1.4.1 steps below.

**New parameter `HeadlineModelId`** (Terraform `headline_model_id`, CDK
context `headlineModelId`): the model that writes the Reframe + Graphics
overlay lines. Its default, `us.amazon.nova-pro-v1:0`, is the model used
before, so nothing changes until you pick another.

- **Pipeline stack updated to this template:** its first build adds the key
  to the saved config from the stack parameter.
- **Pipeline stack left on an older template:** it keeps working. Its builds
  have no `HeadlineModelId` value, so the key stays out of the saved config
  and the app uses Nova Pro. To pick another model without a stack update,
  set it on one build with `MSAI_PARAM_OVERRIDES`, for example
  `{"HeadlineModelId":"us.openai.gpt-6.2-sol"}`; the build saves it, so
  later builds keep it.

A build role that cannot read `parameters` now fails the build with the AWS
error, before anything is applied or saved, instead of re-seeding the saved
config from the stack. Keep `ssm:GetParameter` and `ssm:PutParameter` on
both `parameters` and `parameters-2`.

### v1.4.1

Pipeline template changed: **yes** (build steps only; no new parameters).

**Saved config in two parameters.** The pipeline saves `parameters.json` in
two SSM SecureString parameters, both Standard tier:
`/<PascalCase>/DeploymentConfig/parameters` (the `ConfigParameterName`
output) keeps the entries that fit in 3,686 characters, in file order, and
`/<PascalCase>/DeploymentConfig/parameters-2` keeps the rest. The restore
adds the keys of `parameters-2` that `parameters` lacks. A config that fits
in the first is saved exactly as v1.4.0 saved it.

- **Existing deploys (v1.3.4, v1.4.0):** nothing to do in SSM. The first
  build with this template restores `parameters` as before, saves it
  unchanged and creates `parameters-2` holding `[]`.
- **Not updating the stack yet:** a v1.4.0 template building v1.4.1 still
  works; it reads and writes `parameters` only, as before. Update the stack
  before the release that adds the next parameter: under the v1.4.0 template
  a config past 4,096 characters fails to save (`ssm-config.js: the config is
  <n> characters`), and the build restores the config saved before.
- **A scoped-down build role** needs `ssm:GetParameter` and
  `ssm:PutParameter` on `parameters-2` as well. The template's role
  (`AdministratorAccess`) needs no change.
- **To edit a saved value**, fetch both parameters with `--with-decryption`
  and edit the key where it is. To re-seed from the stack parameters, delete
  `parameters` only; the next build rewrites both.
- **Rolling back to the v1.4.0 template:** first check that `parameters-2`
  holds `[]`:
  ```bash
  aws ssm get-parameter --name /MimirSagaAI/DeploymentConfig/parameters-2 \
    --with-decryption --query Parameter.Value --output text
  ```
  Move any key it holds into `parameters`, or the v1.4.0 build re-adds that
  key from its stack parameter. This template with an older `GitBranch`
  (v1.4.0) also works: that branch saves the whole config to both
  parameters, and the restore keeps the first copy.

### v1.4.0

Pipeline template changed: **yes**. These steps cover an upgrade from v1.3.4;
from an earlier release, also read the v1.3.4 steps in the
[CHANGELOG](../CHANGELOG.md).

**Parameters.**

| Stack parameter | Since | Terraform | CDK context | Default |
|---|---|---|---|---|
| `AgentModelId` | v1.4.0 | `agent_model_id` | `agentModelId` | `us.anthropic.claude-sonnet-4-6` (the model before) |
| `StagedMediaRetentionDays` | v1.4.0 | `staged_media_retention_days` | `stagedMediaRetentionDays` | `3` (whole number, 1 or more) |
| `MimirContentTypeFieldId` | v1.4.0 | `mimir_content_type_field_id` | `mimirContentTypeFieldId` | blank (clip labelling and the Reframe social-post tag off) |
| `MimirClipTypeFieldId` | v1.4.0 | `mimir_clip_type_field_id` | `mimirClipTypeFieldId` | blank (clip labelling off) |
| `MimirRawContentTypeValue` | v1.4.0 | `mimir_raw_content_type_value` | `mimirRawContentTypeValue` | `raw` (compared case-insensitively) |
| `MimirSocialPostContentTypeValue` | v1.4.0 | `mimir_social_post_content_type_value` | `mimirSocialPostContentTypeValue` | `02_social_post` |
| `SourceMediaBucketArns` | v1.3.4 | `source_media_bucket_arns` | `sourceMediaBucketArns` | blank (nothing read in place) |
| `VideoModelId` | v1.3.4 | `video_model_id` | `videoModelId` | `us.amazon.nova-pro-v1:0` |

With none of them set, a build deploys these defaults. Live recordings use
no new parameter: `SourceMediaBucketArns` must list the segment bucket (for
example `arn:aws:s3:::example-proxy-*`), or those items use the transcript
alone.

**Setting them.**

- **New template.** The v1.4.0 template needs `GitBranch` at `v1.4.0` or
  later, because its build steps are in `scripts/pipeline/`; a build on an
  older branch stops with a message. Update the stack as in
  [Pipeline template changed: yes](#pipeline-template-changed-yes) and set
  the new parameters there. Each build adds a key the saved config lacks
  (`Adding parameter (stack, new key): <key>`); a key already saved is
  changed only with an override.
- **Keeping the v1.3.4 template.** It applies stack parameters on the first
  build only and has no `AgentModelId`, `StagedMediaRetentionDays` or Mimir
  field settings. Start
  a build of the new release with the branch and the values in one override
  file (values may contain commas):
  ```bash
  cat > overrides.json <<'EOF'
  [
    { "name": "GIT_BRANCH", "type": "PLAINTEXT", "value": "v1.4.0" },
    {
      "name": "MSAI_PARAM_OVERRIDES",
      "type": "PLAINTEXT",
      "value": "{\"AgentModelId\":\"us.anthropic.claude-sonnet-4-6\",\"StagedMediaRetentionDays\":\"7\",\"SourceMediaBucketArns\":\"arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*\",\"VideoModelId\":\"us.amazon.nova-pro-v1:0\"}"
    }
  ]
  EOF
  aws codebuild start-build --project-name "$PROJECT" \
    --environment-variables-override file://overrides.json
  ```
  The build saves the values to SSM, so later builds keep them. `GIT_BRANCH`
  applies to this build only: a later build, or one a stack update starts,
  clones the stack's `GitBranch` again, so set `GitBranch` to `v1.4.0` on
  the stack too. Never put API keys in a `PLAINTEXT` override.

**Mimir field IDs.** These are optional and matter only if your Mimir
metadata form has a content type field or a clip type field; read
[Mimir metadata field IDs](../README.md#mimir-metadata-field-ids-optional)
first. Before v1.4.0 the Rough Cut clip labelling and the Reframe
social-post tag used field IDs of one Mimir tenant built into the code, so
on any other tenant they did nothing useful. From v1.4.0 they take your
tenant's IDs, and with the two field IDs blank (the default) both steps are
off: Rough Cut skips each clip with a log line and the cut is unaffected,
and Reframe outputs get no content type value. To keep them on, set
`MimirContentTypeFieldId` and `MimirClipTypeFieldId` (and the two values
if your dropdown uses others) on the stack when you update it, or with an
override file (made-up IDs shown):
```bash
cat > overrides.json <<'EOF'
[
  {
    "name": "MSAI_PARAM_OVERRIDES",
    "type": "PLAINTEXT",
    "value": "{\"MimirContentTypeFieldId\":\"11111111-aaaa-4bbb-8ccc-000000000001\",\"MimirClipTypeFieldId\":\"22222222-aaaa-4bbb-8ccc-000000000002\"}"
  }
]
EOF
aws codebuild start-build --project-name "$PROJECT" \
  --environment-variables-override file://overrides.json
```
A blank field ID on the stack is not added to the saved config (the app
reads a missing key as blank), so set the IDs explicitly. Terraform and
local CDK deployments set the variables or context keys in the table above.
`scripts/update-chapter-mdf-rule.js` is removed: it overwrote one tenant's
Chapter metadata form, and Chapterize's v1.4.0 repair of the Chapter Marker
model replaces it.

**IAM permissions for the stack update.** The pipeline template creates IAM
roles with custom names (`CAPABILITY_NAMED_IAM`), and the build's CoreStack
update replaces and creates roles. `PowerUserAccess` has no `iam:*`, so a
stack update run with it fails. Run the update as an administrator, or pass
a CloudFormation service role that has the IAM permissions
(`aws cloudformation update-stack … --role-arn <service-role-arn>`).

**Roles.** The first CoreStack update:

- replaces three roles that now have fixed names:
  `<prefix>-vertical-reframe-handler`, `<prefix>-reframe-custom-cmaf-handler`
  and `<prefix>-media-convert-role`. A Reframe, Reframe + Graphics or Reframe
  Custom run in flight during the update can fail once; rerun it. Terraform
  already used these names, so Terraform roles do not change.
- creates the `<prefix>-live-flatten-handler` Lambda and role.

**Bucket policies that name roles** must add the four new role ARNs for live
recordings and Reframe to read in place: outputs `LiveFlattenHandlerRoleArn`,
`VerticalReframeHandlerRoleArn`, `ReframeCustomCmafHandlerRoleArn` and
`MediaConvertRoleArn` (Terraform `live_flatten_handler_role_arn`,
`vertical_reframe_handler_role_arn`, `reframe_custom_cmaf_handler_role_arn`,
`media_convert_role_arn`). A policy that grants the deploy account root needs
no change.

**Retention deletes older staged copies when the update lands.** Reframe
outputs older than `StagedMediaRetentionDays` are deleted from the
reframed-videos bucket (current and noncurrent versions), and staged copies
under `videos/`, `summarizer/`, `chapterize/`, `vertical-reframe/`,
`reframe-custom/` and `live-flat/` in the staging bucket expire after the
same number of days. Mimir keeps the uploaded copies. Set a larger value
before the update if you rely on the S3 copies; a value above 7 does not
extend the staging copies, which keep the bucket's 7-day rule.

**Reframe upload location.** The reframed item now goes to the upload
location of the original's station
([Where reframed outputs go](../README.md#where-reframed-outputs-go)). A
Reframe upload fails with `No unambiguous Mimir upload location for …` when
the original's bucket or station has no enabled upload location, or several
that `sourceKeyPrefix` cannot tell apart. Before the update, check in Mimir
that each station has exactly one enabled upload location for its bucket.
The station key comes from the `<prefix>*` entries of
`SourceMediaBucketArns`, so list each bucket family by its prefix. If the
Mimir API key cannot read the upload location list, Reframe uses Mimir's
default upload location, as before, and logs a warning with the HTTP status.

**Rotate the Mimir webhook token** if you have not since v1.3.4: releases
before v1.3.4 logged the `x-mimir-webhook-token` header in the
`<prefix>-item-change-webhook` log group. Put a new value in the
`MimirWebhookToken` secret and redeploy
([Webhook authentication](../README.md#webhook-authentication)), or delete
the old log streams.

## Verify

Run a Mimir custom action (for example **Summarize**) and a Saga custom
action on a test item or story, and check that each one finishes. Then do
anything the release's upgrade steps ask you to check.

## Roll back

Deploy the previous tag the same way: set `GitBranch` back to it with the
[template unchanged](#pipeline-template-changed-no) steps, or check it out
and run `./deploy.sh`. A rollback doesn't undo the newer release's upgrade
steps, such as repointed custom actions or parameters saved in SSM, so read
them first.
