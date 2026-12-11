# Mimir & Saga AI Media Pipelines

AWS CDK project that integrates Mimir (media asset management) and Saga (editorial planning) with AI-powered media processing pipelines. Built for broadcast news workflows.

## Table of Contents

- [Architecture](#architecture)
- [Quick Start: Connect MCP Server to Quick Suite](#quick-start-connect-mcp-server-to-quick-suite)
- [Quick Start: Connect MCP Server to Kiro](#quick-start-connect-mcp-server-to-kiro)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [One-Click Deployment (CloudFormation + CodeBuild)](#one-click-deployment-cloudformation--codebuild)
- [Local Deployment (for developers)](#local-deployment-for-developers)
- [Terraform Deployment](#terraform-deployment)
- [Configuration](#configuration)
- [Graphics Templates (Bodymovin Export)](#graphics-templates-bodymovin-export)
- [Scripts](#scripts)
- [Cost](#cost)
- [Cost allocation](#cost-allocation)
- [Cleanup](#cleanup)
- [Security](#security)
- [License](#license)

## Architecture

Five CDK stacks deployed to a single AWS account:

- **InfrastructureStack** — API Gateway, Lambda functions, Step Functions state machines, S3 buckets, DynamoDB, S3 Vectors
- **AgentCoreStack** — Bedrock AgentCore runtimes for AI agents (rough-cut-agent, xml-processor-agent, mimir-mcp-server)
- **McpGatewayStack** — AgentCore Gateway with Cognito JWT auth for the MCP server
- **SagaFeedsStack** — Wire feed ingestion pipeline (AP, Reuters → Saga stories). Optional: set `EnableSagaFeeds` to `false` in `parameters.json` when feeds run elsewhere; the deploy then also leaves out the feed-items table, the feeds webhook workflow, the `/webhook/item-create` and `/webhook/item-change` endpoints and the xml-processor agent. An existing `SagaFeedsStack` is not deleted by the switch (delete it in CloudFormation).
- **ObservabilityStack** — Bedrock model invocation logging and X-Ray Transaction Search, account-wide settings that `ManageAccountSettings=false` leaves to the account's own owner (see [Account-wide settings](#account-wide-settings))

### State Machines

| State Machine | Trigger | Purpose |
|---|---|---|
| **EmbedVideoContent** | Mimir webhook (item creation) | Downloads video → camera-stability analysis (FFmpeg) → Nova multimodal embeddings → S3 Vectors |
| **RoughCutTimeline** | Saga custom action | Gathers story context → reuses Mimir transcripts (or transcribes) → classifies clips → invokes rough-cut-agent → creates Cutter timeline |
| **StoryResearch** | Saga custom action | Generates AI research notes for a story (scripts, key facts, interview questions, angles) via Amazon Nova Pro |
| **SummarizeContent** | Mimir custom action | Transcript + visual video summaries via Amazon Nova Pro (or Nova 2 Lite, `VideoModelId`); runs Amazon Transcribe as a fallback when an item has no transcript |
| **ChapterizeContent** | Mimir custom action | Transcript-informed chapters via Amazon Nova Pro (or Nova 2 Lite, `VideoModelId`), written as Mimir timed metadata |
| **VerticalReframe** | Mimir custom action | Smart crops video to 9:16, 1:1, or 4:5 using MediaConvert Smart Cropping |
| **ReframeWithGraphics** | Mimir custom action | Smart crop + Lottie motion-graphics overlay composited per aspect ratio |
| **ReframeCustom** | Mimir custom action | Per-scene 9:16 reframe: Amazon Rekognition scene detection, CROP or TILE layout per scene, graphics overlay |
| **SagaFeedsWebhook** | Mimir webhook (item creation) | Matches wire feed items to Saga stories |

### Summarizer Pipeline

The summarizer uses Amazon Nova Pro to generate concise video summaries. It intelligently handles video storage:

- **Customer-owned S3**: If Mimir's proxy, or else the original, is in an S3 bucket the Lambda can read (customer-managed storage configured in Mimir, listed in `SourceMediaBucketArns`; see [Customer-owned S3 media](#customer-owned-s3-media)), the summarizer uses the S3 URI directly — no data movement required.
- **Mimir-managed storage**: If the video is in Mimir's storage tenancy (not directly accessible via S3), the summarizer downloads the video via Mimir's proxy URL and stages it to a temporary S3 bucket before sending to Nova.

This means the pipeline works out-of-the-box with Mimir's hosted storage, but also optimizes for zero-copy when customers bring their own S3 buckets.

### Chapterize Pipeline

The chapterizer uses Amazon Nova Pro to analyze video content and generate chapter markers at logical scene transitions. Chapters are written as timed metadata in Mimir. The number of chapters scales with video duration (~1 per 20 seconds). Consecutive chapters with identical titles are automatically merged.

### Live recordings: Summarize and Chapterize from MP4 windows

A Mimir **live recording without a flat file** is a finished live recording (NDI, SRT...) that Mimir keeps only as MPEG-TS segments: `liveRecording` set, no `proxy`, no `highRes`, `media.segmentCount` above 0. The segments are `webproxy.NNNNNN.ts` and `highres.NNNNNN.ts` (six digits, about 2 s each) in `s3://<generatedContentLocation.generatedMediaLocationId><itemId>/`, with no playlist. Nova does not read joined MPEG-TS, so Summarize and Chapterize first turn the recording into MP4 windows:

- The `<prefix>-live-flatten-handler` Lambda (FFmpeg layer) cuts the recording into **15-minute windows** from `media.segmentCount` and `media.segmentDuration`. It reads each window's `webproxy` segments with GetObject (the names come from the count, so no ListBucket), joins them, and remuxes them to MP4 with `ffmpeg -c copy -bsf:a aac_adtstoasc -movflags +faststart`. Nothing is re-encoded. If a `webproxy` segment is missing, the window uses the `highres` segments. A 15-minute `webproxy` window is about 160 MB, well under Nova's 1 GB limit, and at 15 minutes Nova still samples one frame per second.
- Windows go to the staging bucket under `live-flat/<itemId>/<startSeg>-<endSeg>.mp4`. A later run of either action reuses an existing window file. The window files expire after `StagedMediaRetentionDays` (default 3).
- **Up to one window** (15 minutes): the MP4 goes to the normal video path, with the transcript excerpt, as for any item.
- **Longer**: the state machine runs one model call per window, 4 at a time, with the window's MP4 and that window's slice of the transcript. Chapterize offsets each window's chapters by the window start and merges them into one ordered, gapless list from 0 to the duration; a chapter that runs over a window boundary under the same title stays one chapter. Summarize writes notes per window and then one summary from the notes. Results record `mode: 'video-windows'`, `videoSource: 'live-flat'` and `liveWindows`.
- **Cap**: 24 windows (6 hours). A longer recording uses the transcript alone (`LiveTooLong`).
- **Access**: the segment bucket must be listed in `SourceMediaBucketArns` (for example `arn:aws:s3:::example-proxy-*`), which grants the live-flatten role `s3:GetObject` on `<arn>/*`. Its other S3 permission is GetObject and PutObject on `live-flat/*` in staging. A media bucket policy that names roles must name `<prefix>-live-flatten-handler` (CDK output `LiveFlattenHandlerRoleArn`, Terraform `live_flatten_handler_role_arn`).
- **Cost**: at the Nova Pro video rate measured earlier (about $0.014 per minute of video), about $0.84 per recorded hour for each action, so a 4 h 17 min meeting costs about $3.60 to summarize and the same to chapterize. Lambda and S3 requests add a few cents.

When the window step cannot give a video, the action uses the transcript alone and records why in `modeReason`: `LiveTooLong`, `LiveBucketNotListed`, `LiveSegmentsMissing`, `LiveNoSegmentInfo`, `LiveNoSegmentLocation`, `LiveFlattenFailed` (an FFmpeg or S3 error, with `modeDetail`) or `LiveVideoRejected` (Nova refused a one-window MP4).

### Transcript-only Summarize and Chapterize

Some items have no video file Nova can read. One case is a live recording without a flat file whose windows could not be made (see above). Another is a Mimir proxy larger than Nova's 1 GB S3 video limit, which is not downloaded. For these items Summarize and Chapterize work from the transcript alone, either Mimir's transcript (`timedTranscriptUrl`) or the Amazon Transcribe output of the same run:

- **Summarize** writes the summary from the transcript. A transcript up to 400,000 characters goes in one model call; a 4-hour meeting is about 200,000. A longer transcript is summarized part by part, and those notes are then summarized into one text.
- **Chapterize** sends the timed transcript as numbered segments (one sentence, or at most 60 words, each with its start time) and asks the model where each chapter starts. Each chapter starts at the start time of its segment, so the chapters are ordered and gapless. The first starts at 0 and the last ends at the item's duration (Mimir's `technical_media_duration`, else `mediaDuration`, else the end of the transcript). The target is about one chapter per 6 minutes, from 3 to 40 chapters. A transcript with no timestamps cannot be chaptered.

The result and the log record `mode: 'transcript-only'` and the reason (`NoVideoFile`, `VideoTooLarge`, or one of the live reasons above). Results from items read with their video record `mode: 'video'`. When the item has no transcript either, the item fails with an error that names the case, the same text from both actions, for example `Mimir item <id> is a segmented live recording, no flat file (7703 segments, no proxy or highRes) and has no transcript; generate a proxy or transcript in Mimir and retry`.

When there is no `timedTranscriptUrl`, the [wait for Mimir's own transcription](#mimir-integrations-auto-registered) runs first, as for any item. After that wait, a live recording without a flat file goes straight to the window step and then the Summarize or Chapterize step: it does not wait 20 minutes for a proxy that never comes, and Amazon Transcribe is not run on video it cannot read. With a `timedTranscriptUrl` it goes to the window step too. Every other item is handled as before.

### Smart Reframe Pipeline

The reframe pipeline uses AWS Elemental MediaConvert with Smart Cropping (powered by Elemental Inference) to intelligently crop landscape video to portrait/square formats while keeping the region of interest centered.

**Supported aspect ratios:**
- **9:16** — vertical (TikTok, Reels, Shorts)
- **1:1** — square (Instagram feed)
- **4:5** — portrait (Instagram, Facebook)

The pipeline creates a new Mimir item with the reframed video, copies metadata from the original, and creates a relation between them. Smart Cropping uses AI to track the region of interest frame-by-frame, producing smooth, professional-looking crops.

**Note:** MediaConvert Smart Cropping is only available in **us-west-2**. The pipeline stages video to S3, runs the MediaConvert job cross-region, then uploads the result back to Mimir. Uses the same smart S3 resolution as the summarizer (direct access if available, proxy download if not).

### Rough Cut Agent Pipeline

The rough-cut-agent is a multi-stage AI pipeline that generates broadcast news rough cut timelines:

1. **Script Analysis** (Claude Sonnet) — Parses broadcast scripts into typed sections (anchor intro, reporter standup, VO narration, SOT soundbites, B-roll cues)
2. **Source Material Search** (Claude Sonnet) — Matches script sections to source clips using transcript text search + Nova multimodal embeddings. Interview soundbites are trimmed to start at the interviewee's answer (interviewer questions excluded)
3. **VO Detection** — Identifies reporter-provided voice-over in standup clips vs sections needing Polly synthesis
4. **VO Synthesis** — Generates voice-over audio via Amazon Polly, uploads to Mimir
5. **Timeline Assembly** (Claude Sonnet) — Chooses clips per script section; Python then recomputes all timeline positions deterministically (narrative clips packed back-to-back in script order)
6. **Broadcast Track Layout** (Python) — V1 is a gapless program track: interview SOTs plus B-roll cover under every VO section (nat sound at reduced gain). V2 carries cutaways only over jump cuts between soundbite segments. B-roll picks are restricted to camera-stable, locked-off footage (minimum 3s clips) using the per-clip stability maps
7. **Timeline Creation** — Creates the Mimir Cutter timeline with multi-track audio channel mapping (V1 audio → A1/A2, V2 → A3/A4, VO → A5)

### Camera-Stability Analysis

At ingest, every video clip is scored for camera stability (FFmpeg deshake + blurdetect in a single decode pass). Per-second motion magnitude, direction coherence, and sharpness classify each second as stable, intentional pan, settle, jiggle, wobble, shaky, or soft (out of focus). A usable/unusable segment map is written to S3 (`stability/{itemId}/segments.json`) and consumed by the rough cut agent so B-roll never lands on operator hunting, reframing, or focus-hunting moments. Thresholds are environment-tunable on the `stability-analysis-handler` Lambda (including a low-light contrast setting for dark footage), and the per-second metrics are retained so rules can be re-tuned without re-running FFmpeg. `scripts/backfill-stability.sh` analyzes clips ingested before this feature existed.

### Mimir + Saga MCP Server

The mimir-mcp-server exposes 15 Mimir and Saga API tools via MCP (Model Context Protocol) for integration with Amazon Quick Suite, Kiro, and other MCP clients. Deployed on AgentCore Runtime behind an AgentCore Gateway with Cognito JWT auth.

**Tools**: search_assets, get_asset_details, get_folder_contents, get_asset_transcript, get_asset_comments, get_item_thumbnail, update_item_metadata, get_recent_items, search_stories, get_story_details, create_story, update_story_content, get_story_assets, get_story_notes, add_story_note

## Quick Start: Connect MCP Server to Quick Suite

After deploying, run the config script to get all connection details:

```bash
./scripts/get-mcp-config.sh
```

Then in Amazon Quick Suite:

1. Click the **gear icon** (bottom-left) to open Settings
2. Go to **Integrations → Actions**
3. Click **Add action** and select **MCP**
4. Enter the values from the script output:
   - **Server URL** — the Gateway MCP endpoint
   - **Auth Type** — OAuth 2.0 Client Credentials
   - **Token URL** — the Cognito token endpoint
   - **Client ID** — the Cognito app client ID
   - **Client Secret** — the Cognito app client secret
   - **Scope** — `mcp-gateway/invoke`
5. Save — Quick Suite will auto-discover all 15 Mimir + Saga tools

## Quick Start: Connect MCP Server to Kiro

Run the config script which generates a ready-to-use Kiro config with a fresh bearer token:

```bash
./scripts/get-mcp-config.sh
```

Copy the JSON output into `.kiro/settings/mcp.json`. Note: the token expires in 1 hour — re-run the script to refresh.

## Project Structure

```
├── agents/
│   ├── rough-cut-agent/       # Rough cut timeline generation (Python, Strands SDK)
│   ├── mimir-mcp-server/      # MCP server for Mimir + Saga (Python, MCP SDK)
│   └── xml-processor-agent/   # Wire feed XML processing
├── lambda/                    # Lambda function handlers
├── lib/
│   ├── infrastructure-stack.ts     # Main CDK stack (API Gateway, Step Functions, S3, etc.)
│   ├── agentcore-stack.ts          # Bedrock AgentCore runtimes
│   ├── mcp-gateway-stack.ts        # AgentCore Gateway + Cognito auth
│   ├── observability-stack.ts      # Logging stack
│   ├── saga-feeds-stack.ts         # Wire feeds stack
│   └── constructs/                 # Reusable CDK constructs (AgentCore, MultiAgentCore)
├── scripts/                   # Utility and operational scripts
├── deploy.sh                  # One-command deployment (all 5 stacks)
└── parameters.json            # API keys (not committed)
```

## Prerequisites

- Node.js 22+
- AWS CLI configured with appropriate credentials
- AWS CDK v2
- Python 3.10+ (for agents)

> For the one-click CloudFormation deployment below, you only need an AWS account and your Mimir/Saga API keys — CodeBuild handles everything else.

## One-Click Deployment (CloudFormation + CodeBuild)

Deploy without a local development environment. A small CloudFormation stack creates a CodeBuild project that clones this repository, seeds your configuration, and runs `deploy.sh` automatically.

1. Launch the pipeline stack. No clone required — fetch the template straight from GitHub:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/aws-samples/sample-mimir-saga-ai-media-pipelines/main/scripts/deploy-pipeline.yaml -o deploy-pipeline.yaml && \
   aws cloudformation create-stack \
     --stack-name MSAI-DeployPipeline \
     --template-body file://deploy-pipeline.yaml \
     --capabilities CAPABILITY_NAMED_IAM \
     --parameters \
       ParameterKey=MimirApiKey,ParameterValue='sakm....' \
       ParameterKey=SagaApiKey,ParameterValue='...' \
       ParameterKey=MimirInstance,ParameterValue=us \
       ParameterKey=MimirAllowedTenant,ParameterValue='<your-mimir-tenant-id>'
   ```

   `MimirInstance` (default `us`) sets the Mimir API host, `https://<MimirInstance>.mjoll.no`, for every function that calls Mimir and for the registration of the custom actions and webhooks. The Mimir token issuer and audience are derived from it at deploy time. Set `MimirAllowedTenant`, or any Mimir user in your region can trigger your custom actions; see [Mimir custom action authentication](#mimir-custom-action-authentication).

   Or upload `scripts/deploy-pipeline.yaml` in the [CloudFormation console](https://console.aws.amazon.com/cloudformation/home#/stacks/create) and fill in the parameters.

   The stack stores each key in its own Secrets Manager secret (see the `MimirApiKeySecretArn` and `SagaApiKeySecretArn` outputs). The CodeBuild project references those secrets as `SECRETS_MANAGER` environment variables, so no key value appears in the project or build definitions. When you update the pipeline stack later, keep the existing key values ("Use existing value" in the console, `UsePreviousValue=true` in the CLI); clearing a key deletes its secret.

2. Stack creation automatically starts the first build (~30–45 minutes). Follow progress via the `BuildConsoleUrl` stack output.
3. Your `parameters.json` is persisted in SSM SecureString parameters (`/MimirSagaAI/DeploymentConfig/parameters`, and `/MimirSagaAI/DeploymentConfig/parameters-2` for the keys that do not fit in the first), so re-deploys are one command. Every SSM parameter the stacks create sits under the same root, the PascalCase of `ProductName` (`/MimirSagaAI/infrastructure/...`, `/MimirSagaAI/agentcore/...`), so deployments with different product names can share an account:

   ```bash
   aws codebuild start-build --project-name MSAI-DeployPipeline-build
   ```

   Each build pulls the latest code from the configured branch and redeploys.

To change configuration later, pass the new values once as overrides; the build saves them to SSM. Stack parameters reach a later build only for keys the saved config lacks (see [Pipeline stack parameters](#pipeline-stack-parameters)).

```bash
aws codebuild start-build --project-name MSAI-DeployPipeline-build \
  --environment-variables-override \
    name=MSAI_PARAM_OVERRIDES,value='{"SummaryFieldName":"ai_summary"}',type=PLAINTEXT
```

For a value with a comma, such as a list of bucket ARNs, pass the override as a JSON file instead (see [Set new parameters](docs/UPGRADING.md#set-new-parameters)).

Never pass API keys in `--environment-variables-override` as `PLAINTEXT`: override values are stored on the build record. To change a key, update the `MimirApiKey`/`SagaApiKey` stack parameters (which updates the pipeline secrets) and update the same values in the SSM config parameter, which is authoritative after the first build. Then start a new build.

Each build log shows what the build changed in the saved config, before the deploy: after the overrides it prints `Config unchanged (<n> keys)`, or `Config diff (restored from SSM -> this build)` with one line per key added, changed or removed and what changed it (`stack, new key`, `override`, `ARN pin`, `cleared next to ARN`), for example `changed SummaryFieldName: description -> ai_summary [override]`. A first build lists every key as added. Keys that hold secrets show only `(set)`, `(cleared)` or `(empty)`; other values are cut to 60 characters, with URL credentials and query strings masked. The diff only reports: it never stops a build.

### Pipeline stack parameters

Every deploy setting of `parameters.json` is a parameter of the pipeline stack, with the same default. Parameters seed `parameters.json` (stored in SSM) on the first build; after that, change a value with `MSAI_PARAM_OVERRIDES` or in the SSM parameter, as above. A later build takes a parameter from the stack only when the saved config has no such key, which is the case for a parameter new in the release you upgrade to: set it on the stack when you update the stack, and the next build adds it to SSM (log line `Adding parameter (stack, new key): <key>`). A key the saved config already has is never changed from the stack. The existing-secret ARNs are the other exception: they apply on every build (see [Using existing secrets](#using-existing-secrets)).

| Parameter | Default | What it sets |
|---|---|---|
| `MimirApiKey`, `SagaApiKey` | blank | API keys (NoEcho). Stored in Secrets Manager secrets the stack creates. Required on first deploy unless the matching `*SecretArn` is set |
| `MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn` | blank | Existing secrets to use instead of pasted values |
| `SecretsKmsKeyArns` | blank | Customer managed KMS keys of those existing secrets (comma-separated, no spaces) |
| `MimirInstance` | `us` | Mimir API host, `https://<MimirInstance>.mjoll.no` |
| `SagaApiUrl` | blank | Saga REST API base URL. Required unless `SagaApiUrlSecretArn` is set |
| `SummaryFieldName` | `description` | Mimir field the summary is written to |
| `MimirContentTypeFieldId`, `MimirClipTypeFieldId` | blank | Optional. IDs of your Mimir content type and clip type fields, if your metadata form has them. Blank turns off clip labelling and the Reframe social-post tag; see [Mimir metadata field IDs](#mimir-metadata-field-ids-optional) |
| `MimirRawContentTypeValue`, `MimirSocialPostContentTypeValue` | `raw`, `02_social_post` | Content type values for those two steps; see [Mimir metadata field IDs](#mimir-metadata-field-ids-optional) |
| `EnableTranscribeFallback` | `true` | Transcribe items with no Mimir transcript |
| `MimirAllowedIssuer`, `MimirAllowedAudience` | blank (derived) | Mimir token issuer and app client IDs; see [Mimir custom action authentication](#mimir-custom-action-authentication) |
| `MimirAllowedTenant` | blank | Your Mimir tenant id (recommended) |
| `ProductName` | `Mimir Saga AI` | Stack and SSM naming |
| `VisibilityGroupMap` | blank | Mimir visibility group per ingest source (JSON) |
| `GraphicsTemplatePrefix` | `graphics-overlay` | Reframe + Graphics template name; see [Choosing the template](#choosing-the-template) |
| `SourceMediaBucketArns` | blank | Customer media buckets that Summarize, Chapterize, Embed Video Content and Rough Cut read the Mimir proxy, else the original, from in place, and that the Reframe actions read the original from in place; list the proxy and the original buckets (comma-separated bucket ARNs, no spaces, `*` and `?` allowed); see [Customer-owned S3 media](#customer-owned-s3-media) |
| `AgentModelId` | `us.anthropic.claude-sonnet-4-6` | Bedrock model the Rough Cut agent plans with (Generate VO, VOSOT, AI VO, Package): `us.anthropic.claude-sonnet-4-6` (Claude Sonnet 4.6), `us.anthropic.claude-sonnet-5-5` (Claude Sonnet 5.5, lower list price), `us.anthropic.claude-haiku-5-5` (Claude Haiku 5.5, lowest cost), `us.amazon.ergo-1.0` (Amazon Ergo 1.0, open weights; the account needs Bedrock access to Ergo, see [Agent Model](#agent-model)) or `us.anthropic.claude-opus-5-5` (Claude Opus 5.5, highest cost, see [Agent Model](#agent-model)). With inference profiles on, a model other than the default gets a profile named after it (for example `msai-rough-cut-agent-model-ergo-1-0`) |
| `VideoModelId` | `us.amazon.nova-pro-v1:0` | Bedrock model for the calls that send video or images (Summarize, Chapterize, Reframe Custom scene analysis): `us.amazon.nova-pro-v1:0` (Amazon Nova Pro) or `us.amazon.nova-2-lite-v1:0` (Amazon Nova 2 Lite, lower cost). Story research, graphics classification and the agents keep their own models. With inference profiles on, each of those workflows gets a profile named after the chosen model (for example `msai-summarize-nova-2-lite`). On a test set of local news clips Nova 2 Lite cost about 37% of Nova Pro per call, but it declined to chapterize some clips of firearms in a gun store, which fails the Chapterize action |
| `HeadlineModelId` | `us.amazon.nova-pro-v1:0` | Bedrock model that writes the Reframe + Graphics overlay lines (category, kicker, headline, location) from the title, description and transcript, for Reframe + Graphics and Reframe Custom: `us.amazon.nova-pro-v1:0` (Amazon Nova Pro, $0.80 / $3.20 per 1M input / output tokens on the US profile), `us.amazon.nova-2-lite-v1:0` (Amazon Nova 2 Lite), `us.openai.gpt-6.2-sol` (OpenAI GPT-6.2 Sol, $2.20 / $11.00) or `us.anthropic.claude-haiku-5-5` (Claude Haiku 5.5, $0.11 / $0.55). The Nova models get temperature 0.1 and 256 output tokens. GPT Sol and Claude Haiku 5.5 refuse a temperature and reason before they answer, and the reasoning counts against the output tokens, so they get 2,048 (the reply is about 100 tokens); Claude Haiku 5.5 thinks at the lowest effort. GPT Sol thinks at its default effort, because Bedrock documents no Converse setting for its effort. With inference profiles on, both workflows get a profile named after the chosen model (for example `msai-reframe-graphics-gpt-6-2-sol`) |
| `EnableSagaFeeds` | `true` | `false` deploys without the Saga wire feeds (SagaFeedsStack is skipped) |
| `ManageAccountSettings` | `true` | Set `false` when the account already has Bedrock model invocation logging or X-Ray Transaction Search (for example from your own base infrastructure); the deploy then leaves those settings alone. See [Account-wide settings](#account-wide-settings) |
| `AlarmTopicArn` | blank | Existing SNS topic for the state machine failure alarms; blank creates one |
| `EnableEmbeddingsWebhook` | `true` | Register the Mimir Embed Video Content webhook |
| `EmbeddingsFilterField`, `EmbeddingsFilterValues` | blank | Embed only matching items, set both or neither; see [Embeddings Filter](#embeddings-filter-optional) |
| `RoughCutEmbedConcurrency` | `10` | Clips the rough cut embeds at once (1-30) |
| `StagedMediaRetentionDays` | `3` | Days staged media copies are kept (1 or more): reframe outputs in the reframed-videos bucket, current and noncurrent versions, and staged video copies in the staging bucket; transcripts and embeddings keep 7 days; see [Where reframed outputs go](#where-reframed-outputs-go) |
| `PollyEngine`, `PollyVoiceId` | `generative`, `Stephen` | AI voice-over voice |
| `CostAllocationTags` | blank | Your own cost allocation tags, `Key=Value,Key2=Value2` or a JSON object (at most 48); see [Cost allocation](#cost-allocation). Activate the keys in the payer account's Billing console to see them in Cost Explorer |
| `WorkflowTagKey` | `MimirSagaWorkflow` | Key of the tag naming each resource's workflow; `none` turns it off. See [Cost allocation](#cost-allocation) |
| `EnableBedrockInferenceProfiles` | `true` | Call the Bedrock models through tagged application inference profiles, so Bedrock cost carries the tags; `false` in a Region or account without them. See [Cost allocation](#cost-allocation) |
| `RepoUrl`, `GitBranch`, `GitHubTokenSecretName` | this repo, `main`, blank | Deployment source |

### Using existing secrets

If your Mimir API key, Saga API key and Saga API URL already live in Secrets Manager, give their ARNs instead of the values. Nothing is pasted, and no copy of a value is made: the stack creates no secret for it, the build reads it from your secret, `parameters.json` and the SSM config hold only the ARN, and the deployed functions, agents and the Mimir registration read your secret directly. `deploy.sh` never writes to it.

Each secret must hold the bare value as a plain string (the key or the URL). A JSON secret (key/value pairs) is not supported yet: the build and the functions would use the whole JSON text as the key or URL, and the Saga API smoke test then fails with HTTP 401 or 403. Use the complete ARN, with its 6-character suffix. In step 1 above, replace the two key parameters with:

```bash
    ParameterKey=MimirApiKeySecretArn,ParameterValue='arn:aws:secretsmanager:<region>:<account>:secret:<mimir-key-name>-AbCdEf' \
    ParameterKey=SagaApiKeySecretArn,ParameterValue='arn:aws:secretsmanager:<region>:<account>:secret:<saga-key-name>-GhIjKl' \
    ParameterKey=SagaApiUrlSecretArn,ParameterValue='arn:aws:secretsmanager:<region>:<account>:secret:<saga-url-name>-MnOpQr' \
```

Set a value or its ARN, not both. When an ARN is set, the matching value is ignored, and the pipeline stack's own copy of a key is deleted. A Rule refuses both only when both are given explicitly (`MimirApiKey` together with `MimirApiKeySecretArn`, and the same for the Saga key and URL). It cannot see a NoEcho key kept with "Use existing value" (`UsePreviousValue=true`), the console's default on an update: that case is accepted, and the ARN wins. If a secret is encrypted with a customer managed KMS key, also pass `ParameterKey=SecretsKmsKeyArns,ParameterValue='arn:aws:kms:...:key/...'`: the build role and every role that reads one of the secrets get `kms:Decrypt` on those keys through Secrets Manager only, and the key policy must allow them. Secrets that use `aws/secretsmanager` need nothing more.

Unlike the other parameters, the ARNs apply on every build: an existing pipeline switched to existing secrets also clears the old values from the SSM config. The app stacks then stop managing their own Mimir key and Saga key/URL secrets (CloudFormation retains them; delete them yourself when nothing reads them). The pipeline stack's own `MimirApiKeySecret` and `SagaApiKeySecret` are not retained: blanking `MimirApiKey` or `SagaApiKey`, or setting its `*SecretArn`, deletes them. They are only build-time seed copies that the CodeBuild project reads; the app stacks keep theirs. The same settings work for a local deploy in `parameters.json` (`MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn`, `SecretsKmsKeyArns`), and Terraform has them as `mimir_api_key_secret_arn` and co. ([terraform/README.md](terraform/README.md#existing-secrets)).

To go back from existing secrets to pasted values, blanking the ARNs on the stack is not enough: the SSM config keeps the `*SecretArn` keys and the cleared values, and stack parameters seed `parameters.json` only when there is no SSM config. Do this in order:

1. Update the pipeline stack with `MimirApiKey`, `SagaApiKey` and `SagaApiUrl` set, and `MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn` and `SecretsKmsKeyArns` blank. This recreates the pipeline's seed copies of the keys and stops the build from pinning the ARNs.
2. Edit the SSM config `/MimirSagaAI/DeploymentConfig/parameters` (SecureString), and `/MimirSagaAI/DeploymentConfig/parameters-2` for a key kept there: set `MimirApiKey`, `SagaApiKey` and `SagaApiUrl` to the values, and blank or remove `MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn` and `SecretsKmsKeyArns`. `MSAI_PARAM_OVERRIDES` cannot do this: it skips blank values, and API keys must never go in a PLAINTEXT override. Alternatively, delete `/MimirSagaAI/DeploymentConfig/parameters` to re-seed the config from the stack parameters (the build then rewrites both), which also drops any other change saved there.
3. Start a build. The app stacks create new Mimir key and Saga key/URL secrets and write the values into them. Your existing secrets are left as they are.

> **Note**: The CodeBuild role uses `AdministratorAccess` because CDK deploys resources across many services. Scope it down for production accounts; keep `ssm:GetParameter` and `ssm:PutParameter` on both saved-config parameters (`.../DeploymentConfig/parameters` and `.../DeploymentConfig/parameters-2`). The role also has an explicit `secretsmanager:GetSecretValue` grant on the secrets the build reads, so CodeBuild can still resolve them after you scope it down: the key secrets the stack creates from pasted keys and the existing secret ARNs you give (up to three), plus `kms:Decrypt` on `SecretsKmsKeyArns` through Secrets Manager only.

## Local Deployment (for developers)

### Setup

1. Clone the repository
2. Copy `parameters.example.json` to `parameters.json` and fill in your values. Each entry is documented in the file:
   ```json
   [
     { "ParameterKey": "MimirApiKey",   "ParameterValue": "sakm...." },
     { "ParameterKey": "SagaApiKey",    "ParameterValue": "..." },
     { "ParameterKey": "SagaApiUrl",    "ParameterValue": "https://<your-saga-api>/v1" },
     { "ParameterKey": "MimirInstance", "ParameterValue": "us" },
     { "ParameterKey": "MimirAllowedTenant", "ParameterValue": "<your-mimir-tenant-id>" }
   ]
   ```
   Set `MimirAllowedTenant` (see [Mimir custom action authentication](#mimir-custom-action-authentication)); `MimirAllowedIssuer` and `MimirAllowedAudience` are derived at deploy time. Optional parameters: `SummaryFieldName`, `EnableTranscribeFallback`, `EnableEmbeddingsWebhook`, `EnableSagaFeeds`, `EmbeddingsFilterField`, `EmbeddingsFilterValues`, `PollyEngine`, `PollyVoiceId`, `GraphicsTemplatePrefix`, `RoughCutEmbedConcurrency`, `AlarmTopicArn`, and `ManageAccountSettings` (see [Account-wide settings](#account-wide-settings)), and `MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn`, `SecretsKmsKeyArns` to [use existing secrets](#using-existing-secrets) instead of `MimirApiKey`, `SagaApiKey` and `SagaApiUrl`, and `CostAllocationTags`, `WorkflowTagKey`, `EnableBedrockInferenceProfiles` for [Cost allocation](#cost-allocation) — see `parameters.example.json` for descriptions, [Embeddings Filter](#embeddings-filter-optional) and [Choosing the template](#choosing-the-template).
3. Install dependencies:
   ```bash
   npm install
   ```

### Deploy

```bash
./deploy.sh
```

Deploys all 5 stacks in dependency order: Observability → Infrastructure → AgentCore → SagaFeeds → McpGateway.

## Terraform Deployment

The same pipeline is also available as Terraform modules (`terraform/modules/artifacts` and `terraform/modules/pipeline`) for accounts managed with Terraform. Code and images are built in your account by CodeBuild, API keys are written to Secrets Manager as write-only values, and account-wide settings sit behind a flag. See [terraform/README.md](terraform/README.md) for how the modules work and how to pin them to a release tag, and [terraform/examples/standalone](terraform/examples/standalone/README.md) for a complete deployment.

## Configuration

### Agent Model

The rough-cut-agent model is configured via environment variables in `lib/agentcore-stack.ts`:

- `AGENT_MODEL_ID` — Model for every stage of the rough cut, set with `AgentModelId` (Terraform `agent_model_id`; default: Claude Sonnet 4.6, `us.anthropic.claude-sonnet-4-6`). If it is not accessible, the agent falls back to Amazon Nova Pro (`us.amazon.nova-pro-v1:0`) and logs an error
- `SCRIPT_ANALYSIS_MODEL_ID` — Model for script analysis (falls back to `AGENT_MODEL_ID`; the stack does not set it)

The agent sets the request per model: 16,000 max tokens for Claude and 32,000 for Amazon Ergo (it always reasons, and reasoning counts as output), temperature 0.3 except for Claude 5.x models (which refuse a temperature) and Ergo (which takes its default). The agent sends text only (transcripts, embedding matches, stability maps), so every offered model is a text model with Converse tool use.

**Claude Opus 5.5.** `us.anthropic.claude-opus-5-5` costs $4.40 / $22.00 per 1M input / output tokens on the US profile, a third more than Sonnet 4.6 ($3.30 / $16.50) and twice Sonnet 5.5. It always uses adaptive thinking, and its thinking tokens count against the agent's 16,000 max tokens, so a long JSON stage has less room for its answer than on Sonnet 4.6. It refuses a forced tool choice (`toolChoice` `any` or `tool`); the agent never forces one and lets the model pick its tools.

**Amazon Ergo.** `us.amazon.ergo-1.0` runs only through the US or global cross-Region inference profile (no in-Region inference; `amazon.ergo-1.0` on its own returns "on-demand throughput isn't supported"). Its US profile can route to us-east-1, us-east-2, us-west-1 and us-west-2, one more Region (us-west-1) than the US profiles of the other offered models (us-east-1, us-east-2, us-west-2). If an AWS Organizations service control policy denies any of those Regions, every Ergo call fails with `AccessDeniedException ... with an explicit deny in a service control policy`; allow Bedrock invocation in all of the profile's destination Regions (for example, exempt calls made through US inference profiles with the `bedrock:InferenceProfileArn` condition) before you select Ergo. Check the Regions with `aws bedrock get-inference-profile --region us-east-1 --inference-profile-identifier us.amazon.ergo-1.0 --query 'models[].modelArn'`. Its terms are the AWS Customer Agreement, with no AWS Marketplace subscription. The account must be able to invoke Ergo: check with `aws bedrock-runtime converse --region us-east-1 --model-id us.amazon.ergo-1.0 --messages '[{"role":"user","content":[{"text":"Say OK."}]}]' --inference-config '{"maxTokens":1024}'` before you select it. An account without Ergo access gets `ValidationException: The provided model identifier is invalid` on every Ergo call (and `amazon.ergo-1.0` is missing from `aws bedrock list-foundation-models`); creating the `msai-rough-cut-agent-model-ergo-1-0` inference profile is then likely to fail the deploy (`GetInferenceProfile` already answers "not found" for `us.amazon.ergo-1.0` in such an account), and with inference profiles off every rough cut falls back to Nova Pro. No client upgrade is needed: the model ID is a plain string to Converse, and the agent image installs the current `boto3` and `strands-agents` at build time.
- `POLLY_VOICE_ID` — Amazon Polly voice for VO synthesis (default: `Stephen`, set with `PollyVoiceId`)
- `POLLY_ENGINE` — Amazon Polly engine (default: `generative`, set with `PollyEngine`). Matthew on the neural engine costs about half as much ($16 vs $30 per 1M characters): set `PollyVoiceId` to `Matthew` and `PollyEngine` to `neural` in `parameters.json` and redeploy. Matthew generative is also available.

### Mimir Integrations (Auto-Registered)

The following are automatically registered in Mimir on every deploy via a CDK custom resource:

- **Summarize** custom action → `POST /actions/summarizer`
- **Chapterize** custom action → `POST /actions/chapterize`
- **Reframe 9:16** custom action → `POST /actions/reframe-9-16`
- **Reframe 1:1** custom action → `POST /actions/reframe-1-1`
- **Reframe 4:5** custom action → `POST /actions/reframe-4-5`
- **Reframe + Graphics** custom action → `POST /actions/reframe-with-graphics` (with the producer-editable Title, Summary, GFX and Add Text on Scr fields)
- **Reframe Custom** custom action → `POST /actions/reframe-custom`
- **Embed Video Content** webhook → `POST /webhook/item-embed` (triggers on video item creation; optionally filtered, see [Embeddings Filter](#embeddings-filter-optional))

These are idempotent — safe to run on every deploy. If someone deletes them in the Mimir UI, the next deploy recreates them.

#### Mimir API key permissions

Every Mimir call the stack makes runs as the Mimir user that owns `MimirApiKey`, so that user's role must allow:

| Permission | Mimir API calls | Used by |
|---|---|---|
| Read items | `GET /api/v1/items/{id}`, `GET /api/v1/search`, folder lookups | every action |
| Read transcripts | `timedTranscriptUrl` on the item (Mimir has no `GET /api/v1/items/{id}/transcript`; it answers 405) | Summarize, Chapterize, Rough Cut |
| Edit metadata (required) | `PATCH /api/v1/itemMetadata/{id}` | Summarize (the summary field; without it every item fails at `UpdateMimirWithSummary` with Mimir `403 User is not permitted to update metadata`), Rough Cut, Saga feeds, reframe outputs |
| Edit timed metadata and metadata definitions | `PUT /api/v1/items/{id}/timedMetadata`; `GET`/`POST`/`PUT /api/v1/mdfs` to find or create the ChapterMarker definition | Chapterize |
| Edit transcripts | `PUT /api/v1/items/{id}/transcript` | Summarize and Chapterize when `EnableTranscribeFallback=true`, only on items with Mimir transcription off |
| Create items and upload | `POST /api/v1/items`, `/items/{id}/upload`, relations, `POST /api/v1/stories/{id}/items` | Reframe actions, Saga feeds |
| Manage custom actions and webhooks (admin) | `/config/api/v1/config/customActions`, `/config/api/v1/config/webhooks` | the registration above, on every deploy |

A missing permission shows as Mimir `403 This action is not allowed.`, and the step's error names it, for example `the Mimir API key's user lacks permission for editing metadata on item <id>`. If the user cannot read an item's transcript, Summarize and Chapterize treat the item as having none and, with `EnableTranscribeFallback=true`, run Amazon Transcribe. A transcript that cannot be published back to Mimir is not an error: the run goes on with the Amazon Transcribe output and records `transcriptPublish.published: false` with the reason in the execution.

**Mimir's own transcription.** When an item has Mimir transcription on (`transcriptionEnabled: true`) and it is still running (no `timedTranscriptUrl` yet, `transcriptionState` such as `progressing`), Summarize and Chapterize (with `EnableTranscribeFallback=true`) wait for it: every 60 seconds they re-fetch the item, for at most 20 minutes, and use Mimir's transcript as soon as it appears. If Mimir's transcription fails, reports done without a transcript the API key's user can read, or is still running after 20 minutes, the run uses Amazon Transcribe instead. The execution records why in `mimirTranscription` `{state, waitedSeconds, outcome}`. The pipeline never overwrites a transcript Mimir makes: on an item with Mimir transcription on, the Amazon Transcribe output feeds the summary or chapters only and is not published (`transcriptPublish.skipped: true`). When Amazon Transcribe has to download the Mimir proxy and the item has none yet (Mimir is still processing it), the run waits for it the same way, within the same 20 minutes, and otherwise fails the item with `Mimir item <id> is still processing (no proxy yet); retry when it is ready` (`mimirProxy` in the execution).

#### Mimir custom action authentication

Mimir sends the user's Cognito ID token with every custom action (`includeJWT`). `mimir-handler` verifies it in three steps:

| Check | Parameter | Set by | Fails with |
|---|---|---|---|
| Token issued and signed by your Mimir region's user pool | `MimirAllowedIssuer` | derived by `./deploy.sh` | `401` (every action, while blank) |
| Token audience is Mimir's web-app client | `MimirAllowedAudience` | derived by `./deploy.sh` | `401` |
| Token belongs to **your** Mimir tenant (`mimir:tenant_id` claim) | `MimirAllowedTenant` | **you** | `403` |

Mimir uses one Cognito user pool and one app client for **all tenants in a region** (published at `https://<MimirInstance>.mjoll.no/api/v1`). The issuer and audience checks therefore only prove the caller is *some* Mimir user in that region. **Without `MimirAllowedTenant`, any Mimir user in the same region, in any tenant, can trigger your custom actions.** Each such request is allowed and logs a warning naming the caller's tenant; `cdk synth`/`deploy` also warn.

Deployer steps:

1. Set `MimirInstance` (e.g. `us`). `./deploy.sh` reads `https://<MimirInstance>.mjoll.no/api/v1` (public, no login) and passes the issuer and audience to CDK. Values you put in `MimirAllowedIssuer` / `MimirAllowedAudience` win. If your Mimir host is not `<instance>.mjoll.no`, export `MIMIR_API_BASE=https://<your-mimir-host>` before `./deploy.sh`; the stack then uses that host for every Mimir API call as well.
2. Set `MimirAllowedTenant` to your Mimir tenant id. If you don't know it, either ask Mimir support, or deploy once without it, run any custom action (e.g. **Summarize**), and search the `<prefix>-mimir-handler` CloudWatch log for `MIMIR_ALLOWED_TENANT is not set; allowing tenant`. The quoted value is the tenant of the user who ran the action; confirm it is yours.
3. Redeploy. For the CodeBuild deployment, pass `MSAI_PARAM_OVERRIDES='{"MimirAllowedTenant":"<id>"}'` to `start-build`.

If the issuer lookup fails at deploy time, `./deploy.sh` prints a warning and deploys with the issuer blank: every custom action is then rejected with `401` until you set `MimirAllowedIssuer` (the `clientConfig.cognitoEndpoint` value at that URL) and redeploy. Deploying with plain `cdk deploy` skips the lookup, so set both values yourself.

Troubleshooting: the one-click pipeline's build ends with a Mimir smoke test (`scripts/mimir-smoke-test.sh`), so a build that fails with `Mimir smoke test FAILED` names the cause: HTTP 401 means the Mimir API key was rejected, HTTP 403 that the key lacks permissions, `could not resolve the host` a wrong `MimirInstance`, and `MimirAllowedIssuer is blank` the failed issuer lookup above. The config is saved to SSM before the check, so fix the key secret or the saved value and re-run the build.

### Customer-owned S3 media

When Mimir stores media in your own S3 buckets, the AI steps can read it straight from S3 instead of downloading Mimir's proxy and staging a copy. They prefer the **proxy** in place: Mimir's proxy is a small H.264 MP4, so it is within every service's size limit and in a format every service reads, and it is cheaper for Nova to process than a full-resolution original. They use the **original** in place only when there is no usable proxy (for example, Mimir has not made it yet), and stage the proxy as before when neither can be read. Reframe, Reframe + Graphics and Reframe Custom render the high-resolution original, and now read it in place too (see [Reframe](#reframe-reading-the-original-in-place) below).

- **Proxy:** Mimir's pre-signed proxy URL is a plain S3 URL in your bucket (for example `https://example-proxy-<station>-<n>-us-east-1.s3.us-east-1.amazonaws.com/<itemId>/proxy_1.mp4?X-Amz-…`). The pipeline takes the bucket and key from it (virtual-hosted, legacy `<bucket>.s3.amazonaws.com` and path-style URLs; the key is URL-decoded and the query string ignored). A proxy URL on any other host, such as CloudFront or a Mimir host, is not read in place.
- **Original:** Mimir reports its location in the item's ingest source fields (`ingestSourceS3Bucket`, `ingestSourceFullPath`).

These steps can read the proxy or the original in place:

| Action | Step | Reads the video with |
|---|---|---|
| Summarize, Chapterize | the Nova call (`SummarizeContent`, `ChapterizeContent`) | the Summarize / Chapterize Lambda role |
| Summarize, Chapterize | the Amazon Transcribe fallback (`CheckSourceAccessFor*`, `StartTranscribeFor*`) | the transcribe-handler role (Amazon Transcribe reads the media as the caller) |
| Embed Video Content | `StageVideoToS3`, then `TriggerEmbedding` | video-to-s3-handler (`HeadObject`), then the embedding-trigger-handler role (Bedrock reads the input as the caller) |
| Rough Cut (Generate VO, VOSOT, AI VO, Package) | `TranscribeAssets`: `DownloadVideo`, then `StartTranscribeJob` | video-to-s3-handler (`HeadObject`), then the transcribe-handler role |
| Rough Cut | `EnsureEmbeddings`: `CheckSourceAccess`, then `StartEmbedding` | the embedding-trigger-handler role |
| Summarize, Chapterize (live recording without a flat file) | `PlanLiveWindows*`, `FlattenLiveWindows*` (MPEG-TS segments, GetObject only) | the live-flatten-handler role |
| Reframe, Reframe + Graphics | `StartVerticalReframe` / `StartSmartCrop` (MediaConvert smart crop) | vertical-reframe-handler (`HeadObject`), then the MediaConvert service role (MediaConvert reads `FileInput` as that role) |
| Reframe Custom | `RCStartRekognition` (check), then each `RCStartSceneEncode` (MediaConvert crop) | reframe-custom-cmaf-handler (`HeadObject`), then the MediaConvert service role |

The camera-stability analysis in Embed Video Content and the rough-cut agent do not get this grant. The stability Lambda already had `s3:GetObject` on every bucket (an older grant this setting does not change), so it reads the video Embed read in place (proxy or original) when the bucket policy lets it and otherwise uses the Mimir proxy URL; the agent reads only transcripts and stability maps from the staging bucket.

**Parameter.** Set `SourceMediaBucketArns` (Terraform: `source_media_bucket_arns`, a list) to the buckets, as comma-separated S3 bucket ARNs with no key part and no spaces. List the proxy buckets as well as the original buckets: a proxy in a bucket that matches no entry is not read in place. The IAM wildcards `*` and `?` are allowed in the bucket name, so one entry can cover many buckets:

```
arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*
arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*,arn:aws:s3:::media-archive
```

Prefer wildcards to one ARN per bucket: the deploy keeps its whole configuration in one SSM parameter of at most 4096 characters. Blank (the default) grants nothing. Embed and the Rough Cut `TranscribeAssets` step then always stage the proxy with no `HeadObject`; Summarize, Chapterize and the Rough Cut `EnsureEmbeddings` step keep their earlier behaviour (a plain `HeadObject`, which only succeeds when the original is readable another way, for example in the same account).

**Permissions.** The deploy grants eight Lambda roles and the MediaConvert service role `s3:GetObject` on `<arn>/*` for each entry, and nothing else: no `s3:ListBucket`, no writes, no tagging, no deletes. Other roles get no access to these buckets. The roles have fixed names (`msai-…` with the default product name):

| Role name | CDK output (CoreStack) | Terraform output |
|---|---|---|
| `<prefix>-summarizer-handler-infra` | `SummarizerHandlerRoleArn` | `summarizer_handler_role_arn` |
| `<prefix>-chapterize-handler` | `ChapterizeHandlerRoleArn` | `chapterize_handler_role_arn` |
| `<prefix>-video-to-s3-handler` | `VideoToS3HandlerRoleArn` | `video_to_s3_handler_role_arn` |
| `<prefix>-transcribe-handler` | `TranscribeHandlerRoleArn` | `transcribe_handler_role_arn` |
| `<prefix>-embedding-trigger-handler` | `EmbeddingTriggerHandlerRoleArn` | `embedding_trigger_handler_role_arn` |
| `<prefix>-live-flatten-handler` | `LiveFlattenHandlerRoleArn` | `live_flatten_handler_role_arn` |
| `<prefix>-vertical-reframe-handler` | `VerticalReframeHandlerRoleArn` | `vertical_reframe_handler_role_arn` |
| `<prefix>-reframe-custom-cmaf-handler` | `ReframeCustomCmafHandlerRoleArn` | `reframe_custom_cmaf_handler_role_arn` |
| `<prefix>-media-convert-role` (MediaConvert service role) | `MediaConvertRoleArn` | `media_convert_role_arn` |

The first update after this change replaces the three new fixed-name roles (vertical-reframe-handler, reframe-custom-cmaf-handler, MediaConvert); a reframe running at that moment can fail once.

**Bucket policies (buckets in other accounts).** A bucket in another account, proxy or original, must also allow the read in its own bucket policy. A policy that already grants the deploy account (`arn:aws:iam::<deploy account>:root`) `s3:GetObject` needs no change. A policy that grants specific roles must add the nine role ARNs, for example:

```json
{
  "Sid": "MimirSagaReadMedia",
  "Effect": "Allow",
  "Principal": { "AWS": [
    "arn:aws:iam::<deploy account>:role/msai-summarizer-handler-infra",
    "arn:aws:iam::<deploy account>:role/msai-chapterize-handler",
    "arn:aws:iam::<deploy account>:role/msai-video-to-s3-handler",
    "arn:aws:iam::<deploy account>:role/msai-transcribe-handler",
    "arn:aws:iam::<deploy account>:role/msai-embedding-trigger-handler",
    "arn:aws:iam::<deploy account>:role/msai-live-flatten-handler",
    "arn:aws:iam::<deploy account>:role/msai-vertical-reframe-handler",
    "arn:aws:iam::<deploy account>:role/msai-reframe-custom-cmaf-handler",
    "arn:aws:iam::<deploy account>:role/msai-media-convert-role"
  ] },
  "Action": "s3:GetObject",
  "Resource": "arn:aws:s3:::<bucket>/*"
}
```

Objects encrypted with SSE-S3 (AES256) need nothing more. Objects encrypted with a customer managed KMS key would also need `kms:Decrypt` for these roles, which this setting does not grant.

**What a run does.** For each item, a step tries, in order:

1. **The proxy in place** (source `proxy-in-place`), when the proxy URL is an S3 URL and the checks below hold for the proxy object.
2. **The original in place** (source `direct-s3`), when there is no usable proxy and the checks hold for the original.
3. **The staged proxy** (source `staged-from-proxy`), as before.

The checks, for the proxy and the original alike:

1. The object's bucket matches an entry of `SourceMediaBucketArns`. A bucket that matches no entry costs no `HeadObject` and no 403.
2. Its extension is a format the reading service takes: Amazon Transcribe AMR, FLAC, M4A, MP3, MP4, Ogg, WebM, WAV; Nova embeddings and the Nova Summarize and Chapterize call MP4, MOV, MKV, WEBM, FLV, MPEG, MPG, WMV, 3GP (checked before the `HeadObject`). For the original, the Summarize and Chapterize Nova call sends any extension and relies on the retry below.
3. `HeadObject` on the object succeeds.
4. The object is within the service's size limit: 1 GB for the Nova Summarize and Chapterize call, 2 GB for Amazon Transcribe and for Nova embeddings (decimal GB). Duration limits (Transcribe 8 hours, Nova embeddings 2 hours) are not checked, because the proxy and the original have the same duration.

In Summarize and Chapterize (the Transcribe fallback) and in the Rough Cut `EnsureEmbeddings` step, the proxy is tried for items that have ingest source fields; an item without them goes straight to the staged copy as before. An original that is readable does not need Mimir's proxy, so these steps do not wait for one: Summarize and Chapterize check in place before the v1.3.3 proxy wait, and in Rough Cut `DownloadVideo` checks in place before it requires the proxy. Embed Video Content still waits for the Mimir item to be `complete` before it starts.

**Fallback.** When the service cannot use a video read in place, proxy or original (Nova rejects it, the embedding job fails, Amazon Transcribe refuses or fails the job), the step retries once with the staged copy of the proxy. After a failed proxy read it does not try the original. Throttling and quota errors (`ThrottlingException`, `ServiceQuotaExceededException`, Transcribe `LimitExceededException`) are not retried with the proxy. The retry stages the proxy whatever the bucket, so it runs at most once. A step that could not stage a proxy either fails with the original error, as before.

**Which video a run used.** The Lambda logs say so on every path, for example `Using the proxy in place for nova-embeddings: s3://… (source: proxy-in-place)`, `Not reading in place for transcribe: proxy: HeadObject failed (AccessDenied); original: format 'mov' is not one transcribe reads; staging the Mimir proxy`, `Video staged to s3://… (source: staged-from-proxy)`, and for Summarize and Chapterize `Using video at: s3://… (source: proxy-in-place | direct-s3 | staged-from-proxy)`. Logs name a proxy as `s3://bucket/key` and never print a pre-signed URL's query string (its signature); event and Mimir-response dumps show URLs with `?<query omitted>`. In the executions: Summarize and Chapterize record `transcribeVideo.source` and `videoSource`; Embed records `stageResult.Payload.source`; Rough Cut records `videoSource` in each `TranscribeAssets` and `EnsureEmbeddings` result (`proxy-in-place`, `direct-s3`, `staged-cache` for a copy already in the staging bucket, or `staged-from-proxy`).

**Nothing is written next to the proxy or the original.** Staged proxies go to `videos/<itemId>/` in the staging bucket, transcripts to `transcripts/<itemId>/` and embeddings to `embeddings/<itemId>/` there. The staged-copy checks (`CheckExistingVideo`, `CheckStagedVideo`, `CheckVideoFor*`) list only that staging prefix, so a video in a customer bucket is never taken for a staged copy, and only the staging bucket's lifecycle rules remove staged videos.

#### Reframe: reading the original in place

Reframe (Vertical Reframe), Reframe + Graphics and Reframe Custom render the rendition Mimir gives them: the high-res original, or the proxy when there is no high-res yet. With `SourceMediaBucketArns` set, they hand that object to MediaConvert as `s3://bucket/key` instead of downloading it through the Lambda first:

- **Which object.** The rendition's pre-signed URL is parsed like the proxy URL above. The proxy is used only when there is no high-res; an existing high-res is never swapped for the proxy.
- **Checks.** The bucket matches an entry, the extension is one MediaConvert reads (MP4, M4V, MOV, MXF, MKV, WebM, AVI, FLV, F4V, 3GP, 3G2, MPG, MPEG, TS, M2TS, MTS, WMV, ASF), and `HeadObject` succeeds. There is no size limit. Otherwise the rendition is downloaded and staged as before (`staged-from-highres`, or `staged-from-proxy`).
- **Reframe and Reframe + Graphics.** The smart-crop job reads the original in place (`videoSource: direct-s3`). The graphics overlay render and the composite pass read only the pipeline's own buckets, as before.
- **Reframe Custom.** Rekognition shot detection, the CMAF conversion for Elemental Inference, the scene analysis and the TILE scenes keep the staged copy: Rekognition's documentation does not say whether it reads an object in another account's bucket, and Elemental Inference takes the CMAF segments the pipeline uploads to it (`PutMedia`), not an S3 or HTTPS location. Each MediaConvert scene encode reads the original in place; the staged copy is the same file, so the crop geometry probed from it applies.
- **Fallback.** A MediaConvert job that read the original in place and ended `ERROR` is retried once with the downloaded copy (`RetryReframeStaged`, `RetrySmartCropStaged`, `RCRetrySceneEncodeStaged`). The retry's source is a staged copy, so a second `ERROR` fails the item, aspect ratio or scene as before. `CANCELED` is not retried.
- **Logs.** `Reading the highRes in place at s3://… (source: direct-s3)`, `Not reading the highRes in place: …`, `Video staged to s3://… (source: staged-from-highres)`; Reframe Custom logs `encode-source` with `direct-s3` or `staged`, and each scene encode logs `source` and `fileInput`. No pre-signed query string is logged.
- **Blank `SourceMediaBucketArns`.** Nothing changes: no `HeadObject`, the rendition is downloaded and staged as before.
- **Live recordings** that have neither a high-res nor a proxy URL fail with `Mimir item … has no video file to reframe (no highRes or proxy URL, …)` (Reframe, Reframe + Graphics) or `Mimir item … has no highRes or proxy URL yet` (Reframe Custom).

#### Where reframed outputs go

Reframe outputs are rendered into the pipeline's reframed-videos bucket and uploaded to Mimir as a new item, related to the original, which Mimir stores in one of its upload locations. The pipeline never writes to a customer bucket. The new item is created in the original's folders (`folderParents`). Its upload lock request (`PUT /api/v1/items/<id>/upload`) carries `fileName`, `fileSize`, `contentType` (`video/mp4`, or the `video/*` type of the S3 object) and an `uploadLocationId` for the original's station. Mimir items have no `uploadLocationId` of their own, and an item's `ingestSourceStorageId` can name an upload location or another ingest configuration, so the handler checks it before using it.

The handler reads the original's bucket (`ingestSourceS3Bucket`, with the object key from the original's highRes URL, else `ingestSourceFullPath`, else `ingestSourceKey`, which Mimir can store as `<bucket>_<key>_<tenant>` and which is unwrapped to the key; the log line `Original object key for the upload location rules: … (from …)` says which; for a live recording, the bucket of `generatedContentLocation.generatedMediaLocationId`) and Mimir's upload location list (`GET /config/api/v1/config/uploadLocations`). It then picks the first rule that applies and logs `Upload location rule: <rule> …`:

| Rule | Upload location | When nothing fits |
|---|---|---|
| `ingest-source-storage` | the location whose `id` is the original's `ingestSourceStorageId`, if it is enabled, its `sourceBucket` is the original's bucket (or has the same station key), and its non-empty `sourceKeyPrefix` starts the original's object key | next rule |
| `station-bucket` | the enabled location whose `sourceBucket` is the original's bucket | next rule if none; **fail** if several remain |
| `station-key` | the enabled location whose `sourceBucket` has the original's station key (below) | **fail** (none or several) |
| `default` (warning) | none: Mimir's default upload location, as before | used when the original or its bucket is unknown, the list cannot be read (the HTTP status is logged; the Mimir key may not be allowed to read tenant config), or the bucket has no exact match and no station key |

- **Tie-break.** When several locations match in `station-bucket` or `station-key`, the one whose `sourceKeyPrefix` starts the original's object key wins (the longest such prefix).
- **Station key.** It is inferred from `SourceMediaBucketArns`. For an entry `arn:aws:s3:::<prefix>*` (one trailing `*`, no other wildcard), a bucket that matches it has the station key `<bucket name minus prefix>`; the longest matching prefix wins. For example, with `arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*`, the live bucket `example-proxy-stna-1234-us-east-1` and the upload location bucket `example-upload-stna-1234-us-east-1` both have the key `stna-1234-us-east-1`, so they belong to one station. Mimir doesn't choose these bucket names; your own infrastructure does. The rule only works if your naming gives each station's buckets the same name after the family prefix. If it doesn't, give each bucket that originals come from its own enabled upload location in Mimir, so the exact-bucket rule matches; otherwise the station-key rule finds no match and the upload fails. An entry with a wildcard elsewhere, or a blank `SourceMediaBucketArns`, gives no key; the first two rules still apply.
- **Fail.** When a station was identified (an exact bucket match, or a station key) but zero or several enabled locations fit, the upload step fails with `No unambiguous Mimir upload location for <bucket or station> (matches: N); configure one enabled upload location for <bucket> …`. It fails before it creates the Mimir item, and the staged output stays in the reframed-videos bucket for `StagedMediaRetentionDays`, so after the Mimir configuration is fixed, a retry of the upload step (the handler's `upload` action with the same `outputUri`) can reuse it.
- **Logs.** The list response carries storage access keys, so it is never logged; the handler keeps only `id`, `sourceBucket`, `sourceKeyPrefix` and `isDisabled`. The signed upload URL is never logged.

**Retention.** Mimir keeps the uploaded copy, so the reframed-videos bucket expires every object after `StagedMediaRetentionDays` (default 3), current and noncurrent versions (the bucket is versioned). In the staging bucket the staged video copies (`videos/`, `summarizer/`, `chapterize/`, `vertical-reframe/`, `reframe-custom/`, `live-flat/`) expire after the same number of days; transcripts, embeddings and everything else there keep the 7-day rule, because Rough Cut reuses them. A run after expiry downloads the video again (Rough Cut re-stages a clip whose `videos/` copy expired), and a reframe output can no longer be fetched from S3 after expiry, only from Mimir.

### Mimir metadata field IDs (Optional)

These four settings are optional. They matter only if your Mimir item metadata form has a content type field, a clip type field, or both. If it has neither, leave them blank: nothing else in the pipeline depends on them.

| Setting | Default | What the pipeline does with it |
|---|---|---|
| `MimirContentTypeFieldId` | blank | ID of a dropdown field that says what kind of asset an item is (for example raw footage, package, SOT, social post). Used twice: (1) the Rough Cut actions' ClassifyAssets step (`state-machines/rough-cut-timeline.asl.json`, which calls `lambda/classify-clip-handler`) labels only clips whose value equals `MimirRawContentTypeValue`; (2) Reframe, Reframe + Graphics and Reframe Custom set it to `MimirSocialPostContentTypeValue` on each new reframed item, so producers can find the social versions in Mimir. |
| `MimirClipTypeFieldId` | blank | ID of a multi-value field that classify-clip-handler adds `interview`, `b_roll` or `camera` to. It appends the label and never removes values already there. |
| `MimirRawContentTypeValue` | `raw` | The content type value of the clips to label, compared case-insensitively. |
| `MimirSocialPostContentTypeValue` | `02_social_post` | The content type value Reframe writes on its outputs. |

**How a clip is labelled.** classify-clip-handler reads the clip's generated transcript from the staging bucket. Fewer than 50 words (or no transcript), or under 0.5 words per second on a clip over 5 seconds, is `b_roll`. More than 200 words with two or more questions or signs of several speakers (three or more pauses over 2 seconds between sentences), or over 1.5 words per second with more than 50 words, is `interview`. Anything else is `camera`.

**Who reads the label.** It is written to Mimir for people browsing and searching there. No part of this sample reads it back: no later step of the state machine reads the ClassifyAssets output, and the Rough Cut agent picks B-roll cover from transcript word counts itself (`_broll_eligible_item_ids` in `agents/rough-cut-agent/rough_cut_agent.py`).

**Values must be dropdown options.** The two value settings must match an option of your content type dropdown exactly, as stored (the option's value, not its display label). Mimir accepts any string, but its UI shows the field blank when the value is not an option. A tenant's options may be capitalized (for example `Raw`); the raw value is compared case-insensitively, so `raw` matches `Raw`, but the social-post value is written exactly as given.

**When they are blank.** No errors. The Rough Cut actions still run the ClassifyAssets step, but each clip is skipped with a log line (`Skipping clip classification for <item>: MimirContentTypeFieldId not set ...`) and the cut is unaffected. With only `MimirClipTypeFieldId` blank, clips are skipped the same way, because the label would have nowhere to go. Reframe outputs get no content type value from the pipeline (they keep any value copied from the original item) and the Reframe log says `Skipping the social-post content type tag`.

**If you want the labels but have no such fields**, a Mimir administrator can add them to the item metadata form first (a dropdown for the content type, a multi-value field for the clip type), then put their IDs here.

**Finding a field ID.** Field IDs are unique per Mimir tenant, so copy yours from your own tenant. `node scripts/get-mimir-metadata-fields.js` (reads `MimirApiKey` and `MimirInstance` from `parameters.json`) prints every field of the default metadata form with its label and, for choice fields, its `Field UUID`: that UUID is the ID to use. It reads `GET https://<MimirInstance>.mjoll.no/api/v1/mdfs/default`; in that response the ID is the field's `id`, not its `fieldId` name, and the field's allowed values are listed with it. Your Mimir administrator can also tell you the IDs. An ID looks like `11111111-aaaa-4bbb-8ccc-000000000001`.

On a new pipeline stack, set them as stack parameters. On a deployment that already saved its config, start a build with an override file (the value holds a comma, so it cannot go in the `name=...,value=...` form; see [Pipeline stack parameters](#pipeline-stack-parameters)):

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
aws codebuild start-build --project-name <name> \
  --environment-variables-override file://overrides.json
```

Terraform: `mimir_content_type_field_id`, `mimir_clip_type_field_id`, `mimir_raw_content_type_value`, `mimir_social_post_content_type_value`. CDK context: `mimirContentTypeFieldId` and so on, or the same keys in `parameters.json`.

### Embeddings Filter (Optional)

By default every new video item in Mimir is embedded. Set `EnableEmbeddingsWebhook` to `false` to turn automatic embedding off entirely (the deploy then removes the webhook from Mimir). To embed only items whose metadata matches a value (for example, one station), set both parameters:

| Parameter | Value | Notes |
|---|---|---|
| `EmbeddingsFilterField` | Mimir metadata **field id**, e.g. `Station` | The field id from the metadata form definition, not the label shown in the UI. `node scripts/get-mimir-metadata-fields.js` lists the default form's field ids with their UUIDs. The Mimir webhook condition uses this id. |
| `EmbeddingsFilterValues` | One value or a comma-separated list, e.g. `STATION1` or `STATION1,STATION2` | Exact, case-sensitive match on the **stored** value (for choice fields, the option value, not its label). |

Leave `EmbeddingsFilterFieldKey` blank. The pipeline finds the field in the item's `metadata.formData` itself: it tries `formData[<field>]`, then `formData['default_<field>']`, then the field's UUID from the Mimir metadata forms. Set it (to the formData key, e.g. the field UUID) only when the pipeline log says `filter field unresolved ... Set EmbeddingsFilterFieldKey`, or the field is on a metadata form Mimir does not return inline. It is a CDK and Terraform setting only (`parameters.json` / `embeddings_filter_field_key`), not a parameter of the one-click pipeline stack; there, add it to the SSM config or pass it once with `MSAI_PARAM_OVERRIDES`.

Example: embed only items whose `Station` field is `STATION1`. Here `Station` is a dropdown field on the default metadata form whose stored value equals its label:

```json
{ "ParameterKey": "EmbeddingsFilterField",  "ParameterValue": "Station" },
{ "ParameterKey": "EmbeddingsFilterValues", "ParameterValue": "STATION1" }
```

With the CodeBuild deployment, pass them once with `MSAI_PARAM_OVERRIDES='{"EmbeddingsFilterField":"Station","EmbeddingsFilterValues":"STATION1"}'`; they are then kept in the SSM config.

How it works:

- **In Mimir (the primary gate).** Instead of the single `Embed Video Content` webhook, the deploy registers one webhook per value, labelled `Embed Video Content [<field>=<value>]`, with the condition *item type equals video AND metadata field `<field>` equals `<value>`*. Mimir webhook conditions match one value per condition and combine conditions with AND only, hence one webhook per value. The previous unfiltered webhook is removed on the same deploy; clearing both parameters restores it.
- **In the pipeline (defensive second check).** The EmbedVideoContent state machine re-checks the item's current metadata before staging the video (`CheckEmbeddingsFilter`). Items that do not match end as `Succeeded` at `EmbeddingSkippedFilterMismatch`. Mimir does not key `metadata.formData` by fieldId: default-form text and date fields use `default_<fieldId>`, choice fields use the field's UUID (for `Station`, `formData['<uuid>'] = 'STATION1'`). The check therefore tries `formData[<fieldId>]`, then `formData['default_<fieldId>']`, then `formData[<field UUID>]`, looking the UUID up once per Lambda container in the default metadata form, then in the form list (`GET /api/v1/mdfs/default`, `GET /api/v1/mdfs`). `EmbeddingsFilterFieldKey`, when set, skips the lookup (see above). Values can be plain, arrays (multiple choice, tree choice: any element matches) or `{value,label}` objects (the value is compared).
- **Fail open.** If the pipeline cannot resolve the field (unknown fieldId or the lookup fails), it logs one line `filter field unresolved, letting item through: field=<field> …` and embeds the item, so a configuration mistake never silently stops all embeddings. The Mimir webhook remains the gate.
- Setting only one of `EmbeddingsFilterField` / `EmbeddingsFilterValues` fails `cdk synth` with an error.
- **Embed on upload or on demand.** With the webhook on, every matching video is embedded when it is uploaded: you pay the Nova embedding cost for each of those videos, used in a rough cut or not, and a story's first rough cut finds them ready. Items the webhook skips (webhook off, or filtered out) are embedded by Rough Cut when a story first needs them, so only used clips are embedded, but that first cut waits for them: four cold first cuts took 223-362 s (about 4-6 minutes) in our tests at the default `RoughCutEmbedConcurrency` of 10. Bedrock allows 30 concurrent Nova 2 Multimodal Embeddings async jobs per account and Region (not adjustable), shared by both paths, so keep `RoughCutEmbedConcurrency` well under 30.
- The webhook fires on item creation, so the filter field must already be set when Mimir creates the item (for example by the upload form or the ingest that creates it). Items whose field is filled in later raise an item-change event instead and are not embedded. Items embedded on demand by the Rough Cut pipeline are not filtered.

### Webhook Authentication

The Mimir Webhooks API (`/webhook/item-embed`, `/webhook/item-change`, `/webhook/item-create`) only accepts requests that carry the `x-mimir-webhook-token` header. A Lambda authorizer compares it, in constant time, with the `MimirWebhookToken` secret that CDK generates in Secrets Manager (ARN in SSM `/infrastructure/webhook-token-secret-arn`). A request with no header gets `401`, a wrong value gets `403`, and in both cases no Lambda or Step Functions execution starts. The stage is also throttled (50 requests/second, burst 100).

You do not need to configure anything in Mimir: on every deploy, the registration custom resource adds the header to each Mimir webhook whose URL points at this API, including webhooks you created yourself with `scripts/create-mimir-webhook.sh` or in the Mimir UI. CloudFormation runs that step before it deploys the API stage that enforces the header, so existing webhooks keep working through the upgrade. If you create a webhook by hand between deploys, add the header with the secret value in Mimir's **Custom headers** (header field `x-mimir-webhook-token`), or redeploy.

To rotate the token, put a new value in the `MimirWebhookToken` secret and redeploy. Until the redeploy updates Mimir, webhooks are rejected (the authorizer re-reads the secret within 5 minutes).

### Saga Custom Actions (Manual One-Time Setup)

The Saga custom actions must be configured manually via the Saga web UI. The InfrastructureStack (deployed as `<prefix>-CoreStack`) outputs one endpoint per action, each a `POST` route on the `Mimir Custom Actions API` (stage `prod`) handled by `saga-action-handler`:

| Stack output | Path | Action |
|---|---|---|
| `GenerateVoEndpoint` | `/actions/generate-vo` | Generate VO: script + B-roll for linear TV, read live by the anchor. No AI voice. |
| `GenerateVosotEndpoint` | `/actions/generate-vosot` | Generate VOSOT: VO plus sound-on-tape interview clips and natural sound. No AI voice. |
| `GenerateAiVoEndpoint` | `/actions/generate-ai-vo` | Generate AI VO: script + B-roll with narration synthesized by Amazon Polly, for digital and social. |
| `GeneratePackageEndpoint` | `/actions/generate-package` | Generate Package: the full rough cut (script, B-roll, SOT and AI voice). |
| `StoryResearchEndpoint` | `/actions/story-research` | Research Story: AI research notes for the story (StoryResearch state machine). |

The four `generate-*` actions all start the RoughCutTimeline state machine; the action only selects the rough-cut type (`vo`, `vosot`, `ai-vo`, `package`) the agent works to. Configure only the ones you need.

1. Go to **Settings → Integrations → Custom actions** in Saga
2. Create a Custom Action per endpoint, with Types = `Story`
3. Set the endpoint URL from the stack output, appending the shared API key as a query parameter, for example:
   `https://<api-id>.execute-api.<region>.amazonaws.com/prod/actions/generate-package?apiKey=<key>`
4. The key value is generated at deploy time — read it from the `SagaActionsApiKey` secret in AWS Secrets Manager (ARN in the `SagaActionsApiKeyArn` output)

This is required because Saga's integration config is only available via its GraphQL API (AppSync), which requires user-level Cognito authentication not available to the CDK deploy process.

### Failure Alarms

Each state machine has a CloudWatch alarm, `<prefix>-<workflow>-executions-failed` (for example `msai-reframe-custom-executions-failed`). It goes to ALARM when a run of that workflow fails or times out within a 5-minute period, and back to OK after a period with none. Both changes notify an SNS topic: `AlarmTopicArn` when it is set, otherwise a topic the deploy creates, `<prefix>-state-machine-alarms` (stack output `StateMachineAlarmTopicArn`), with no subscriptions. Subscribe to it to be told about failed runs. Terraform creates the same alarms and topic (`alarm_sns_topic_arn`).

A failed run is also visible to the producer where the workflow writes back: a rough cut leaves a Saga note when it fails, and when it succeeds but misses the spec (`ROUGH_CUT_FAILURE_NOTE` on the story-context handler turns both off).

### Account-wide settings

Some settings exist once per account and Region, and a deploy with `ManageAccountSettings=true` (the default) sets them up:

- Bedrock model invocation logging, with its log bucket (`<prefix>-bedrock-logs-<account>-<region>`), the `/aws/bedrock/modelinvocations` log group and a role
- X-Ray Transaction Search (trace segment destination CloudWatch Logs, 10% indexing), with the `/aws/spans/default` log group and the `TransactionSearchAccess` log resource policy
- The API Gateway account CloudWatch Logs role
- `MaximumConcurrentFeeds` on the MediaConvert `Default` queue in us-west-2 (`deploy.sh`, for Vertical Reframe Smart Cropping)

Set `ManageAccountSettings` to `false` (pipeline stack parameter, `parameters.json`, or CDK context `manageAccountSettings`) when the account already has Bedrock invocation logging or X-Ray Transaction Search, for example from your own base infrastructure. A fresh deploy with `true` into such an account fails early: `MSAI-ObservabilityStack` reports that `/aws/bedrock/modelinvocations`, `/aws/spans/default` or `TransactionSearchAccess` already exist. With `false` the deploy creates none of the above and leaves the account's settings alone, also when the stack is deleted. It still creates the AgentCore runtime log group and its delivery policy. The REST API stages log to CloudWatch, so the account must already have an API Gateway CloudWatch Logs role, and Vertical Reframe needs the MediaConvert queue setting above. It matches Terraform's `manage_account_settings` ([terraform/README.md](terraform/README.md#account-wide-settings)).

Set it for a new deployment. Switching an existing deployment from `true` to `false` deletes the bucket, log groups, role and resource policy listed above but leaves the account's Bedrock logging and X-Ray settings pointing at them; point those settings at their new owner's resources yourself.

### MCP Gateway

The McpGatewayStack creates:
- Cognito User Pool with client credentials OAuth flow
- AgentCore Gateway with JWT auth
- Gateway Target pointing to the MCP server on AgentCore Runtime

Run `scripts/get-mcp-config.sh` to retrieve all connection details.

## Graphics Templates (Bodymovin Export)

The Reframe + Graphics pipeline renders [Lottie](https://airbnb.io/lottie/) motion-graphics overlays exported from Adobe After Effects. Templates live in `graphics/templates/` and are uploaded to S3 on deploy — see [graphics/README.md](graphics/README.md) for layer-naming conventions and template requirements.

### Installing the Bodymovin plugin

Bodymovin is the free After Effects extension that exports compositions as Lottie JSON.

**Option A — Adobe Exchange (recommended):**
1. Install from the [Bodymovin page on Adobe Exchange](https://exchange.adobe.com/apps/cc/12557) (Creative Cloud handles the install)
2. Restart After Effects

**Option B — Manual ZXP install:**
1. Download the `.zxp` from [aescripts.com/bodymovin](https://aescripts.com/bodymovin/) (free, "name your own price" at $0) or from the [lottie-web GitHub repo](https://github.com/airbnb/lottie-web) (`build/extension/bodymovin.zip`)
2. Install it with [ZXP Installer](https://aescripts.com/learn/zxp-installer/)
3. Restart After Effects

**Then, in After Effects:**
1. Enable **Preferences → Scripting & Expressions → "Allow Scripts to Write Files and Access Network"** (required — the export silently fails without it)
2. Open the plugin via **Window → Extensions → Bodymovin**

### Export settings

Several Bodymovin settings are not optional for this pipeline — the wrong value
produces a JSON that exports without error and then renders incorrectly. Glyphs
must be on (the server-side text fitting measures glyph widths), asset
compression must be off (it can drop the logo's alpha channel), and expressions
must not be converted to keyframes (it freezes the headline line-count control).

The full table, with the reason behind each, is in
**[graphics/README.md → Bodymovin export settings that matter](graphics/README.md#bodymovin-export-settings-that-matter)**.

After exporting, name the files per the convention in
[graphics/README.md](graphics/README.md), drop them in `graphics/templates/`,
and deploy.

### Choosing the template

The pipeline reads `templates/<GraphicsTemplatePrefix>-1080x1920-9x16.json`,
`-1080x1080-1x1.json` and `-1080x1350-4x5.json` from the templates bucket.
The default prefix, `graphics-overlay`, is the committed reference template,
and every deploy that changes `graphics/templates/` re-uploads it. For a
customer template, export it under its own name (for example
`my-station-1080x1920-9x16.json`) and set `GraphicsTemplatePrefix` to that
name (`my-station`). With the CodeBuild deployment, pass
`MSAI_PARAM_OVERRIDES='{"GraphicsTemplatePrefix":"my-station"}'` once; it
is then kept in the SSM config. The value must be 1-100 letters, digits, `.`,
`_` or `-` with no `/` or `..`, or `cdk synth` fails.

### Authoring guidelines

Start from `graphics/reframe-graphics-overlay-template.aep` rather than a blank
project — it already meets the renderer's layer-name contract and the export
constraints. See
[graphics/README.md → Template anatomy](graphics/README.md#template-anatomy) for
which layers are structural, which are placeholders, and what a customer is
expected to rebrand.

Two constraints worth knowing before you design anything:

- **Text is replaced at render time, geometry is not.** Auto-sizing rigs that
  measure text bounds with `sourceRectAtTime()` cannot run in lottie-web. Bake
  such expressions before export and let the handler resize label backgrounds
  instead — see
  [Text background fitting](graphics/README.md#text-background-fitting).
- **Only the first ~15s renders.** The pipeline caps the overlay at `maxFrames`
  and loops it, so put the entrance animation at the start and hold. See
  [Render duration and looping](graphics/README.md#render-duration-and-looping).

## Scripts

| Script | Purpose |
|---|---|
| `ae-audit-project.jsx` | After Effects: read-only audit of a graphics template project — font inventory, brand-string leak scan, Lottie compatibility warnings, renderer layer-name contract check. Run via File > Scripts > Run Script File... |
| `ae-sanitize-template.jsx` | After Effects: automates the mechanical sanitization of a template — reduce to delivery comps, delete guide layers, remap fonts, swap logos for a placeholder, trim durations, rename comps. Defaults to a dry run |
| `get-mcp-config.sh` | Get MCP Gateway connection details for Quick Suite / Kiro |
| `retrigger-embeddings.sh` | Re-trigger failed embedding jobs by story ID or all timed-out |
| `backfill-stability.sh` | Run camera-stability analysis for clips ingested before the feature existed |
| `upload-video-to-mimir.py` | Upload a video from S3 into an existing Mimir item |
| `create-mimir-webhook.sh` | Interactive webhook creation |
| `derive-mimir-auth.js` | Called by `deploy.sh`: reads the Mimir token issuer and audience from `https://<MimirInstance>.mjoll.no/api/v1` when `parameters.json` leaves them blank |
| `saga-smoke-test.sh` | Called by the one-click pipeline after `deploy.sh` and the config save: `GET <SagaApiUrl>/stories/msai-smoke-check` with the key must answer 2xx or a JSON "not found" (404, or Saga's 400 "Entity ... not found") |
| `mimir-smoke-test.sh` | Called by the one-click pipeline after the Saga smoke test: `GET <Mimir base URL>/api/v1/mdfs/default` with the Mimir key must answer 2xx or a JSON "not found", and the Mimir token issuer must be set or derivable (`derive-mimir-auth.js`) |
| `clear-timed-metadata.js` | Clear chapter/marker data from a Mimir item (for testing) |
| `test-vector-search.js` | Test embedding search queries |
| `get-mimir-item-details.js` | Fetch item details from Mimir API |
| `get-mimir-metadata-fields.js` | List metadata field IDs |

## Cost

You are responsible for the cost of the AWS services used while running this sample. Primary cost drivers (all pay-per-use, no idle base cost apart from S3 storage):

| Service | Used for | Driver |
|---|---|---|
| Amazon Bedrock (Nova Pro, Claude Sonnet) | Summaries, chapters, research, rough-cut agents | Tokens / video input per invocation |
| Amazon Bedrock (Nova Multimodal Embeddings) | Video embeddings at ingest | Per 15s video segment, once per clip |
| Amazon Bedrock AgentCore | Agent runtimes + gateway | Per invocation / runtime-seconds |
| Amazon Transcribe | Transcript fallback + rough-cut transcription | Per audio minute (skipped when Mimir already has a transcript) |
| AWS Elemental MediaConvert | Smart-crop reframes + graphics compositing | Per output minute |
| Amazon Polly | Voice-over synthesis | Per character (generative $30, neural $16 per 1M; set with `PollyEngine`) |
| AWS Lambda / Step Functions / S3 / DynamoDB | Orchestration, staging, state | Minor at sample scale |

Costs scale with the number and length of videos processed. Delete the stacks when finished evaluating (see Cleanup).

## Cost allocation

You can see in Cost Explorer what this sample costs you in total and per workflow. The deploy tags its resources two ways:

- **Your tags** (`CostAllocationTags` in parameters.json, CDK context `costAllocationTags`, Terraform `tags`): your own key/value pairs, such as `CostCenter=1234`, on every resource that takes tags and on the MediaConvert and Transcribe jobs the pipeline starts. Empty by default.
- **The workflow tag** (key `MimirSagaWorkflow`, set with `WorkflowTagKey` / `workflow_tag_key`; `none` / `""` turns it off): the workflow that owns the resource, from [cost-allocation/workflows.json](cost-allocation/workflows.json). CDK and Terraform read the same file, and the CDK/Terraform drift check compares the tag per resource.

Bedrock model calls have no resource of their own, so each workflow calls its models through its own tagged [application inference profile](https://docs.aws.amazon.com/bedrock/latest/userguide/cost-mgmt-application-inference-profiles.html) (`<prefix>-<workflow>-<model>`, for example `msai-summarize-nova-pro`). The functions get the profile ARNs in `BEDROCK_INFERENCE_PROFILES` and use them when set; otherwise they call the model id as before. Set `EnableBedrockInferenceProfiles=false` (Terraform `enable_bedrock_inference_profiles = false`) in a Region or account where application inference profiles are not available.

### Set your tags

```json
{ "ParameterKey": "CostAllocationTags", "ParameterValue": "CostCenter=1234,Application=mimir-saga" }
```

With the CodeBuild deployment, pass it once with `MSAI_PARAM_OVERRIDES='{"CostAllocationTags":"CostCenter=1234"}'` on `start-build`; it is then kept in the SSM config. Locally: `npx cdk deploy --all -c costAllocationTags=CostCenter=1234`. In Terraform, set `tags = { CostCenter = "1234" }` in the example (it also applies them as provider `default_tags`). Keys are 1-128 and values up to 256 letters, digits, spaces or `_ . : / = + - @`, keys must not start with `aws:`, and at most 48 tags fit next to the workflow tag under the 50-tag limit per resource. The deploy refuses anything else.

### Activate the tags in Billing

Tags show in Cost Explorer only after you [activate them as cost allocation tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html) in **Billing and Cost Management > Cost allocation tags**, in the management (payer) account of your organization. Activate your own keys and `MimirSagaWorkflow`. A new key can take up to 24 hours to appear there and up to 24 hours more to activate, and cost is tagged from activation on; a [backfill](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/cost-allocation-backfill.html) can apply it to up to 12 earlier months for resources that already carried the tag. Then group by the tag in Cost Explorer.

### Workflow values

| Value | What carries it |
|---|---|
| `rough-cut` | Rough cut state machine, its agent runtime (with its ECR repository and CodeBuild project), the invoke and clip-classification Lambdas, the rough-cut Bedrock profiles, Transcribe jobs it starts |
| `summarize` | Summarize state machine and Lambdas, its Bedrock profile, Transcribe jobs it starts |
| `chapterize` | Chapterize state machine and Lambdas, its Bedrock profile, Transcribe jobs it starts |
| `story-research` | Story research state machine and Lambda, its Bedrock profile |
| `vertical-reframe` | Vertical Reframe state machine, MediaConvert jobs it starts |
| `reframe-graphics` | Reframe + Graphics state machine, category and overlay Lambdas, its Bedrock profile, MediaConvert jobs it starts |
| `reframe-custom` | Reframe Custom state machine and Lambdas, its Bedrock profile, MediaConvert jobs it starts |
| `embeddings` | Embed Video Content state machine, embedding and stability Lambdas, S3 Vectors bucket and index |
| `saga-feeds` | SagaFeedsStack, the feeds webhook workflow, feed-items table, xml-processor agent and its Bedrock profile |
| `mcp` | MCP gateway, its Cognito user pool, the mimir-mcp-server runtime |
| `shared` | Everything several workflows use: buckets for staging and outputs, the Mimir/Saga Lambdas, transcribe and vertical-reframe handlers, secrets, APIs, AgentCore memory and the shared agent role, alarms topic, observability |

A function shared by several workflows (transcribe-handler, vertical-reframe-handler, classify-category-handler) is tagged `shared`, but the jobs and model calls it makes carry the calling workflow: each state machine passes `costWorkflow` to it. Each function's IAM role carries its function's workflow too, so Bedrock's [IAM principal cost attribution](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/iam-principal-cost-allocation.html) splits the same way if you turn that on.

### What is and is not attributed

- **Attributed per workflow**: Lambda, Step Functions, AgentCore runtimes, S3, S3 Vectors, DynamoDB, ECR, CodeBuild, CloudWatch Logs and alarms, Secrets Manager, SNS, Cognito, API Gateway (tagged resources, metered by the resource); Bedrock text and video model calls made through the profiles (Summarize, Chapterize, Story Research, Reframe classification and scene analysis, the rough-cut agent's models, the xml-processor agent); MediaConvert jobs ([job tags](https://docs.aws.amazon.com/mediaconvert/latest/ug/setting-up-resources-for-catt.html), on-demand queue) and Transcribe jobs ([tags](https://docs.aws.amazon.com/transcribe/latest/dg/tagging.html)).
- **Under your tags only, as `shared`**: anything tagged `shared` above, and the AgentCore memory that all agents use.
- **Not attributed by resource tags**: Nova Multimodal Embeddings. Embedding runs use `StartAsyncInvoke` and rough-cut query embeddings use `InvokeModel` on `amazon.nova-2-multimodal-embeddings-v1:0`; neither goes through an application inference profile here (the Bedrock docs do not list `StartAsyncInvoke` among the APIs that take one). Bedrock's IAM principal attribution can still split them by the calling role (embedding Lambdas: `embeddings`; the rough-cut agent role: `shared`). Amazon Polly (voice-over) and Amazon Rekognition calls have no taggable resource. AgentCore runtime compute is tagged by runtime; the gateway's per-call charges follow the gateway's tags. Calls made before the tags were activated stay untagged.


## Cleanup

Remove all deployed resources:

```bash
npx cdk destroy --all
```

S3 buckets created by this sample use `autoDeleteObjects`, so their contents are removed with the stacks. Also remove the custom actions/webhooks registered in Mimir and the custom actions configured in Saga if you no longer need them.

The app stacks' Mimir/Saga API key secrets are retained when the stacks are deleted or stop managing them, so an app stack update never deletes a key. The pipeline stack's seed copies (`MimirApiKeySecret`, `SagaApiKeySecret`) are not: they are deleted when a key is blanked or its `*SecretArn` is set. Delete them yourself when you are done (Secrets Manager console, descriptions "API key for calling Mimir API", "API key for calling Saga API" and "Base URL for Saga API").

## Security

See [CONTRIBUTING](CONTRIBUTING.md#security-issue-notifications) for more information.

This sample is intended for evaluation in non-production environments. Review IAM policies, S3 bucket policies, and API authentication settings before adapting it for production use. API keys for Mimir and Saga are stored in AWS Secrets Manager; the `parameters.json` file containing your keys is gitignored and must never be committed. The keys are not part of any CloudFormation template: the stacks create the secrets empty, and `deploy.sh` writes the values from `parameters.json` with `PutSecretValue` (`scripts/sync-api-key-secrets.js`). To change a key, update `parameters.json` (or the SSM config parameter for the CodeBuild deployment) and redeploy. The deploying identity needs `secretsmanager:GetSecretValue` and `secretsmanager:PutSecretValue` on these secrets.

API authentication in this sample:

- **Mimir Webhooks API**: every route requires the `x-mimir-webhook-token` header, checked by a Lambda authorizer before any integration runs (see [Webhook authentication](#webhook-authentication)).
- **Mimir custom actions** (`/actions/*` handled by `mimir-handler`): each request must carry a valid Mimir-issued Cognito ID token (`includeJWT`), pinned to your Mimir region's issuer and, with `MimirAllowedTenant`, to your tenant. With no issuer configured every action is rejected; without a tenant any Mimir user in your region is accepted (see [Mimir custom action authentication](#mimir-custom-action-authentication)).
- **Saga custom actions** (`/actions/generate-*`, `/actions/story-research`): the shared `SagaActionsApiKey` is checked in `saga-action-handler`.

## License

This library is licensed under the MIT-0 License. See the [LICENSE](LICENSE) file.
