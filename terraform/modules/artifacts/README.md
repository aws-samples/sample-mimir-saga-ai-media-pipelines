# artifacts module

Builds and stores everything the `pipeline` module deploys from, inside your
own account, so `terraform apply` never needs Docker, npm, pip or the FFmpeg
download:

- an S3 artifact bucket (public access blocked, TLS-only bucket policy,
  versioning, SSE-S3, optional server access logging to `log_bucket_id`)
- one ECR repository per container image (immutable tags, scan on push, keeps
  the last `image_retention_count` images)
- one CodeBuild project that runs as a batch:
  - `zips` (x86_64): runs `scripts/build-artifacts.sh <version>` and uploads
    `s3://<bucket>/<version>/lambda/<key>.zip` and `.../layers/<key>.zip`
  - one job per image on the image's own CPU (ARM64 for the three AgentCore
    agents, x86_64 for `graphics-overlay-handler`): builds the image, runs the
    optional `pre_push_scan_command`, pushes `<repo>:<version>`
  - `manifest`: after all of them, writes `s3://<bucket>/<version>/manifest.json`
    with every zip's S3 key and SHA-256 and every image's digest
- optionally (`enable_pipeline = true`, off by default) a CodePipeline that
  starts the batch when a matching tag is pushed

The build fetches the public repository at `source_version` over HTTPS. It
needs no GitHub credentials.

## Use

```hcl
module "artifacts" {
  source         = "git::https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines.git//terraform/modules/artifacts?ref=v1.2.0"
  source_version = "v1.2.0"
  tags           = { Project = "mimir-saga" }
}
```

After `terraform apply`, build the version once:

```bash
aws codebuild start-build-batch --project-name msai-artifacts
# another version without changing Terraform:
aws codebuild start-build-batch --project-name msai-artifacts \
  --environment-variables-override \
    name=SOURCE_VERSION,value=v1.2.1 name=ARTIFACT_VERSION,value=v1.2.1
```

Then apply the `pipeline` module with `artifact_bucket = module.artifacts.bucket_id`
and `artifact_version = "v1.2.0"`. A version is published once: the `zips` job
refuses a version whose `manifest.json` exists, and a rerun reuses images
already pushed (tags are immutable).

## Inputs

| Name | Default | Description |
|---|---|---|
| `source_version` | (required) | Git tag, branch or commit; also the default artifact version |
| `name_prefix` | `msai` | Prefix of every physical name |
| `tags` | `{}` | Tags on every taggable resource |
| `source_repository_url` | the aws-samples repository | Public HTTPS Git URL |
| `force_destroy` | `false` | Let destroy delete the bucket and repositories with their contents |
| `log_bucket_id` / `log_prefix` | `null` / `s3-access/artifacts/` | S3 access logging |
| `noncurrent_version_expiration_days` | `90` | Expiry of overwritten objects |
| `images` | the four images | Image key -> `{context, architecture}` |
| `exclude_images` | `[]` | Image keys of `images` not to build (for example `["xml-processor-agent"]` with `enable_saga_feeds = false`) |
| `image_retention_count` | `10` | Images kept per repository |
| `pre_push_scan_command` | `""` | Shell command run before each push with `IMAGE_REF` set; non-zero stops the build. Shell code: set it only from trusted configuration |
| `x86_compute_type` / `arm_compute_type` | `BUILD_GENERAL1_MEDIUM` / `BUILD_GENERAL1_LARGE` | CodeBuild compute |
| `x86_build_image` / `arm_build_image` | Amazon Linux 2023 standard images | CodeBuild images |
| `build_timeout_minutes` | `60` | Per job |
| `log_retention_days` | `30` | CodeBuild log group |
| `enable_pipeline` | `false` | Create the tag-triggered CodePipeline |
| `pipeline_connection_arn`, `pipeline_repository_id`, `pipeline_tag_patterns` | `null`, `null`, `["v*"]` | Pipeline source; the first two are required with `enable_pipeline` |

With the pipeline the artifact version is the commit id, because a tag
trigger gives the build no tag name.

## Outputs

| Name | Description |
|---|---|
| `bucket_id`, `bucket_arn` | Artifact bucket |
| `image_repository_urls` | Repository URL per image key |
| `codebuild_project_names` | The project to start |

## Permissions

The CodeBuild role may write logs to its own log group, read and write objects
in the artifact bucket, push to the module's repositories
(`ecr:GetAuthorizationToken` is account-wide by design) and start the jobs of
its own batch. The pipeline role, when created, may read and write
its own artifact prefix (`<name_prefix>-artifacts/`) in the bucket, use the given connection and start the batch.
