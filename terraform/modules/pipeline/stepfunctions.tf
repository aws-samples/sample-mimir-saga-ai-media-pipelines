# Step Functions: the 10 state machines, rendered from the same
# state-machines/<file>.asl.json files the CDK stacks read, with the
# placeholders listed in state-machines/substitutions.json resolved from the
# module's interface locals. Logging ALL (execution data only for the
# Express webhook machine, as in CDK) to
# /aws/vendedlogs/states/<name>, X-Ray tracing on. Timeouts live in the
# definitions.
#
# The module reads the ASL files from the repository root
# ("${path.module}/../../../state-machines"), the same files the CDK app reads.
# That works in-repo and with a git module source (Terraform downloads the
# whole repository), not with a copy of terraform/modules/pipeline alone.

locals {
  state_machines_dir = "${path.module}/../../../state-machines"
  sfn_substitutions  = jsondecode(file("${local.state_machines_dir}/substitutions.json"))

  # Settings that select a variant definition file (see state-machines/README.md).
  sfn_definition_files = {
    for k in local.state_machine_keys : k => (
      contains(["summarize-content", "chapterize-content"], k) && !var.enable_transcribe_fallback ? "${k}.no-transcribe-fallback" :
      k == "embed-video-content" && var.embeddings_filter_field != "" ? "${k}.embeddings-filter" :
      k
    )
  }

  sfn_types = {
    for k in local.state_machine_keys : k => (k == "saga-feeds-webhook" ? "EXPRESS" : "STANDARD")
  }

  # CDK retention: 731 days for the webhook processor, 30 for the others.
  sfn_log_retention_days = {
    for k in local.state_machine_keys : k => (k == "saga-feeds-webhook" ? 731 : var.log_retention_days)
  }

  # "<kind>/<attribute>" -> map by key. Literals are keyed by name.
  sfn_resolvers = {
    "lambda/arn"  = local.lambda_arns
    "bucket/name" = local.bucket_names
    "bucket/arn"  = local.bucket_arns
    "table/name"  = local.table_names
    "table/arn"   = local.table_arns
    "secret/arn"  = local.secret_arns
    "sfn/arn"     = local.state_machine_arns
    "sfn/name"    = local.state_machine_names
    "literal/" = {
      partition                   = local.partition
      region                      = local.region
      account_id                  = local.account_id
      graphics_template_prefix    = var.graphics_template_prefix
      rough_cut_embed_concurrency = var.rough_cut_embed_concurrency
    }
  }

  sfn_template_vars = {
    for k, f in local.sfn_definition_files : k => {
      for ph, ref in local.sfn_substitutions[f] :
      ph => local.sfn_resolvers["${ref.kind}/${ref.kind == "literal" ? "" : try(ref.attribute, "")}"][ref.key]
    }
  }

  # A placeholder with "type": "number" is written in the file as a JSON string
  # ("${Name}") so the file stays valid JSON. Drop the quotes before rendering
  # so the value lands as a number, as lib/state-machine-definition.ts does.
  sfn_number_placeholders = {
    for k, f in local.sfn_definition_files : k => [
      for ph, ref in local.sfn_substitutions[f] : ph if try(ref.type, "") == "number"
    ]
  }

  sfn_sources = {
    for k, f in local.sfn_definition_files : k => (
      length(local.sfn_number_placeholders[k]) == 0
      ? file("${local.state_machines_dir}/${f}.asl.json")
      : replace(
        file("${local.state_machines_dir}/${f}.asl.json"),
        "/\"(\\$\\{(?:${join("|", local.sfn_number_placeholders[k])})\\})\"/",
        "$1",
      )
    )
  }
}

resource "aws_cloudwatch_log_group" "sfn" {
  for_each = toset(local.state_machine_keys)

  name              = "/aws/vendedlogs/states/${local.state_machine_names[each.key]}"
  retention_in_days = local.sfn_log_retention_days[each.key]
  tags              = local.sfn_tags[each.key]
}

resource "aws_sfn_state_machine" "this" {
  for_each = toset(local.state_machine_keys)

  name     = local.state_machine_names[each.key]
  type     = local.sfn_types[each.key]
  role_arn = aws_iam_role.sfn[each.key].arn

  # Round-trip through jsondecode so formatting changes in the file do not
  # show as a diff, and a broken file fails at plan time.
  definition = jsonencode(jsondecode(templatestring(
    local.sfn_sources[each.key],
    local.sfn_template_vars[each.key],
  )))

  logging_configuration {
    log_destination = "${aws_cloudwatch_log_group.sfn[each.key].arn}:*"
    # CDK sets IncludeExecutionData only on the Express webhook state machine.
    include_execution_data = each.key == "saga-feeds-webhook"
    level                  = "ALL"
  }

  tracing_configuration {
    enabled = true
  }

  tags = local.sfn_tags[each.key]

  depends_on = [aws_iam_role_policy.sfn]
}
