# State machine definitions

Each Step Functions state machine is defined once here, as
`<key>.asl.json`. The CDK stacks read these files
(`lib/state-machine-definition.ts`) and fill the `${Placeholder}` references
through `definitionSubstitutions`. The Terraform module renders the same files
with `templatefile`.

`<key>` is the state machine name without the `<prefix>-` part
(`msai-summarize-content` is `summarize-content`). The Saga feeds ingestion
state machine has no fixed name, so its key is its construct id in kebab case.

## Placeholders

`substitutions.json` lists, for each file, every placeholder and what it
refers to:

- `{"kind": "lambda", "key": "<lambda key>", "attribute": "arn"}`: a Lambda
  function ARN. Other kinds: `table` and `bucket` (name), `secret` and `sfn`
  (ARN).
- `{"kind": "literal", "key": "partition"}`: the AWS partition.
- `{"kind": "literal", "key": "graphics_template_prefix"}`: the
  GraphicsTemplatePrefix setting (default `graphics-overlay`).
- `{"kind": "literal", "key": "rough_cut_embed_concurrency", "type": "number"}`:
  the RoughCutEmbedConcurrency setting (default 10).

A placeholder with `"type": "number"` stands for a JSON number. The file
writes it as a string, `"${Name}"`, so it stays valid JSON; the CDK loader and
the Terraform module drop the quotes before substituting, so it renders as a
number.

The files contain no other `${` and no `%{`, so Terraform templates need no
escaping.

## Variants

Two settings change the shape of a state machine, so those have a second file.
Use the variant when the setting says so, otherwise the plain file.

| State machine | Setting | Variant file |
|---|---|---|
| `summarize-content` | EnableTranscribeFallback = false | `summarize-content.no-transcribe-fallback.asl.json` |
| `chapterize-content` | EnableTranscribeFallback = false | `chapterize-content.no-transcribe-fallback.asl.json` |
| `embed-video-content` | EmbeddingsFilterField set | `embed-video-content.embeddings-filter.asl.json` |

The state machine role must be allowed to invoke every Lambda its file names
(and, for `saga-feeds-webhook`, `dynamodb:GetItem` on the table; for
`reframe-custom`, starting and waiting for `reframe-with-graphics` and
`cloudwatch:PutMetricData`). The CDK stacks grant these explicitly.

## Changing a definition

Edit the JSON file. Keep placeholders for anything that differs between
deployments, and add each new placeholder to `substitutions.json` and to the
stack's `definitionSubstitutions`. `test/state-machine-files.test.js` checks
that the files and `substitutions.json` agree.
