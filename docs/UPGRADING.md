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
    "value": "{\"SourceMediaBucketArns\":\"arn:aws:s3:::mimir-upload-*,arn:aws:s3:::mimir-kelda-*\",\"VideoModelId\":\"us.amazon.nova-pro-v1:0\"}"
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
