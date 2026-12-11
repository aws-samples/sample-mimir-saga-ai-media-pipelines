# Cost allocation (README "Cost allocation"; CDK: lib/cost-allocation.ts).
#
# - Deployment tags: var.tags, on every taggable resource (local.tags).
# - Workflow tag: key var.workflow_tag_key (default MimirSagaWorkflow; "" turns
#   it off), value from cost-allocation/workflows.json, the file the CDK app
#   reads. A resource the file does not list is "shared".
# - Bedrock: one tagged application inference profile per workflow and model,
#   passed to the callers in BEDROCK_INFERENCE_PROFILES.
# - MediaConvert and Transcribe jobs: tagged at CreateJob /
#   StartTranscriptionJob from COST_ALLOCATION_TAGS, WORKFLOW_TAG_KEY and
#   COST_WORKFLOW.

locals {
  cost_allocation = jsondecode(file("${path.module}/../../../cost-allocation/workflows.json"))

  # Workflow -> the workflow tag as a map ({} when the tag is off).
  workflow_tags = {
    for w in local.cost_allocation.workflows : w => var.workflow_tag_key == "" ? {} : { (var.workflow_tag_key) = w }
  }

  # "<category>" -> key -> workflow, for the categories the module tags by key.
  workflow_of = local.cost_allocation.resources

  # The deployment tags plus a workflow tag, per category and key.
  lambda_tags    = { for k, _ in local.lambda_definitions : k => merge(var.tags, local.workflow_tags[lookup(local.workflow_of.lambda, k, local.cost_allocation.default)]) }
  sfn_tags       = { for k in local.state_machine_keys : k => merge(var.tags, local.workflow_tags[lookup(local.workflow_of.sfn, k, local.cost_allocation.default)]) }
  bucket_tags    = { for k, _ in local.bucket_definitions : k => merge(var.tags, local.workflow_tags[lookup(local.workflow_of.s3, k, local.cost_allocation.default)]) }
  table_tags     = { for k, _ in local.table_definitions : k => merge(var.tags, local.workflow_tags[lookup(local.workflow_of.dynamodb, k, local.cost_allocation.default)]) }
  secret_tags    = { for k, _ in local.secret_definitions_all : k => merge(var.tags, local.workflow_tags[lookup(local.workflow_of.secret, k, local.cost_allocation.default)]) }
  agentcore_tags = { for k, _ in local.agent_runtimes_all : k => merge(var.tags, local.workflow_tags[lookup(local.workflow_of.agentcore, k, local.cost_allocation.default)]) }
  s3vectors_tags = {
    bucket = merge(var.tags, local.workflow_tags[lookup(local.workflow_of.s3vectors, "bucket:video-embeddings", local.cost_allocation.default)])
    index  = merge(var.tags, local.workflow_tags[lookup(local.workflow_of.s3vectors, "index:video-embeddings-index", local.cost_allocation.default)])
  }
  # The MCP gateway resources (CDK: McpGatewayStack).
  mcp_tags = merge(var.tags, local.workflow_tags[local.cost_allocation.stacks.McpGatewayStack])

  # ---------------------------------------------------------------- Bedrock

  # "" for the default agent model, else "-<model>" ("-sonnet-5-5", "-ergo-1-0").
  agent_model_profile_suffix = var.agent_model_id == "us.anthropic.claude-sonnet-4-6" ? "" : "-${replace(trimprefix(join(".", slice(split(".", var.agent_model_id), 2, length(split(".", var.agent_model_id)))), "claude-"), "/[^0-9a-zA-Z]+/", "-")}"

  # Model id -> the ARN the profile copies from: a system inference profile
  # (geography prefix such as "us.") or a foundation model.
  bedrock_profile_models = {
    for k, p in local.cost_allocation.bedrockProfiles.profiles : k => (p.model == "agent-model" ? var.agent_model_id : p.model)
  }
  # A profile's consumers: its consumers, plus its videoConsumers when the
  # profile is for var.video_model_id (the model of the calls that send video
  # or images), plus its headlineConsumers when it is for
  # var.headline_model_id. A profile with no deployed consumer is not created.
  bedrock_profile_all_consumers = {
    for k, p in local.cost_allocation.bedrockProfiles.profiles : k => concat(
      p.consumers,
      p.model == var.video_model_id ? lookup(p, "videoConsumers", []) : [],
      p.model == var.headline_model_id ? lookup(p, "headlineConsumers", []) : [],
    )
  }
  bedrock_profile_definitions = {
    for k, p in local.cost_allocation.bedrockProfiles.profiles : k => merge(p, { consumers = local.bedrock_profile_all_consumers[k] })
    if var.enable_bedrock_inference_profiles && length([
      for c in local.bedrock_profile_all_consumers[k] : c
      if(startswith(c, "lambda:") && contains(keys(local.lambda_definitions), trimprefix(c, "lambda:"))) || (startswith(c, "agentcore:") && contains(keys(local.agent_runtimes), trimprefix(c, "agentcore:")))
    ]) > 0
  }

  # Consumer ("lambda:<key>" / "agentcore:<key>") -> {"<workflow>": {"<model id>": "<profile ARN>"}}.
  bedrock_profile_consumers = distinct(flatten([for k, p in local.bedrock_profile_definitions : p.consumers]))
  bedrock_profiles_by_consumer = {
    for c in local.bedrock_profile_consumers : c => {
      for w in distinct([for k, p in local.bedrock_profile_definitions : p.workflow if contains(p.consumers, c)]) : w => {
        for k, p in local.bedrock_profile_definitions : local.bedrock_profile_models[k] => aws_bedrock_inference_profile.this[k].arn
        if p.workflow == w && contains(p.consumers, c)
      }
    }
  }
  bedrock_profile_env = {
    for c, m in local.bedrock_profiles_by_consumer : c => {
      BEDROCK_INFERENCE_PROFILES = jsonencode(m)
      COST_WORKFLOW              = lookup(local.workflow_of[split(":", c)[0]], split(":", c)[1], local.cost_allocation.default)
    }
  }

  # ---------------------------------------------------------------- jobs

  # Functions that start MediaConvert / Transcribe jobs -> their own workflow
  # (an event's costWorkflow overrides it).
  job_tagging_lambdas = {
    "transcribe-handler"                  = "shared"
    "vertical-reframe-handler"            = "shared"
    "reframe-custom-mediaconvert-handler" = "reframe-custom"
  }

  # Env vars the cost allocation adds to each Lambda (merged in lambda.tf).
  cost_allocation_lambda_env = {
    for k, _ in local.lambda_definitions : k => merge(
      lookup(local.bedrock_profile_env, "lambda:${k}", {}),
      contains(keys(local.job_tagging_lambdas), k) ? {
        COST_ALLOCATION_TAGS = jsonencode(var.tags)
        WORKFLOW_TAG_KEY     = var.workflow_tag_key
        COST_WORKFLOW        = local.job_tagging_lambdas[k]
      } : {},
    )
  }
}

resource "aws_bedrock_inference_profile" "this" {
  for_each = local.bedrock_profile_definitions

  # The agent-model profile is named after the model unless it is the default
  # (CDK: agentModelProfileSuffix in lib/agent-model.ts), so a model switch
  # creates a new profile and deletes the old one.
  name = "${var.name_prefix}-${each.key}${each.value.model == "agent-model" ? local.agent_model_profile_suffix : ""}"
  # The API allows only ^([0-9a-zA-Z:.][ _-]?)+$ here (no parentheses or commas).
  description = "Cost allocation for the ${each.value.workflow} workflow calling ${local.bedrock_profile_models[each.key]}"

  model_source {
    copy_from = (
      can(regex("^(us|eu|apac|jp|au|ca|us-gov|global)\\.", local.bedrock_profile_models[each.key]))
      ? "arn:${local.partition}:bedrock:${local.region}:${local.account_id}:inference-profile/${local.bedrock_profile_models[each.key]}"
      : "arn:${local.partition}:bedrock:${local.region}::foundation-model/${local.bedrock_profile_models[each.key]}"
    )
  }

  tags = merge(var.tags, local.workflow_tags[each.value.workflow])
}
