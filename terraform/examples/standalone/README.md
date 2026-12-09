# Standalone example

A root module that deploys the whole sample with Terraform into one AWS account
and Region: the `artifacts` module (artifact bucket, ECR repositories, CodeBuild
projects) and the `pipeline` module (everything the CDK app deploys). State is
kept locally. See [../../README.md](../../README.md) for how the modules fit
together and how to consume them from your own root module.

## Prerequisites

- Terraform >= 1.11, AWS CLI v2, credentials for the target account.
- Access to the Amazon Bedrock models the sample uses in that Region.
- A Mimir tenant and API key, and (optional) a Saga API key and URL.

## Deploy

Deployment is two applies with a build in between, because Lambda code, layers
and container images are built in your account by CodeBuild, not by Terraform.

1. Configure and create the build infrastructure:

   ```bash
   cd terraform/examples/standalone
   cp terraform.tfvars.example terraform.tfvars   # edit it; no keys in this file
   terraform init
   terraform apply                                # artifact_version unset: artifacts only
   ```

2. Build a release. Use a tag of this repository, for example `vX.Y.Z`:

   ```bash
   VERSION=vX.Y.Z
   for p in $(terraform output -json codebuild_project_names | jq -r '.[]'); do
     aws codebuild start-build-batch --project-name "$p" \
       --environment-variables-override \
         name=SOURCE_VERSION,value="$VERSION" name=ARTIFACT_VERSION,value="$VERSION" \
       --query 'buildBatch.id' --output text
   done
   ```

   The project is a batch build (one job per image plus the zips job). Wait
   until the batch has succeeded (CodeBuild console, or
   `aws codebuild batch-get-build-batches --ids <id> --query 'buildBatches[0].buildBatchStatus'`),
   then check the manifest is there:

   ```bash
   aws s3 ls "s3://$(terraform output -raw artifact_bucket)/$VERSION/manifest.json"
   ```

3. Deploy the pipeline from that build. Pass the keys as environment variables
   so they never reach disk; they are written to Secrets Manager as write-only
   values and are not kept in Terraform state:

   ```bash
   read -rs TF_VAR_mimir_api_key && export TF_VAR_mimir_api_key
   read -rs TF_VAR_saga_api_key  && export TF_VAR_saga_api_key
   read -rs TF_VAR_saga_api_url  && export TF_VAR_saga_api_url
   terraform apply -var "artifact_version=$VERSION"
   ```

   Put `artifact_version` in `terraform.tfvars` once it works, so later plans
   do not try to remove the pipeline.

Vertical Reframe (Smart Cropping) also needs the MediaConvert `Default` queue in
us-west-2 to allow concurrent feeds. Terraform cannot manage that queue setting;
`deploy.sh` shows the one-time CLI step.

## Upgrade

Build the new tag (step 2), then apply with the new `artifact_version`. Lambda
code, layers and images change with the version; the rest only if the module
changed.

To rotate an API key, export the new value and increase `secret_values_version`
by one. Write-only values are only sent when that number changes.

## Settings to check

- `manage_account_settings`: set `false` when the account and Region already
  has API Gateway CloudWatch logging, Bedrock model invocation logging or X-Ray
  Transaction Search set up by something else, including a CDK deployment of
  this sample. Terraform would otherwise take those settings over.
- `register_mimir_integrations`: set `false` to deploy without changing the
  Mimir tenant. With `true`, destroy also removes the custom actions and
  webhooks it registered. Use `mimir_action_suffix` when a second deployment
  registers into the same tenant.
- `name_prefix` and `ssm_prefix`: change both to run a second copy next to an
  existing one in the same account.

## Destroy

```bash
terraform destroy -var "artifact_version=$VERSION"
```

With `force_destroy = false` (the default), non-empty buckets and ECR
repositories stop the destroy and secrets go into the 7-day recovery window.
Set `force_destroy = true` and apply once before destroying a throwaway copy.

The pipeline can also be removed on its own, keeping the build infrastructure:
apply with `artifact_version` unset.
