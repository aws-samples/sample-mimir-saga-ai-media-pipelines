# Changelog

All notable changes to Mimir & Saga AI Media Pipelines are listed here. The
format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). See
[Versioning and Releases](docs/RELEASING.md#versioning-and-releases) for what
makes a patch, minor or major release.

Each version lists changes under **Added**, **Changed**, **Fixed** and
**Security**. **Upgrade steps** lists what operators must do when they
upgrade to that version; a version without it needs only a redeploy. The
[upgrade guide](docs/UPGRADING.md) has the general steps.

## [Unreleased]

## [1.5.0] - 2026-12-11

The Reframe + Graphics headline model is now a setting (`HeadlineModelId`:
Nova Pro by default, Nova 2 Lite, GPT-6.2 Sol or Claude Haiku 5.5), the
Rough Cut agent can run on Claude Opus 5.5, and the build log shows a masked
diff of what each build changed in the saved config
([#32](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/32),
[#109](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/109)).
Two pipeline fixes: the `Override` log lines now mask values as the diff
does, and a read error on the saved config (other than "not found") fails
the build instead of re-seeding the config from the stack. One new
parameter, `HeadlineModelId`, whose default keeps Nova Pro; a pipeline stack
on an older template keeps working with that default.

### Upgrade steps

- **Pipeline template changed: yes** (the new `HeadlineModelId` parameter,
  whose default keeps Nova Pro). A pipeline stack left on an older template
  keeps working: its builds have no `HeadlineModelId` value, so the key
  stays out of the saved config and the app uses Nova Pro. To pick another
  headline model, update the pipeline stack (its first build then adds
  `HeadlineModelId` to the saved config from the stack parameter), or set
  it on one build with `MSAI_PARAM_OVERRIDES`, which saves it from then on.
  See [docs/UPGRADING.md](docs/UPGRADING.md#v150).
- A build role that cannot read `parameters` now fails the build with the
  AWS error instead of re-seeding the saved config. Keep `ssm:GetParameter`
  and `ssm:PutParameter` on both `parameters` and `parameters-2`; the
  template's own role already has them.

### Added

- **Claude Opus 5.5 for the Rough Cut agent.** `AgentModelId` (Terraform
  `agent_model_id`, CDK context `agentModelId`) offers a fifth value,
  `us.anthropic.claude-opus-5-5` ($4.40 / $22.00 per 1M input / output
  tokens on the US profile, against $3.30 / $16.50 for the default Sonnet
  4.6, which stays the default). The agent sends it 16,000 max tokens and no
  temperature. Opus 5.5 always uses adaptive thinking, and the thinking
  tokens count against those 16,000. It refuses a forced tool choice; the
  agent never forces one. Update the pipeline stack to see the new value in
  the `AgentModelId` list.
- **The Reframe + Graphics headline model is a setting.** `HeadlineModelId`
  (Terraform `headline_model_id`, CDK context `headlineModelId`) picks the
  model that writes the overlay lines (category, kicker, headline, location)
  for Reframe + Graphics and Reframe Custom: `us.amazon.nova-pro-v1:0`
  (default, as before), `us.amazon.nova-2-lite-v1:0`, `us.openai.gpt-6.2-sol`
  or `us.anthropic.claude-haiku-5-5`. GPT Sol and Claude Haiku 5.5 get no
  temperature (both refuse one) and 2,048 output tokens instead of 256,
  because their reasoning counts against the output tokens; Claude Haiku 5.5
  thinks at the lowest effort. The handler now reads the reply text after a
  reasoning block instead of only the first block. With inference profiles
  on, each workflow gets a profile named after the chosen model, so the
  headline calls stay cost-allocated. The saved pipeline config grows by one
  key; its worst case is 3,747 characters, split across the two parameters.
- **The build log shows what a build changed in the saved config.** After
  the overrides are applied, `scripts/pipeline/config-diff.js` compares the
  final `parameters.json` with the config restored from SSM (both
  parameters) and prints `Config unchanged (<n> keys)`, or one line per key
  added, changed or removed with what changed it (`stack, new key`,
  `override`, `ARN pin`, `cleared next to ARN`). A first build lists every
  key as added. Keys that hold secrets print only `(set)`, `(cleared)` or
  `(empty)`; other values are cut to 60 characters, with URL credentials and
  query strings masked. An error in the diff is logged as a warning and never
  fails the build. The override log line now masks `SagaApiUrl` as it masks
  the API keys. No template change
  ([#32](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/32)).

### Fixed

- **The build log's `Override (JSON)` and `Override (stack)` lines mask
  values.** They printed a non-secret override value in full, so a URL with
  credentials or a signed query string in `MSAI_PARAM_OVERRIDES` reached the
  log. They now show values as the config diff does: URL credentials and
  query strings masked, cut to 60 characters, and `(set)` for keys that hold
  a secret.
- **A read error on the saved config no longer re-seeds it from the stack.**
  The build counted any error reading `parameters` (for example
  `AccessDeniedException` or throttling) as "no config", seeded a new one
  from the stack parameters and saved it over the operator's config. It now
  prints the AWS error and fails before anything is applied or saved, as a
  read error on `parameters-2` already did. "Not found" is still a first
  build. A scoped-down build role without `ssm:GetParameter` on
  `parameters` now fails the build instead of re-seeding.

## [1.4.1] - 2026-12-11

Reframe upload location rules now use the original's real S3 key, so an
original whose Mimir `ingestSourceKey` is a composite id lands in its own
upload location, and the pipeline saves its config across two SSM
parameters so the next new parameters fit
([#107](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/107)).
No new parameters.

### Upgrade steps

- **Pipeline template changed: yes** (build steps only; no new parameters).
  Update the pipeline stack before the release that adds the next
  parameter: the v1.4.0 template reads and writes only the first saved-config
  parameter, and a config past 4,096 characters then fails to save. Nothing
  to do in SSM: the first build restores the saved config as before, saves it
  unchanged and creates `/MimirSagaAI/DeploymentConfig/parameters-2` (the
  root follows `ProductName`) holding `[]`.
- **A scoped-down build role** needs `ssm:GetParameter` and
  `ssm:PutParameter` on `/MimirSagaAI/DeploymentConfig/parameters-2` as well. The
  template's role (`AdministratorAccess`) needs no change.
- **Rolling back to the v1.4.0 template:** check that `parameters-2` still
  holds `[]`; move any key it holds into `parameters` first, or the next
  build re-adds that key from the stack parameter. See
  [docs/UPGRADING.md](docs/UPGRADING.md#v141).

### Changed

- **The pipeline saves its config in two SSM parameters**, so new
  parameters fit. The config was one Standard SecureString parameter
  (`/MimirSagaAI/DeploymentConfig/parameters`, 4,096 characters), and its worst
  case was 3,663 characters, 23 under the 10% margin. Now
  `scripts/pipeline/ssm-config.js` keeps the entries that fit in 3,686
  characters in `parameters`, in file order, and the rest in `parameters-2`;
  the restore adds the keys of `parameters-2` that `parameters` lacks. A
  config that fits is saved exactly as before. Both stay Standard tier (no
  charge). A read error on `parameters-2` other than "not found" fails the
  build before anything is saved.

### Fixed

- **Reframe upload location rules use the original's real S3 key.** Mimir
  can store an original's `ingestSourceKey` as a composite id
  (`<bucket>_<key>_<tenant>`), which the rules compared with each upload
  location's `sourceKeyPrefix` as if it were the key. A valid
  `ingestSourceStorageId` with a prefix was then rejected, and a bucket with
  several enabled upload locations told apart by prefix failed the upload
  with `No unambiguous Mimir upload location`. The key now comes from the
  original's highRes URL, else `ingestSourceFullPath`, else
  `ingestSourceKey` with the composite parts removed, and the upload step
  logs which one it used.

## [1.4.0] - 2026-12-11

Reframe, Reframe + Graphics and Reframe Custom read the Mimir original in
place from the customer's media buckets and put the reframed item in the
original's folders and station upload location; Summarize and Chapterize
handle segmented live recordings (MP4 windows cut with FFmpeg) and items
with no readable video (transcript only)
([#105](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/105)).
New settings pick the Rough Cut agent's model (`AgentModelId`), how long
staged media is kept (`StagedMediaRetentionDays`, default 3 days) and the
Mimir metadata field IDs used for clip labelling and the Reframe
social-post tag, which were built into the code before. Examples, fixtures
and docs no longer use one customer's bucket, station or tenant names.

### Upgrade steps

- **Pipeline template changed: yes** (new `AgentModelId`,
  `StagedMediaRetentionDays`, `MimirContentTypeFieldId`,
  `MimirClipTypeFieldId`, `MimirRawContentTypeValue` and
  `MimirSocialPostContentTypeValue` parameters; the template needs a
  `GitBranch` at v1.4.0 or later). Update the pipeline stack to set them from
  the console, or leave the stack as it is: with none set, a build deploys
  with `AgentModelId` at Claude Sonnet 4.6 (unchanged),
  `StagedMediaRetentionDays` at 3 and the field IDs blank. To set them on a
  deployment whose pipeline stack still runs the v1.3.4 template, start a
  build with `GIT_BRANCH` and `MSAI_PARAM_OVERRIDES` from a file
  ([Set new parameters](docs/UPGRADING.md#set-new-parameters)), for example
  `[{"name":"MSAI_PARAM_OVERRIDES","type":"PLAINTEXT","value":"{\"AgentModelId\":\"us.anthropic.claude-sonnet-4-6\",\"StagedMediaRetentionDays\":\"7\"}"}]`.
- **Set the Mimir field IDs if you use those fields.** Clip labelling and
  the Reframe social-post tag are off until `MimirContentTypeFieldId` and
  `MimirClipTypeFieldId` are set to your tenant's field IDs; blank IDs on
  the stack are not added to the saved config, so set them on the stack
  update or with an override file. Leave them blank if your metadata form
  has no such fields. See
  [Mimir metadata field IDs](README.md#mimir-metadata-field-ids-optional)
  and [docs/UPGRADING.md](docs/UPGRADING.md#v140).
- **The first CoreStack update replaces three roles** that now have fixed
  names (`<prefix>-vertical-reframe-handler`,
  `<prefix>-reframe-custom-cmaf-handler`, `<prefix>-media-convert-role`); a
  reframe running at that moment can fail once; rerun it. It also creates
  the new `<prefix>-live-flatten-handler` role and Lambda. The stack update
  needs IAM permissions (`PowerUserAccess` is not enough). A bucket policy
  that names roles must add these four role ARNs (outputs
  `LiveFlattenHandlerRoleArn`, `VerticalReframeHandlerRoleArn`,
  `ReframeCustomCmafHandlerRoleArn`, `MediaConvertRoleArn`) for live
  recordings and Reframe to read in place. Terraform roles keep their
  names.
- **List the live segment buckets.** To summarize or chapterize live
  recordings from their video, `SourceMediaBucketArns` must include the
  bucket that holds the segments (for example `arn:aws:s3:::example-proxy-*`);
  without it those items use the transcript alone (`LiveBucketNotListed`).
- **Retention deletes older copies.** Reframe outputs older than
  `StagedMediaRetentionDays` (default 3) are deleted from the
  reframed-videos bucket after the update, and staged video copies and live
  windows from the staging bucket. Mimir keeps the uploaded copies. Set a
  larger value first if you rely on the S3 copies.
- **Check the Mimir upload locations.** A Reframe upload now fails when the
  original's bucket or station has no enabled Mimir upload location, or
  several that `sourceKeyPrefix` cannot tell apart. Before the update, make
  sure each station has exactly one enabled upload location for its upload
  bucket, and that the Mimir API key can read
  `/config/api/v1/config/uploadLocations` (otherwise the default upload
  location is used, with a warning). See
  [docs/UPGRADING.md](docs/UPGRADING.md#v140).

### Known issues

- In-place reads from a customer bucket (Reframe's MediaConvert input,
  Summarize, Chapterize, Embed and Rough Cut) and the live recording windows
  were tested with unit tests and a deploy with `SourceMediaBucketArns`
  blank only. A cross-account read of a real Mimir original or live
  recording (bucket policy, SSE, Region) has not been run on the test
  stack.
- The station key behind the upload-location rule assumes a station's
  bucket families differ only by their prefix.
- The MCP gateway name (`MimirSagaMcpGateway`) and its Cognito domain are
  still fixed, so two deployments with the MCP gateway cannot share an
  account (unchanged from v1.3.2).
- An AI voice-over rough cut fails with `States.DataLimitExceeded` when the
  story's context is larger than 256 KiB, and Saga custom actions still
  answer `200` when a run could not be started (unchanged from v1.3.0).

### Added

- Reframe, Reframe + Graphics and Reframe Custom read the Mimir high-res
  original (or the proxy, when there is no high-res yet) in place from a
  customer bucket listed in `SourceMediaBucketArns`: MediaConvert gets
  `s3://bucket/key` instead of a copy the Lambda downloaded and staged.
  The bucket must match an entry, the extension must be a MediaConvert input
  format, and `HeadObject` must succeed; otherwise the rendition is staged as
  before. A MediaConvert job on the original that ends `ERROR` is retried
  once with the staged copy. Reframe Custom keeps the staged copy for
  Rekognition, the CMAF conversion for Elemental Inference, the scene
  analysis and TILE scenes; only its scene encodes read in place. With
  `SourceMediaBucketArns` blank nothing changes. See the README,
  [Reframe: reading the original in place](README.md#reframe-reading-the-original-in-place).
- The reframed Mimir item is created in the original's folders, and its
  upload lock (`PUT /api/v1/items/<id>/upload`) sends `contentType`
  (`video/mp4`) and the `uploadLocationId` of the original's station, so
  Mimir stores it with the original's station media. The location is, in
  order: the original's `ingestSourceStorageId` when it is an enabled
  upload location of the same bucket or station; the enabled location whose
  `sourceBucket` is the original's bucket; the one whose bucket has the same
  station key, inferred from the `<prefix>*` entries of
  `SourceMediaBucketArns` (for example `example-proxy-<key>` and
  `example-upload-<key>`). `sourceKeyPrefix` breaks ties. When a station was
  identified but zero or several locations fit, the upload fails with
  `No unambiguous Mimir upload location for …` before it creates the Mimir
  item. Mimir's default upload location (with a warning) is used only when
  the original or its bucket is unknown, the upload location list cannot be
  read, or no station can be identified. See
  [Where reframed outputs go](README.md#where-reframed-outputs-go).
- `StagedMediaRetentionDays` (Terraform `staged_media_retention_days`, CDK
  context `stagedMediaRetentionDays`; default 3, 1 or more): reframe
  outputs in the reframed-videos bucket (current and noncurrent versions)
  and staged video copies in the staging bucket (`videos/`, `summarizer/`,
  `chapterize/`, `vertical-reframe/`, `reframe-custom/`, and the live
  recording windows in `live-flat/`) expire after this many days.
  Transcripts, embeddings and other derived data keep 7 days.
- `MimirContentTypeFieldId` and `MimirClipTypeFieldId` (default blank),
  `MimirRawContentTypeValue` (default `raw`) and
  `MimirSocialPostContentTypeValue` (default `02_social_post`); Terraform
  `mimir_content_type_field_id` and the others, CDK context
  `mimirContentTypeFieldId` and the others. Optional: they matter only if
  your Mimir metadata form has a content type or clip type field. The Rough
  Cut ClassifyAssets step labels raw clips `interview`, `b_roll` or
  `camera` in the clip type field, for people browsing Mimir (nothing in the
  pipeline reads the label back), and Reframe tags its outputs with the
  social-post value. With the field IDs blank both steps are off, with a
  log line and no error. See
  [Mimir metadata field IDs](README.md#mimir-metadata-field-ids-optional).
- `AgentModelId` (Terraform `agent_model_id`, CDK context `agentModelId`):
  the Bedrock model the Rough Cut agent plans with, offered as a dropdown in
  the deploy pipeline. `us.anthropic.claude-sonnet-4-6` (Claude Sonnet 4.6,
  the default and the model before this change),
  `us.anthropic.claude-sonnet-5-5` (Claude Sonnet 5.5),
  `us.anthropic.claude-haiku-5-5` (Claude Haiku 5.5) or `us.amazon.ergo-1.0`
  (Amazon Ergo 1.0; the account needs Bedrock access to Ergo). CDK and
  Terraform refuse other values. With the default nothing changes: the same
  model, request settings and `msai-rough-cut-agent-model` inference
  profile. Another model gets a profile named after it
  (`msai-rough-cut-agent-model-<model>`). The agent sends no temperature to
  Claude 5.x models, which refuse one, or to Ergo, and gives Ergo 32,000 max
  tokens because its reasoning counts as output.
- Transcript-only Summarize and Chapterize for items with no video file
  Nova can read. The main case is a Mimir live recording without a flat
  file: `liveRecording` set, no proxy, no highRes and `media.segmentCount`
  above 0, such as a finished NDI recording kept only as MPEG-TS segments.
  The other case is a proxy over Nova's 1 GB S3 video limit, which is no
  longer downloaded. Summarize writes the summary from Mimir's transcript or
  the run's Amazon Transcribe output. A transcript over 400,000 characters is
  summarized part by part. Chapterize asks the model which timed transcript
  segment starts each chapter, so chapters start on segment start times and
  are ordered and gapless from 0 to the item's duration. Results record
  `mode: 'transcript-only'` and the reason (`NoVideoFile`, `VideoTooLarge`);
  results from the video record `mode: 'video'`. See
  [Transcript-only Summarize and Chapterize](README.md#transcript-only-summarize-and-chapterize).
- Summarize and Chapterize read the video of a live recording without a
  flat file. A new `<prefix>-live-flatten-handler` Lambda (FFmpeg layer)
  cuts the recording into 15-minute windows from `media.segmentCount` and
  `media.segmentDuration`, joins each window's `webproxy` MPEG-TS segments
  (the `highres` ones when a `webproxy` segment is missing) and remuxes them
  to MP4 with `ffmpeg -c copy`, no re-encode, into staging
  `live-flat/<itemId>/<startSeg>-<endSeg>.mp4`, reused by later runs. A
  recording of up to one window takes the normal video path. A longer one
  gets one model call per window (4 at a time) with that window's MP4 and
  transcript slice; Chapterize merges the windows' chapters into one
  ordered, gapless list and Summarize writes one summary from the window
  notes (`mode: 'video-windows'`). Up to 24 windows (6 h); a longer
  recording, a bucket not in `SourceMediaBucketArns`, missing segments or an
  FFmpeg failure use the transcript alone and record why in `modeReason`
  (`LiveTooLong`, `LiveBucketNotListed`, `LiveSegmentsMissing`,
  `LiveFlattenFailed`...). Nova Pro costs about $0.84 per recorded hour for
  each action. The segment bucket (for example `arn:aws:s3:::example-proxy-*`)
  must be listed in `SourceMediaBucketArns`. See
  [Live recordings](README.md#live-recordings-summarize-and-chapterize-from-mp4-windows).
- Role ARN outputs `LiveFlattenHandlerRoleArn`,
  `VerticalReframeHandlerRoleArn`, `ReframeCustomCmafHandlerRoleArn` and
  `MediaConvertRoleArn` (Terraform `live_flatten_handler_role_arn`,
  `vertical_reframe_handler_role_arn`,
  `reframe_custom_cmaf_handler_role_arn`, `media_convert_role_arn`), for
  media bucket policies that name roles. All four roles have fixed
  `<prefix>-…` names.

### Changed

- Clip labelling and the Reframe social-post tag no longer use Mimir field
  IDs built into the code. Field IDs are unique per Mimir tenant, so on any
  other tenant clip labelling skipped every clip and Reframe wrote the tag
  to a field that does not exist. The raw content type is now compared
  case-insensitively, so a dropdown that stores `Raw` matches the default
  `raw`.
- `scripts/update-chapter-mdf-rule.js` is removed. It overwrote one
  tenant's Chapter metadata form; Chapterize's repair of the Chapter Marker
  model (under Fixed) replaces it.
- The deploy pipeline clears a Mimir or Saga key or URL value saved next to
  its existing-secret ARN on every build, also when the ARN came from
  `MSAI_PARAM_OVERRIDES` or an SSM edit (the app already ignored such a
  value), so the saved config stays within its SSM size.
- Summarize and Chapterize: a live recording without a flat file goes
  through the new live window step before the model step, also when Mimir
  has its transcript (`LiveRecordingChoice*`, after `HasMimirTranscript*`
  and the Mimir transcription wait, and at `VideoStagedFor*`). The
  `no-transcribe-fallback` variants do the same after `GetMimirDetails*`,
  and their run timeout rose from 900 s to 3600 s, the same as the default
  variants, to leave room for the windows. Other items are handled as
  before.
- Summarize and Chapterize (`EnableTranscribeFallback=true`): a live
  recording without a flat file no longer waits up to 20 minutes for a proxy
  that Mimir never makes, and Amazon Transcribe is not run on video it
  cannot read. After the wait for Mimir's own transcription,
  `VideoStagedForTranscript` / `VideoStagedForChapters` send such an item
  straight to the model step. Other items are handled as before.
- Reframe outputs are no longer kept indefinitely in the reframed-videos
  bucket: they expire after `StagedMediaRetentionDays` (default 3), as do
  staged video copies and live recording windows (before: 7 days). A run
  after expiry downloads the video or flattens the windows again.
- Reframe logs which video it rendered (`source: direct-s3`,
  `staged-from-highres` or `staged-from-proxy`); a staged high-res copy was
  labelled `staged-from-proxy` before. An item with no high-res or proxy URL
  now fails with `Mimir item <id> has no video file to reframe (...)`
  instead of `No video URL available`.
- The deploy pipeline template (`scripts/deploy-pipeline.yaml`) is back
  under CloudFormation's 51,200-byte `--template-body` limit (52,914 to
  42,801 bytes), so the README and upgrade-guide `create-stack` /
  `update-stack` commands work again. The build's parameter steps that run
  after the clone (seed, add new keys, pin existing secrets,
  `MSAI_PARAM_OVERRIDES`, the compact SSM save) moved into
  `scripts/pipeline/`, with the same logs, ordering and exit codes, and the
  repeated "Seeds SSM on the first build only" note in each parameter
  description is one note in the template description. This template needs a
  `GitBranch` at this release or later; a build on an older branch stops
  with a message. An older pipeline template deploying this release keeps
  using its own inline steps.

### Fixed

- Summarize and Chapterize no longer fail an item with no video file with
  `No video URL available` when Mimir has its transcript; see Added. With no
  transcript either, both actions now fail with the same error, which names
  the case, for example `Mimir item <id> is a segmented live recording, no
  flat file (7703 segments, no proxy or highRes) and has no transcript;
  generate a proxy or transcript in Mimir and retry` (error `NoVideoFile`).
- Reframe Custom: when Rekognition shot detection failed, the single-scene
  path dropped `rekognitionStart`, which the CMAF step reads, so the run
  fell back to Reframe + Graphics instead of framing the clip as one scene.
- Existing deployments now pick up new pipeline stack parameters. The
  deploy pipeline seeded `parameters.json` from the stack only on the first
  build, so a parameter added in a later release (v1.3.4's
  `SourceMediaBucketArns` and `VideoModelId`, this release's `AgentModelId`
  and `StagedMediaRetentionDays`)
  never reached a deployment that already had a saved config, even when set
  on the stack as the v1.3.4 upgrade steps said. Every build now adds each
  key the app knows but the saved config lacks from its stack parameter
  (log line `Adding parameter (stack, new key): <key>`, no value). A key the
  saved config has is still never changed from the stack, and
  `MSAI_PARAM_OVERRIDES` still wins. For a v1.3.4 deployment whose pipeline
  stack still runs the v1.3.4 template, set the new keys with an override
  file, since the values contain commas
  ([Set new parameters](docs/UPGRADING.md#set-new-parameters)):
  `aws codebuild start-build --project-name "$PROJECT"
  --environment-variables-override file://overrides.json`, with
  `overrides.json` holding
  `[{"name":"MSAI_PARAM_OVERRIDES","type":"PLAINTEXT","value":"{\"SourceMediaBucketArns\":\"arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*\",\"VideoModelId\":\"us.amazon.nova-pro-v1:0\"}"}]`.
- Generate VOSOT always writes the "<story> - VOSOT SOT" script instance.
  When Script Analysis parses no SOT section (Claude Sonnet 5.5 and Haiku 5.5
  did this in 3 of 4 dry runs), the SOT instance now scripts the soundbite on
  the timeline: the transcript words the clip plays, or its in and out points
  when there is no transcript. Runs that parse SOT sections write the same
  instances as before.
- Rough Cut checks where the script's soundbites come from. A SOT quote that
  is in none of the story's clip transcripts and not in the script is left
  out of the Saga script, with the warning `sot-not-in-media`. When the story
  text and the story's video transcripts name different people, the run
  warns `sources-disagree`, and the warning note asks the producer to check
  they are the same story. Script Analysis is told that the script leads the
  VO and that quotes come word for word from the story's media. Stories whose
  text and media agree produce the same cut and scripts as before.
- The one-click pipeline fails the build when Mimir would reject the stack's
  calls or custom actions. After the Saga check, `scripts/mimir-smoke-test.sh`
  reads `/api/v1/mdfs/default` with the Mimir API key and fails on HTTP 401
  (key rejected), 403 (missing permissions), a DNS or network error for the
  Mimir URL, or a non-JSON answer. It also fails when `MimirAllowedIssuer` is
  blank and the lookup from Mimir's public config yields no issuer, which
  before left the build SUCCEEDED while every custom action returned 401
  ([#32](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/32)).
  Both checks run after the config is saved to SSM, and the key is never
  printed.
- Chapterize titles show in the item Logging table's `chapterTitle` column
  again. Mimir's table reads each cell by the id of the field's entry in the
  model's item view, and the event form reads it by the field's own id. On a
  Chapter Marker model where the two ids differ, the column showed `-` while
  the form showed the title. The next Chapterize run now checks every view
  entry of `chapterTitle` against the field id and repairs a mismatch, and
  existing markers then show their titles with no rerun. The repair keeps the
  rest of the model as Mimir has it, including fields a Mimir admin added and
  their layout, and changes only the `chapterTitle` field and its view
  entries. `chapterTitle` is now multiline (2 minimum lines) on the Logging
  form. When Mimir cannot return the model, the run uses it as it is instead
  of overwriting it.

### Security

- The new media grants are read-only and scoped. With
  `SourceMediaBucketArns` set, the live-flatten, Reframe and Reframe Custom
  CMAF Lambda roles and the MediaConvert service role get `s3:GetObject` on
  `<arn>/*` of each entry only; blank grants nothing. The live-flatten role's
  only other S3 access is `s3:GetObject` and `s3:PutObject` on `live-flat/*`
  in the staging bucket: no `s3:ListBucket`, no deletes, no other bucket.
  Reframe outputs still go only to the reframed-videos bucket, never to a
  customer bucket.
- In-place and live-window logs print `s3://bucket/key`, never a pre-signed
  URL. The Reframe upload never logs the signed upload URL or the Mimir
  upload-location list, whose response carries storage access keys; the
  handler keeps only each location's `id`, `sourceBucket`,
  `sourceKeyPrefix` and `isDisabled`.

## [1.3.4] - 2026-12-11

Summarize, Chapterize, Embed Video Content and the Rough Cut actions can read
the video in place from the customer's own media buckets, Mimir's proxy
first and the original when there is no usable proxy, instead of staging a
copy of the proxy for every run
([#103](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/103)).
The new `SourceMediaBucketArns` setting lists those buckets; blank, the
default, keeps the v1.3.3 behaviour. A new `VideoModelId` dropdown picks
Amazon Nova Pro (default) or Amazon Nova 2 Lite for the calls that send
video or images. Logs no longer print pre-signed URL signatures or the Mimir
webhook token.

### Upgrade steps

- **Pipeline template changed: yes** (new `SourceMediaBucketArns` and
  `VideoModelId` parameters). Update the pipeline stack to set them from the
  console; or leave the stack as it is and set them with
  `MSAI_PARAM_OVERRIDES` or in the SSM config. With neither set, a build
  deploys with `SourceMediaBucketArns` blank and `VideoModelId` at Nova Pro.
- **CloudFormation replaces five Lambda roles on the first CoreStack update**,
  because they now have fixed names: Summarize, Chapterize,
  `video-to-s3-handler`, `transcribe-handler` and
  `embedding-trigger-handler`. A policy that named the old, generated role
  ARNs must name the new ones (stack outputs `SummarizerHandlerRoleArn`,
  `ChapterizeHandlerRoleArn`, `VideoToS3HandlerRoleArn`,
  `TranscribeHandlerRoleArn`, `EmbeddingTriggerHandlerRoleArn`). A
  Summarize, Chapterize, Embed or Rough Cut run in flight during the
  CoreStack update can fail once; rerun it. Terraform roles keep their
  names.
- **`SourceMediaBucketArns` must list both bucket families**: the proxy
  buckets and the original buckets (for example
  `arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*`), and each
  bucket's policy must allow the five roles to `s3:GetObject`. A bucket that
  is not listed is not read in place, and the step stages the proxy as
  before.
- **`VideoModelId` default is unchanged** (`us.amazon.nova-pro-v1:0`), so a
  deploy that does not set it calls the same model as v1.3.3.
- **Rotate the Mimir webhook token** if the `<prefix>-item-change-webhook`
  log group may still hold events from earlier versions, which logged the
  `x-mimir-webhook-token` header. Put a new value in the
  `MimirWebhookToken` secret and redeploy (README
  [Webhook authentication](README.md#webhook-authentication)), or delete
  the old log streams.

### Known issues

- In-place reads from a customer bucket were tested with unit tests and a
  blank-setting deploy only. A cross-account read of a real Mimir proxy or
  original (bucket policy, SSE, Region) has not been run on the test stack.
- The Summarize and Chapterize Transcribe fallback and the Rough Cut
  `EnsureEmbeddings` step try the proxy in place only for items that have
  ingest source fields; other items stage the proxy there.
- The MCP gateway name (`MimirSagaMcpGateway`) and its Cognito domain are
  still fixed, so two deployments with the MCP gateway cannot share an
  account (unchanged from v1.3.2).
- An AI voice-over rough cut fails with `States.DataLimitExceeded` when the
  story's context is larger than 256 KiB, and Saga custom actions still
  answer `200` when a run could not be started (unchanged from v1.3.0).

### Added

- `SourceMediaBucketArns` (Terraform `source_media_bucket_arns`): customer
  media buckets that Summarize, Chapterize, Embed Video Content and the Rough
  Cut actions (Generate VO, VOSOT, AI VO, Package) read the video from in
  place, Mimir's proxy first and the original when there is no usable
  proxy, as comma-separated bucket ARNs with IAM wildcards allowed (for
  example `arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*`, the
  original and the proxy buckets). Five Lambda roles get
  `s3:GetObject` on `<arn>/*` only: Summarize and Chapterize (the Nova call),
  `video-to-s3-handler` (the `HeadObject` that decides), `transcribe-handler`
  (Amazon Transcribe reads the media as the caller) and
  `embedding-trigger-handler` (Bedrock reads the embedding input as the
  caller). Before this, those roles could read only the staging bucket, so
  the `HeadObject` on an original in a customer bucket failed with 403
  (`Unknown`) and every run staged the Mimir proxy; Embed and the Rough Cut
  Transcribe step always staged it. Blank (the default) grants nothing. See
  README [Customer-owned S3 media](README.md#customer-owned-s3-media).
- The five roles have fixed names, `<prefix>-summarizer-handler-infra`,
  `<prefix>-chapterize-handler`, `<prefix>-video-to-s3-handler`,
  `<prefix>-transcribe-handler` and `<prefix>-embedding-trigger-handler` (the
  Terraform module's names), and their ARNs are stack outputs
  (`SummarizerHandlerRoleArn`, `ChapterizeHandlerRoleArn`,
  `VideoToS3HandlerRoleArn`, `TranscribeHandlerRoleArn`,
  `EmbeddingTriggerHandlerRoleArn`; Terraform `summarizer_handler_role_arn`,
  `chapterize_handler_role_arn`, `video_to_s3_handler_role_arn`,
  `transcribe_handler_role_arn`, `embedding_trigger_handler_role_arn`), so a
  media bucket policy can name them.
- `VideoModelId` (Terraform `video_model_id`): the Bedrock model for the
  calls that send video or images, Summarize, Chapterize and the Reframe
  Custom scene analysis. `us.amazon.nova-pro-v1:0` (Amazon Nova Pro, the
  default and the model used until now) or `us.amazon.nova-2-lite-v1:0`
  (Amazon Nova 2 Lite); the deploy pipeline offers the two as a dropdown,
  and CDK and Terraform refuse any other value. Story research and graphics
  classification send text only and stay on Nova Pro; the rough-cut and
  Saga feeds agents keep their own models. With
  `EnableBedrockInferenceProfiles`, each of the three workflows gets an
  application inference profile wrapping the chosen model, named after it
  (`<prefix>-summarize-nova-2-lite`, `<prefix>-chapterize-nova-2-lite`,
  `<prefix>-reframe-custom-nova-2-lite`), so switching the model creates the
  new profiles and removes the old ones instead of replacing a profile
  under the same name. The default deploys the same resources as before.
  The Lambdas' `bedrock:InvokeModel` grant is on `*`, so no IAM change.

### Changed

- The Summarize prompt asks for plain text with no Markdown. The summary is
  written to a Mimir metadata field, and Nova 2 Lite otherwise answers with
  Markdown headings, bold and bullets; Nova Pro already answered in plain
  prose.
- With `SourceMediaBucketArns` set, a step tries, in order: Mimir's proxy
  in place (`source: proxy-in-place`), the original in place
  (`source: direct-s3`) when there is no usable proxy, then the staged
  proxy (`source: staged-from-proxy`), as before. The proxy is a small
  H.264 MP4, so it carries no size or codec risk. Its bucket and key come
  from the pre-signed proxy URL when that is an S3 URL (virtual-hosted,
  legacy global or path-style; the key URL-decoded, the query string
  ignored); a CloudFront or Mimir URL is not read in place. Each object is
  read in place only when its bucket matches an entry, its extension is a
  format the reading service takes, `HeadObject` succeeds and it is within
  the service's size limit: 1 GB for the Summarize and Chapterize Nova
  call, 2 GB for Amazon Transcribe (AMR, FLAC, M4A, MP3, MP4, Ogg, WebM,
  WAV) and for Nova embeddings (MP4, MOV, MKV, WEBM, FLV, MPEG, MPG, WMV,
  3GP). A bucket that matches no entry gets no `HeadObject`. Reframe and
  Reframe + Graphics still render the high-resolution original through
  MediaConvert.
- Embed Video Content (`StageVideoToS3`) and the Rough Cut Transcribe step
  (`TranscribeAssets` `DownloadVideo`) ask `video-to-s3-handler` for the
  video with their service's limits; it returns the proxy's or the
  original's S3 URI and writes nothing, or stages the proxy. The
  `check-access` steps (Summarize and Chapterize Transcribe fallback, Rough
  Cut `EnsureEmbeddings`) get the proxy URL too and return the S3 URI to
  use. The embedding job is sent the video's format (for example `mov`). In
  Rough Cut, a readable original no longer needs Mimir's proxy, so an item
  Mimir is still processing is transcribed instead of failing with
  `no proxy yet`.
- When a service cannot use a video read in place, proxy or original
  (Bedrock rejects it, the embedding job fails, Amazon Transcribe refuses or
  fails the job), the step retries once with the staged proxy; after a
  failed proxy read it does not try the original. Throttling and quota
  errors (`ThrottlingException`, `ServiceQuotaExceededException`,
  Transcribe `LimitExceededException`) are not retried this way. The
  executions record which video was used (`videoSource`,
  `transcribeVideo.source`, `stageResult.Payload.source`).
- Logs no longer print the query string (the signature) of a pre-signed
  Mimir URL: the Summarize, Chapterize and vertical-reframe event dumps and
  the `mimir-details-handler` response dump show URLs with
  `?<query omitted>`, and the in-place steps name the proxy as
  `s3://bucket/key`.
- With `SourceMediaBucketArns` blank, nothing changes: Embed and the Rough
  Cut Transcribe step stage the proxy with no `HeadObject`, and the existing
  `check-access` steps (Summarize and Chapterize Transcribe fallback, Rough
  Cut `EnsureEmbeddings`) keep their plain `HeadObject`.

### Security

- No log line prints a pre-signed URL's query string (its `X-Amz-Signature`)
  any more. The event, Mimir and Saga dumps in `item-change-webhook`,
  `item-create-webhook`, `story-context-handler`, `mimir-logging-handler`,
  `mimir-update-handler`, `invoke-rough-cut-agent`, `mimir-handler`,
  `saga-action-handler`, `saga-feed-handler` (the Mimir `highResUrl` and
  `thumbnailUrl` sent to Saga) and `register-mimir-integrations` (the
  CloudFormation `ResponseURL`), and the Rough Cut agent's timed-transcript
  and VO upload lines, show URLs with `?<query omitted>`. What is sent to
  Mimir, Saga, CloudFormation and the agent is unchanged.
- `item-change-webhook` no longer logs the `x-mimir-webhook-token` header,
  the shared secret the Mimir Webhooks API authorizer checks. It logged the
  whole API Gateway event, headers included; header values for
  `x-mimir-webhook-token`, `authorization`, `x-api-key`, `cookie` and
  `x-mimir-cognito-id-token` are now shown as `***REDACTED***`, as
  `mimir-handler` already did.
- The Rough Cut agent's `get_transcript` tool raises the transcript fetch's
  HTTP error with the URL's query string removed, so the pre-signed
  transcript URL no longer reaches the agent's error handling or the model.

## [1.3.3] - 2026-12-11

A patch release: Summarize and Chapterize wait for Mimir's own
transcription and proxy instead of racing them, and never overwrite a
transcript Mimir makes
([#101](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/101)).
A customer item with Mimir transcription still running failed with a 403
when the pipeline tried to publish its own Amazon Transcribe transcript
over it.

### Upgrade steps

- **Pipeline template changed: no** (the buildspec is the same as
  v1.3.1's). Start a new build; a pipeline stack update is not needed.
- The Summarize and Chapterize state machine timeout goes from 15 minutes
  to 1 hour. A run for an item Mimir is still processing can now take up
  to about 20 minutes longer before it summarizes or fails.
- The Mimir API key's user needs permission to edit metadata (the summary
  write); edit transcripts is needed only for items with Mimir
  transcription off. See
  [Mimir API key permissions](README.md#mimir-api-key-permissions).

### Known issues

- Mimir's full list of `transcriptionState` values is not documented. Only
  `progressing` and `complete` have been seen; any other value counts as in
  progress until the 20-minute cap, then the run falls back to Amazon
  Transcribe.
- Deployments with `EnableTranscribeFallback=false` do not wait for Mimir's
  transcription; they use whatever transcript the item has when the run
  starts, as before.
- The MCP gateway name (`MimirSagaMcpGateway`) and its Cognito domain are
  still fixed, so two deployments with the MCP gateway cannot share an
  account (unchanged from v1.3.2).
- An AI voice-over rough cut fails with `States.DataLimitExceeded` when the
  story's context is larger than 256 KiB, and Saga custom actions still
  answer `200` when a run could not be started (unchanged from v1.3.0).

### Fixed

- Summarize and Chapterize failed an item whose Mimir transcription was still
  running. The item had `transcriptionEnabled: true`,
  `transcriptionState: 'progressing'` and no `timedTranscriptUrl` yet, so the
  run started Amazon Transcribe, and the publish of its transcript
  (`PUT /api/v1/items/{id}/transcript`) got Mimir's 403
  `This action is not allowed.`, which failed the item. Now, with the Amazon
  Transcribe fallback on, a run waits for Mimir's transcription: it re-fetches
  the item every 60 seconds, for at most 20 minutes, and uses Mimir's
  transcript once `timedTranscriptUrl` appears. A failed Mimir transcription, a
  done one with no transcript the API key's user can read, a 20-minute
  timeout, Mimir transcription off, or a failed re-fetch runs Amazon
  Transcribe as before. The execution records why in `mimirTranscription`
  `{state, waitedSeconds, outcome}`. The Summarize and Chapterize state
  machine timeout goes from 15 minutes to 1 hour to make room for the wait.
- The pipeline no longer overwrites a transcript Mimir makes. On an item with
  `transcriptionEnabled: true`, the Amazon Transcribe output feeds the summary
  or chapters only and is not published to Mimir
  (`transcriptPublish {published: false, skipped: true}`).
- Summarize and Chapterize failed an item Mimir was still processing with
  `proxyUrl is required`: the Amazon Transcribe fallback downloads the Mimir
  proxy, and the item had none yet. Now the fallback waits for the proxy the
  same way (a re-fetch every 60 seconds, sharing the 20-minute cap with the
  transcription wait, recorded in `mimirProxy`
  `{itemState, waitedSeconds, outcome}`), and on timeout fails the item with
  `Mimir item <id> is still processing (no proxy yet); retry when it is
  ready`. `video-to-s3-handler` gives the same message for a missing proxy.
- A failed transcript publish no longer fails the item. When Mimir refuses
  `PUT /api/v1/items/{id}/transcript`, the step logs a warning, records
  `transcriptPublish {published: false, status, reason}` and the summary or
  chapters are made from the Amazon Transcribe output. The Mimir summary and
  chapter writes stay fatal.
- A Mimir 403 on a transcript publish, a metadata update or a chapter write
  now says `the Mimir API key's user lacks permission for <action> on item
  <id>`. For example, a Summarize item whose summary write Mimir refuses with
  `403 User is not permitted to update metadata` now fails with `the Mimir API
  key's user lacks permission for editing metadata on item <id>`. The README lists the Mimir permissions the API key's user needs
  ([Mimir API key permissions](README.md#mimir-api-key-permissions)).

## [1.3.2] - 2026-12-10

A patch release: deployments can share an account. A second deployment
with its own `ProductName` failed when another stack in the account already
owned an SSM parameter such as `/agentcore/shared/memory-id`, because every
SSM parameter and AgentCore name was fixed. Every SSM parameter now sits
under `/<PascalCase of ProductName>/`, and the AgentCore runtimes, memory,
ECR repositories and CodeBuild projects carry the product acronym
([#99](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/99)).

Field check: a customer deploy of main at this change succeeded with
`ManageAccountSettings=false`, `EnableSagaFeeds=false` and existing API key
and URL secrets given by ARN. It is the first live run of
`ManageAccountSettings=false` and of the existing-secrets path, which
v1.3.1 had verified by synth and tests only.

### Upgrade steps

- **Pipeline template changed: no** (the buildspec is the same as v1.3.1's;
  only the `ConfigParameterName` output changed). Start a new build; a
  pipeline stack update is not needed.
- The deploy creates the new SSM parameters and removes the old ones in the
  same stack updates: CoreStack first, then AgentCoreStack, SagaFeedsStack
  and McpGatewayStack, each reading only names that an earlier stack in that
  order has already created.
- The AgentCore runtimes, the shared memory, the ECR repositories and the
  CodeBuild projects get new names, so AgentCoreStack replaces them in the
  same deploy: it builds the three images again and deletes the old
  resources. On the test stack the build took about 30 minutes instead of
  about 6. The runtime ARNs, the runtime log groups
  (`/aws/bedrock-agentcore/runtimes/msai_rough_cut_agent-<id>-DEFAULT`) and
  the memory id change, and AgentCore memory events stored so far are not
  carried over. The MCP gateway target follows the new MCP server runtime in
  the same deploy.
- A Rough Cut run started between the CoreStack and AgentCoreStack updates
  can fail (the rough-cut Lambda already reads the new runtime-ARN name);
  start it again after the deploy.
- Terraform: `terraform apply` replaces the `fonn-custom-actions/*`
  parameters with the shorter names.

### Known issues

- The MCP gateway name (`MimirSagaMcpGateway`) and its Cognito domain
  (`mcp-gateway-<account>`) are still fixed, so two deployments with the MCP
  gateway still cannot share an account. Renaming them would change the
  gateway and token URLs that MCP clients use.
- An AI voice-over rough cut fails with `States.DataLimitExceeded` when the
  story's context is larger than 256 KiB (unchanged from v1.3.0).
- Saga custom actions still answer `200` when a run could not be started,
  and that start failure raises no alarm; the alarms do not count aborted
  runs (`ExecutionsAborted`) (unchanged from v1.3.0).

### Fixed

- Every SSM parameter the stacks create or read sits under
  `/<PascalCase of ProductName>/`, the root of
  `/<PascalCase>/DeploymentConfig/parameters`: `/infrastructure/*`,
  `/agentcore/*` and `/saga-feeds/*` move under it, and the legacy
  `/fonn-custom-actions/` segment is dropped (`/MimirSagaAI/mcp-gateway/url`,
  `/MimirSagaAI/agentcore/rough-cut-agent/runtime-arn`,
  `/MimirSagaAI/reframe-custom/state-machine-arn`). The AgentCore runtimes,
  the shared memory, the agent ECR repositories and CodeBuild projects carry
  the lowercase acronym (`msai_rough_cut_agent`, `msai_shared_memory`,
  `msai-bedrock-agentcore-rough_cut_agent`). Readers (Lambda env vars and
  defaults, IAM `ssm:GetParameter` grants, `create-mimir-webhook.sh`)
  follow; the xml-processor Lambda's `ssm:GetParameter` is scoped to its two
  parameters instead of `*`. Terraform already rooted its parameters at
  `ssm_prefix` and prefixed its AgentCore names; it drops
  `fonn-custom-actions/` the same way. The pipeline stack's
  `ConfigParameterName` output follows `ProductName`
  ([#99](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/99)).

## [1.3.1] - 2026-12-10

A patch release for the one-click pipeline. A fresh deploy into an account
that already has account-wide settings (Bedrock model invocation logging,
X-Ray Transaction Search) now works with the new `ManageAccountSettings`
parameter, and the build saves its config to SSM in a compact form that fits
the 4096-character limit, failing loudly when the save fails
([#96](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/96)).
The Saga API smoke test is stricter: it asks for a dummy story and fails on
a rejected key, a wrong URL path or stage, or a service that is not Saga,
and the build saves its config before it
([#96](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/96),
[#97](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/97)).
An existing secret ARN now wins over a pasted key kept from before
([#95](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/95)).

### Upgrade steps

- **Pipeline template changed: yes.** `scripts/deploy-pipeline.yaml` has the
  new `ManageAccountSettings` parameter, saves the SSM config compactly and
  runs the stricter Saga smoke test. Update the pipeline stack with the
  v1.3.1 template and set `GitBranch` to `v1.3.1` before the next build; see
  the [long path](docs/UPGRADING.md#pipeline-template-changed-yes). The
  default (`true`) keeps the previous behaviour.
- If the account already has Bedrock model invocation logging or X-Ray
  Transaction Search, set `ManageAccountSettings=false`. If a first deploy
  failed for that reason, also delete the empty
  `<prefix>-ObservabilityStack` (for example `MSAI-ObservabilityStack`; the
  prefix comes from `ProductName`) before the next build.

### Known issues

- An AI voice-over rough cut fails with `States.DataLimitExceeded` when the
  story's context is larger than 256 KiB (unchanged from v1.3.0).
- Saga custom actions still answer `200` when a run could not be started,
  and that start failure raises no alarm; the alarms do not count aborted
  runs (`ExecutionsAborted`) (unchanged from v1.3.0).
- `ManageAccountSettings=false` and the existing-secrets path were verified
  by `cdk synth`, the tests and the CDK/Terraform drift check, not yet by a
  live deploy or stack update.
- Secrets that hold JSON (key-value pairs) are not supported: the Mimir API
  key, Saga API key and Saga API URL secrets must hold the plain value.

### Added

- `ManageAccountSettings` (CDK context `manageAccountSettings`, pipeline
  stack parameter, `parameters.json`; default `true`), as Terraform's
  `manage_account_settings`. Set it to `false` when the account already has
  Bedrock model invocation logging or X-Ray Transaction Search; the deploy
  then creates none of the account-wide settings (Bedrock invocation logging
  with its bucket, log group and role; the `/aws/spans/default` log group,
  the `TransactionSearchAccess` resource policy and the X-Ray destination;
  the API Gateway account CloudWatch role; the MediaConvert queue setting)
  and leaves the account's own alone, also on stack delete. README
  "Account-wide settings". `scripts/tf-drift-check.sh --account-settings-off`
  compares CDK and Terraform with it off, in CI too.

### Fixed

- One-click pipeline: a fresh deploy into an account whose base
  infrastructure already owns `/aws/bedrock/modelinvocations`,
  `/aws/spans/default` and `TransactionSearchAccess` failed in
  `<prefix>-ObservabilityStack` early validation ("already exists"). Set
  `ManageAccountSettings=false` (above).
- One-click pipeline: saving the config to SSM failed on a fresh deploy
  ("Standard tier parameters support a maximum parameter value of 4096
  characters"), because the seed copied `parameters.example.json` with its
  Descriptions (about 9.7 KB). The build still printed "Configuration seeded
  to SSM" and went on. The saved config now keeps only keys and values,
  compact (about 3.6 KB for 30 parameters with long ARNs and tags), and a
  failed save at seeding or in `post_build` fails the build with the size.
  A config saved before, with Descriptions, still restores.
- One-click pipeline: the Saga API smoke test passed on any JSON answer,
  including the HTTP 403 API Gateway returns for a wrong key and for a wrong
  path or stage ("Missing Authentication Token"). It moved to
  `scripts/saga-smoke-test.sh`, is skipped after a failed build, and now
  asks for a dummy story, `GET <SagaApiUrl>/stories/msai-smoke-check`, from
  the `/stories/{id}` routes the app calls (Saga has no `GET /stories`). It
  passes on 2xx or a JSON "not found" (404, or Saga's 400 "Entity ... not
  found"), and fails with its own message on 401 or 403 "Forbidden" (key
  rejected, for example a secret that holds JSON), on 403 "Missing
  Authentication Token" (wrong URL path or stage) and without JSON (wrong
  service). `post_build` saves the config to SSM before the smoke test, so a
  failed check never loses it
  ([#96](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/96),
  [#97](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/97)).
- One-click pipeline: an existing secret ARN now wins over a pasted key kept
  from before. On a stack update, a `MimirApiKey` or `SagaApiKey` kept with
  "Use existing value" (`UsePreviousValue`) reads as blank in the template
  Rules, so the "not both" Rule let it through together with its
  `*SecretArn`, and the stack kept its seed copy and the build role's read on
  it. Now the key is ignored when its ARN is set and the seed copy is
  deleted; the Rule still refuses two explicit values. README "Using
  existing secrets" says so, adds the steps to go back to pasted values, and
  no longer says a stack update can never delete a key. Fixes the second
  v1.3.0 known issue
  ([#95](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/95)).

## [1.3.0] - 2026-12-10

A minor release. The one-click pipeline template exposes every deploy
setting as a parameter and can use existing Secrets Manager secrets for the
Mimir API key, Saga API key and Saga API URL instead of pasted values
([#92](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/92)).
Cost allocation tags, a workflow tag and tagged Bedrock application
inference profiles let Cost Explorer show the sample's cost in total and per
workflow
([#93](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/93)).

### Upgrade steps

- **Pipeline template changed: yes.** `scripts/deploy-pipeline.yaml` has new
  parameters. Update the pipeline stack with the new template before the
  next build; see the
  [long path](docs/UPGRADING.md#pipeline-template-changed-yes). Every new
  parameter defaults to the app's previous behaviour, so you can keep the
  defaults.
- Cost allocation tags: to see this sample's cost in Cost Explorer, set
  `CostAllocationTags` (Terraform `tags`) and activate your keys and
  `MimirSagaWorkflow` under Billing > Cost allocation tags in the payer
  account's Billing console. Tags are not shown in Cost Explorer until they
  are activated there.
- The deploy now creates eight Bedrock application inference profiles and
  routes the pipeline's model calls through them. In a Region or account
  without application inference profiles, set
  `EnableBedrockInferenceProfiles=false` (Terraform
  `enable_bedrock_inference_profiles = false`) before you deploy.
- MediaConvert and Transcribe jobs are now created with tags, which needs
  `mediaconvert:TagResource` and `transcribe:TagResource`. The stack's
  roles already grant both; nothing to do unless you replaced those roles.

### Known issues

- An AI voice-over rough cut fails with `States.DataLimitExceeded` when the
  story's context is larger than 256 KiB. A fix is planned.
- On a pipeline stack UPDATE that keeps a pasted `MimirApiKey` or
  `SagaApiKey` with "Use existing value" and also sets its
  `MimirApiKeySecretArn` or `SagaApiKeySecretArn`, the template's Rule does
  not refuse it. The app still uses the ARN, but the pipeline stack keeps its
  seed copy of the pasted key. A fix is in progress. A fresh deploy with
  ARNs only is not affected.
- Saga custom actions still answer `200` when a run could not be started,
  and that start failure raises no alarm (unchanged from v1.2.1).
- The alarms do not count aborted runs (`ExecutionsAborted`) (unchanged from
  v1.2.1).
- The existing-secrets path was verified by `cdk synth`, the tests and the
  CDK/Terraform drift check, not yet by a live stack update.

### Added

- Cost allocation: `CostAllocationTags` (CDK context `costAllocationTags`,
  Terraform `tags`) puts your own tags on every taggable resource and on
  the MediaConvert and Transcribe jobs; a workflow tag
  (`MimirSagaWorkflow`, set with `WorkflowTagKey`) names the workflow that
  owns each resource, from `cost-allocation/workflows.json`; and each
  workflow calls its Bedrock models through its own tagged application
  inference profile, so Cost Explorer can show the sample's total and its
  cost per workflow, Bedrock included. Nova Multimodal Embeddings calls are
  not covered (see README "Cost allocation"). The CDK/Terraform drift
  check compares the workflow tag and the profiles
  ([#93](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/93)).
- The one-click pipeline template (`scripts/deploy-pipeline.yaml`) has a
  parameter for every deploy setting: `MimirAllowedAudience`,
  `EnableSagaFeeds`, `AlarmTopicArn`, `EnableEmbeddingsWebhook`,
  `EmbeddingsFilterField`, `EmbeddingsFilterValues`,
  `RoughCutEmbedConcurrency`, `PollyEngine` and `PollyVoiceId`, each with the
  app's own default and validation, seeding `parameters.json` on the first
  build like the others. `EmbeddingsFilterFieldKey` stays a CDK and
  Terraform setting only (leave it blank) and is no longer in
  `parameters.example.json`.
- The one-click pipeline template also has `CostAllocationTags` (blank),
  `WorkflowTagKey` (`MimirSagaWorkflow`) and
  `EnableBedrockInferenceProfiles` (`true`) for cost allocation.
- Existing secrets for the Mimir API key, Saga API key and Saga API URL:
  `MimirApiKeySecretArn`, `SagaApiKeySecretArn`, `SagaApiUrlSecretArn` and
  `SecretsKmsKeyArns`, in the pipeline template, `parameters.json` and the
  CDK app, as Terraform's `mimir_api_key_secret_arn` and co. The stacks
  import the given secrets instead of creating them, every reader is granted
  exactly those ARNs (plus `kms:Decrypt` through Secrets Manager on the
  listed keys), and no copy of a value is written anywhere. `SagaApiUrl` is
  no longer required on the pipeline stack when `SagaApiUrlSecretArn` is set.
  The drift check compares this case too (`--existing-secrets`).
- README "Embeddings Filter": `EmbeddingsFilterField` is the Mimir field id,
  values are the stored value, `EmbeddingsFilterFieldKey` should be left
  blank, and the trade-off between embedding on upload and on demand by
  Rough Cut. `terraform/README.md` no longer lists the cold-index rough cut
  as a known issue (fixed in v1.1.4,
  [#82](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/82)).

## [1.2.1] - 2026-12-10

A patch release that makes failed runs fail loudly. Summarize, Chapterize,
Vertical Reframe and Reframe + Graphics runs end FAILED when an item fails
instead of SUCCEEDED with the item missing, and nothing writes error text
into Mimir or Saga any more
([#89](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/89)).
Every state machine gets a failure alarm, an off-spec rough cut leaves a
Saga note, and Reframe Custom reports when it fell back
([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).

### Upgrade steps

- **Pipeline template changed: no.** `scripts/deploy-pipeline.yaml` is the
  same in v1.2.0 and v1.2.1. Redeploy with the current pipeline stack; see
  the [short path](docs/UPGRADING.md#pipeline-template-changed-no).
- A deploy now creates one CloudWatch alarm per state machine (10 with the
  Saga feeds on) and, unless the new optional `AlarmTopicArn` setting names
  an existing topic, an SNS topic `<prefix>-state-machine-alarms` with no
  subscriptions. Subscribe to it to be told about failed runs. The alarms
  cost about $1 a month per deployment. An existing topic must let
  `cloudwatch.amazonaws.com` publish to it.
- Terraform: the alarms are no longer optional. With
  `alarm_sns_topic_arn = null` the module now creates the same SNS topic
  and 10 alarms, where before it created none.
- Behaviour changes producers and integrations may notice:
  - A multi-item Summarize, Chapterize, Vertical Reframe or Reframe +
    Graphics run now ends FAILED when any item (or aspect ratio) fails,
    even though the other items finished and were written.
  - The Mimir custom-action endpoint answers `502` (the run could not be
    started) or `500` (any other error) instead of `200` with
    `status: "error"`. Mimir shows it as "Failed triggering <action>".
    Saga actions still answer `200`.
  - Vertical Reframe and Reframe + Graphics refuse an aspect ratio they
    have no size or template for, instead of rendering it at 9:16.
  - When the category model's reply cannot be used, Reframe + Graphics
    falls back to the LOCAL NEWS graphic instead of BREAKING NEWS.

### Known issues

- Saga custom actions still answer `200` when a run could not be started,
  and a start that never happens raises no alarm (it is in the Lambda log
  only).
- The alarms do not count aborted runs (`ExecutionsAborted`).
- Producers see a rough cut's failure or warning note only when the stack's
  Saga key is org-scoped (unchanged from v1.2.0).

### Added

- A failure alarm per state machine, `<prefix>-<workflow>-executions-failed`:
  ALARM when a run fails or times out within 5 minutes, OK again after a
  quiet period, both sent to the alarm topic (CDK setting `AlarmTopicArn`,
  Terraform `alarm_sns_topic_arn`; stack output `StateMachineAlarmTopicArn`).
  CDK and Terraform create the same alarms
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).
- A rough cut that succeeds but misses the spec (the run output's
  `summary.warnings`, such as `audio-past-v1` or `v1-length-off-target`)
  leaves one Saga note on the story that lists the warnings in plain words.
  It uses the failure note's path, dedupe and `ROUGH_CUT_FAILURE_NOTE`
  switch; a clean cut gets no note and the run still ends SUCCEEDED
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).
- Reframe Custom's output carries `degraded: true` and `fallbackReason`
  when Rekognition failed and the clip was framed as one scene, or when the
  run fell back to Reframe + Graphics. A clean run's output is unchanged
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).

### Changed

- A Mimir custom action whose run could not be started now answers `502`
  (Step Functions refused the start) or `500` (any other error) instead of
  `200` with `status: "error"`. Mimir shows a non-2xx answer as "Failed
  triggering <action>: <message>". Saga actions keep `200`, because what
  Saga shows for a non-2xx answer is not known
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).

### Fixed

- Reframe + Graphics no longer puts a BREAKING NEWS graphic on a clip when
  the category model's reply cannot be parsed or names an unknown category.
  It uses LOCAL NEWS, the plainest template category, and the
  classification carries `classificationFallback: true`
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).
- Story research no longer writes `(Generation failed: ...)` into a Saga
  note. A failed research item is left out and the first note gets one line,
  "N of M items could not be generated"; when every item fails the run ends
  FAILED (`StoryResearchAllFailed`) instead of SUCCEEDED
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).
- Vertical Reframe and Reframe + Graphics refuse an aspect ratio they have no
  size or template for (`UnsupportedAspectRatio`,
  `ReframeGraphics.UnsupportedAspectRatio`) instead of rendering it at 9:16.
  The run ends FAILED naming the ratio; the other ratios still finish
  ([#90](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/90)).
- Summarize, Chapterize, Vertical Reframe and Reframe + Graphics runs now end
  FAILED when an item (or, for Reframe + Graphics, an aspect ratio) fails.
  They used to end SUCCEEDED with the item missing. The other items still
  finish: a failed item ends as `{status: "failed", itemId, error, cause}`
  (plus `aspectRatio` for Reframe + Graphics), and after the Map a Fail
  state (`Summarize.ItemsFailed`, `Chapterize.ItemsFailed`,
  `VerticalReframe.ItemsFailed`, `ReframeGraphics.AspectRatiosFailed`)
  names each failed item and the first error. A run with no failed item
  ends SUCCEEDED with the same output as before. Every Task inside the Map
  now catches its errors, so one item's error no longer stops the others
  mid-render
  ([#89](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/89)).
- Summarize no longer writes an error text into an item's description. On
  an error, or an empty model reply (`SummaryEmpty`), the summarizer handler
  throws and nothing is written to Mimir. Only video items are summarized;
  audio and text items are skipped instead of getting "not yet supported" as
  their description
  ([#89](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/89)).
- Chapterize fails the item when no chapters come back
  (`ChapterizeNoChapters`) or Mimir rejects them, instead of reporting
  success with no chapters on the item
  ([#89](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/89)).
- A failed upload to Mimir fails the Vertical Reframe item, the Reframe +
  Graphics aspect ratio and the Reframe Custom run (`ReframeCustom.UploadFailed`);
  the vertical reframe handler used to return `{status: "error"}`, which
  nothing read. A failed relation, add-to-story or metadata write, or a
  failed read of the original item, leaves the new item in place and is
  listed in that result's `warnings`. A MediaConvert job that ends CANCELED
  now fails the item instead of being polled until the run times out
  ([#89](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/89)).

## [1.2.0] - 2026-12-09

A minor release that adds Terraform as a second, optional way to deploy the
sample, next to the CDK app and built from the same sources
([#81](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/81)).
A new `EnableSagaFeeds` setting deploys without the Saga wire feeds. Saga
feed ingestion completes again
([#85](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/85)),
and every function that calls Mimir now uses the host `MimirInstance` sets
([#86](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/86)).
A rough cut on a story with many assets no longer times out gathering the
story context
([#88](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/88)).

### Upgrade steps

- **Pipeline template changed: no.** `scripts/deploy-pipeline.yaml` is the
  same in v1.1.4 and v1.2.0. Redeploy with the current pipeline stack; see
  the [short path](docs/UPGRADING.md#pipeline-template-changed-no).
- New deploy setting `EnableSagaFeeds`, default `true`. Nothing to do: with
  the default the deployment keeps the Saga wire feeds as before. Setting it
  to `false` on an existing deployment does not delete `SagaFeedsStack`
  (delete it in CloudFormation) and keeps the feed-items table.
- `MimirInstance` must now be lowercase letters, digits and hyphens (it is
  trimmed and lowercased; blank means `us`). Any other value fails the
  deploy at synth. A `us` deployment calls the same Mimir host as before.
- Terraform is new and optional. CDK stays the primary path, and nothing
  changes for a CDK deployment. To try it, see
  [terraform/README.md](terraform/README.md).

### Known issues

- The Terraform modules were deployed live once, in a test account next to
  the CDK stack, before the feeds switch, the existing-secret inputs and the
  `mimir_instance` change. Those later changes are covered by
  `terraform test` and the CDK/Terraform drift check, not by a live deploy.
  No production Terraform deployment has been made yet.
- The Terraform module has no override for a Mimir host that is not
  `<instance>.mjoll.no` (CDK reads an exported `MIMIR_API_BASE`).
- Producers see a failed rough cut's Saga note only when the stack's Saga key
  is org-scoped (unchanged from v1.1.4).

### Added

- Terraform modules (`terraform/modules/artifacts`, `terraform/modules/pipeline`),
  a standalone example, `terraform test` suites, a Terraform CI workflow and
  `scripts/tf-parity.js`, which compares a Terraform plan with the CDK templates.
  See [terraform/README.md](terraform/README.md). The module variable
  `mimir_instance` follows the same rule as `MimirInstance`
  (`lib/mimir-api-base.ts`): it sets `MIMIR_API_BASE` on the same functions
  and runtimes, the registration and the JWT issuer lookup.
- A "CDK/Terraform drift check" CI job (`scripts/tf-drift-check.sh`) that fails
  a pull request changing infrastructure in `lib/` or `terraform/modules/` but
  not both, a pull request template, and a CDK and Terraform section in
  CONTRIBUTING.md.
- Deploy setting `EnableSagaFeeds` (CDK context `enableSagaFeeds`, Terraform
  variable `enable_saga_feeds`, default `true`). `false` deploys without the
  Saga wire feeds: no `SagaFeedsStack`, feed-items table, feeds webhook
  workflow, `/webhook/item-create` and `/webhook/item-change` endpoints or
  xml-processor agent. The drift check compares this case too
  (`scripts/tf-drift-check.sh --saga-feeds-off`).
- Terraform inputs `mimir_api_key_secret_arn`, `saga_api_key_secret_arn` and
  `saga_api_url_secret_arn` reuse existing Secrets Manager secrets instead of
  creating them, and `kms_key_arns` grants `kms:Decrypt` for secrets encrypted
  with a customer managed key. The artifacts module takes `exclude_images`.

### Fixed

- A rough cut no longer fails `GatherStoryContext` with `Sandbox.Timedout`
  on a story with many assets. `<prefix>-story-context-handler` checked
  embeddings and transcripts for every asset at once, and on a story with
  160 assets (rough-cut timelines and VO audio pile up on a story) the
  128 MB function ran past its 30 s timeout. It now checks 10 assets at a
  time, with the same result, and its timeout is 120 s (CDK and Terraform).
- Saga feed ingestion now completes. The XML processor agent no longer puts
  the Step Functions task token in the model prompt and no longer asks the
  model to pass it back to the callback tool. The model did not copy the
  ~1 KB token exactly, so `SendTaskSuccess` failed with `InvalidToken` and
  the `InvokeXmlProcessorAgent` state waited out its 300 s timeout. The tool
  now takes only the mapped JSON and sends it with the real token from the
  request. If the agent finishes without calling the tool, or raises, the
  agent sends `SendTaskFailure` (`NoCallback`, `ProcessingError`) with the
  real token, and each invocation sends exactly one callback. The tool now
  takes the mapped feed as an object instead of a JSON string: Nova Pro
  often broke the escaped JSON (with HTML in it) inside a string argument,
  and the agent then failed `ModelErrorException` ("Model produced invalid
  sequence as part of ToolUse").
- Every Lambda and AgentCore runtime that calls the Mimir API now uses the
  host set by `MimirInstance` (`https://<MimirInstance>.mjoll.no`), and so
  does the registration of the custom actions and webhooks. Before, only the
  summarize, chapterize, transcribe and embeddings filter functions followed
  it; Mimir details, asset creation, metadata and title updates, chapter
  logging, the item webhooks, story context and research, clip
  classification, vertical reframe, the rough cut agent, the Mimir MCP
  server and the registration always called `us.mjoll.no`. One helper,
  `lib/mimir-api-base.ts`, sets `MIMIR_API_BASE` on all of them. A blank
  `MimirInstance` still means `us`, so a `us` deploy calls the same host as
  before. `MimirInstance` must now be lowercase letters, digits and hyphens
  (it is trimmed and lowercased first); synth fails on any other value
  instead of building a hostname from it. An exported `MIMIR_API_BASE`
  (`https://<host>`) overrides the instance for every function, as it
  already did for the token issuer lookup in `./deploy.sh`.

### Security

- The FFmpeg static build is pinned to 7.0.2 and checked against a SHA-256
  before use, in `deploy.sh` (CDK), `scripts/build-artifacts.sh` (Terraform)
  and the graphics-overlay image. Before, each build took whatever the
  upstream "latest release" URL served, with no checksum on the CDK path.
  `scripts/fetch-ffmpeg.sh` holds the pin; `FFMPEG_VERSION`, `FFMPEG_SHA256`,
  `FFMPEG_URL` and `FFMPEG_TARBALL` override it. It tries the current-release
  URL first and, on a 404 or a checksum mismatch (upstream has published a
  newer build), falls back to upstream's `old-releases` copy of the same
  version, so builds keep working after an upstream release. `FFMPEG_ARCH=arm64`
  selects the arm64 build and its own pinned SHA-256.

## [1.1.4] - 2026-12-09

A patch release that makes a story's first rough cut work and run faster.
A cut no longer fails `RoughCutNoVideo` or comes out short because its clips
were embedded in the same run
([#82](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/82)),
and those clips are embedded 10 at a time instead of 3
([#83](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/83)).
A Generate Package cut fills V1 to its length floor when B-roll runs out, a
failed rough cut leaves a Saga story note
([#80](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/80)),
and fresh builds of the Mimir MCP server start again
([#40](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/40)).

### Upgrade steps

- **Pipeline template changed: no.** `scripts/deploy-pipeline.yaml` is the
  same in v1.1.3 and v1.1.4. Redeploy with the current pipeline stack; see
  the [short path](docs/UPGRADING.md#pipeline-template-changed-no). The
  redeploy rebuilds the `mimir-mcp-server` image.
- One new optional deploy setting, `RoughCutEmbedConcurrency` (1-30,
  default 10). Nothing to do in Mimir or Saga.
- `ROUGH_CUT_FAILURE_NOTE` is now read by the `<prefix>-story-context-handler`
  Lambda, not the rough-cut agent. If you set it to `false` on the agent, set
  it on that Lambda instead.

### Known issues

- Producers see a failed rough cut's Saga note only when the stack's Saga key
  is org-scoped. With a tenant-scoped key the note is written with a bare
  `NTE-` id and does not show on the story.

### Changed

- A story's first rough cut embeds its clips faster. The
  `EnsureEmbeddings` Map runs 10 clips at once instead of 3 (new optional
  deploy setting `RoughCutEmbedConcurrency`, 1-30, default 10), and waits 35 s
  before the first status poll instead of 30 s: Bedrock reports a Nova
  embedding job `Completed` 30-32 s after it starts, so the 30 s poll just
  missed it and every clip waited 60 s. Bedrock and Lambda throttling on the
  embedding tasks is now retried with backoff instead of skipping the clip.
  Bedrock allows 30 concurrent Nova 2 Multimodal Embeddings async jobs per
  account and Region (shared with the Embed Video Content pipeline), so keep
  the setting well under 30.

### Fixed

- A story's first rough cut no longer fails `RoughCutNoVideo` or comes out
  short when its clips are embedded during that run. `GatherStoryContext`
  reads `hasEmbeddings` before `EnsureEmbeddings` runs, so the agent skipped
  the vector search for every clip embedded in the run. The Invoke Rough Cut
  Agent Lambda now marks those clips from the embedding results, a vector
  query that comes back short for clips embedded in the run is retried
  briefly, and a cut with no vector hits covers V1 from the story's own clips.
  `RoughCutNoVideo` remains for stories with no usable video.

- A Generate Package cut no longer comes out short or with a gap in V1 when
  the story's B-roll runs out
  ([#78](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/78)).
  A Package shorter than its length floor (67.5 s for the 90 s target) gets
  trailing B-roll cover up to 68 s. When the vector query returns fewer cover
  segments than the cut needs, the agent adds the story's other low-speech
  clips, then cuts unused parts of clips it already used, then repeats
  clips, before it leaves a gap. Only a story with no usable cover still
  leaves one. Cuts that the first pool can fill are laid out as before.
- The rough-cut summary length matches V1. The model's soundbite audio on A2
  no longer outlives the soundbite cap and the re-layout: A2 clips of a V1
  soundbite are dropped (that audio plays from V1) and the rest are trimmed to
  the end of V1. A2 is not part of the Cutter timeline, so a 92 s cut was
  reported as 217 s with an `audio-past-v1` warning.
- A failed rough cut now leaves a Saga story note (`/stories/{id}/notes`, as
  story research writes) titled `Rough cut failed (<type>) - run <execution
  name> [<reason>]`, with the reason and what to do next. Saga keeps the
  note's first line as its title, so that line carries the run name, and a
  retried write updates the run's note instead of adding a second one.
  Producers see the note only when the stack's Saga key is org-scoped: a
  tenant-scoped key writes notes with bare `NTE-` ids. It
  also covers timeouts and story-read failures, which the agent never saw.
  The rough-cut state machine writes it through `story-context-handler`'s
  existing Saga access, so no new permissions or secrets; a failed write
  never changes the run's result. The `roughCutStatus` write is removed,
  since Saga drops that field.
  ([#77](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/77))
- Fresh builds of the `mimir-mcp-server` image start again. Its requirements
  allowed mcp 2.x, which removed `mcp.server.fastmcp`, so the server exited
  on import. It now requires `mcp>=1.30.0,<2`: capped below 2, with the floor
  raised past the 1.x versions that have open advisories. Thanks
  @vishalhabib99
  ([#40](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/40)).

## [1.1.3] - 2026-12-09

A patch release that makes rough cuts more reliable
([#76](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/76)).
A rough cut with no usable video fails with `RoughCutNoVideo` instead of
producing a voice-over-only timeline. Every VOSOT gets a soundbite, and
soundbites are capped so a VOSOT or Package keeps to its target length.
Talking clips no longer play under the voice-over. The rough-cut and
story-research state machines now stop after 60 and 15 minutes, and the run
output describes the timeline that was built. A post-deploy smoke check,
`scripts/rough-cut-smoke.js`, grades the four rough-cut actions on a test
stack.

### Upgrade steps

- **Pipeline template changed: no.** `scripts/deploy-pipeline.yaml` is the
  same in v1.1.2 and v1.1.3. Redeploy with the current pipeline stack; see
  the [short path](docs/UPGRADING.md#pipeline-template-changed-no).
- **No new or changed parameters,** and nothing to do in Mimir or Saga. The
  deploy sets `TimeoutSeconds` on the rough-cut (3600) and story-research
  (900) state machines. The rough-cut agent's failure note is on by default;
  set `ROUGH_CUT_FAILURE_NOTE=false` on the agent to turn it off.
- To run the smoke check, copy `scripts/rough-cut-smoke.fixtures.example.json`
  to `scripts/rough-cut-smoke.fixtures.json` (git-ignored) and name
  reference executions from your own test stack.

### Known issues

- A Generate Package cut can come out short (under the 67.5 s floor for
  the 90 s target) or leave a gap in V1 when the story does not have enough
  B-roll to fill the cut. Short cuts are not padded.
  ([#78](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/78))
- Saga does not return or show the `roughCutStatus` field, so producers do
  not see the rough-cut note yet.

### Added

- On failure, the rough-cut agent writes a short note to the story's
  `roughCutStatus` field. Saga does not currently return or show that
  field, so producers do not see the note yet; showing it through Saga
  story notes is a follow-up. An example note is `Rough cut failed
  (Generate VOSOT): no soundbite was found in the story's video
  [RoughCutNoSoundbite]`. The agent writes it through the same story
  update (`PATCH /stories/{id}`) that links a finished cut. A finished cut
  writes `Rough cut ready (<type>)`
  there, so an earlier failure note does not stay. The note is fixed text
  per error and carries no ids, URLs or error details; it needs no new
  permissions. Set `ROUGH_CUT_FAILURE_NOTE=false` on the rough-cut agent to
  turn it off.
- A post-deploy smoke check for the rough cut, `scripts/rough-cut-smoke.js`.
  `run` starts Generate VO, VOSOT, AI VO and Package on fixed test stories
  (copied from reference executions listed in a git-ignored fixtures file)
  and grades each cut: video on V1, gapless V1, length near the target,
  soundbite present and share, no talking clip audible under the
  voice-over, the AI voice track, the `roughCutStatus` note, and negative
  fixtures that must fail with `RoughCutNoVideo` or `RoughCutNoSoundbite`.
  `check` grades existing runs. It calls Bedrock and Polly and writes to
  Mimir, so run it on a test stack only.

### Fixed

- A rough cut with no usable video now fails the run with
  `RoughCutNoVideo` instead of succeeding with a timeline of voice-over
  audio only. The agent checks before any model call that the story has at
  least one video asset, and checks again before it creates the timeline
  that V1 is not empty. The execution's cause names the reason.
- A VOSOT no longer comes out as a plain VO when the model places no
  soundbite. The agent places the best soundbite that Source Material
  matched (one that leaves room for the live read first, then match
  confidence, then relevance), centred between B-roll cover. When Source
  Material matched no soundbite (for example, script analysis wrote no
  soundbite section), the agent takes one from the story's own talking
  clips: the video item whose transcript best matches the story, cut to
  whole sentences, skipping the interviewer's questions. Only a story with
  no talking clip fails, with `RoughCutNoSoundbite`. Fixes
  [#27](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/27).
- The rough-cut state machine now stops after 60 minutes and the
  story-research state machine after 15. Both timeouts were set in CDK but
  never reached the deployed definitions, because CDK drops `timeout` for a
  definition passed as a string. The Transcribe and embedding poll loops
  stop after 40 polls (10 and 20 minutes) and skip that asset, as for any
  other per-asset failure.
- The rough-cut run output describes the timeline that was built, so an
  off-spec cut shows up in the execution output. `summary.clipCount` now
  counts the built clips instead of repeating the model's count, and the
  summary adds `v1DurationMs`, `targetMs`, `soundbiteCount`,
  `soundbiteShare`, `a1ClipCount` and a `warnings` list
  (`v1-not-gapless`, `v1-length-off-target`, `no-soundbite`,
  `soundbite-share-high`, `no-ai-voice`, `audio-past-v1`). The other
  summary fields are unchanged.
- Soundbites no longer run a VOSOT or Package far past its target length.
  A VOSOT keeps one soundbite of at most 10 s (the time the 20 s live read
  leaves in the 30 s target), so it stays at 30 s. In a Package,
  soundbites fill at most half of V1 and V1 stays within 25% of the 90 s
  target: the lowest-ranked soundbites (match confidence, then relevance)
  are dropped first. Soundbites are trimmed at the end of a transcript
  sentence, else a word, else a whole frame. The caps are in the profile
  config (`VOSOT_MAX_SOUNDBITE_S`, `PACKAGE_MAX_SOUNDBITE_SHARE_PCT`). VO
  and AI VO are unchanged. Fixes
  [#29](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/29);
  part of
  [#13](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/13),
  which also covers cuts that come out too short.
- A talking clip (an interview, a standup or a pre-produced package, 50 or
  more transcript words) no longer plays under the voice-over in AI VO,
  Package and VOSOT cover. The cover pool leaves talking clips out, as the
  live-read VO path already did. A story with fewer than three quiet clips
  keeps the whole pool so V1 has no gap, and any talking clip that lands in
  cover is muted. The run summary adds `coverFromTalkingClips` and a
  `cover-from-talking-clip` warning. Refs
  [#22](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/22).

## [1.1.2] - 2026-12-08

A patch release. Reframe Custom now fails the run, with a named error, when
the stitch, Mimir details, classify or upload step fails, and it waits for a
freshly generated Mimir item to be ready instead of failing straight away.
Short-form rough cuts run to the profile's target length with a nat-sound
head and tail. Dependency updates clear the `fast-xml-parser` alerts and
`minimatch` alert #51, and the custom actions guide matches the code again.

### Upgrade steps

- **Pipeline template changed: no.** `scripts/deploy-pipeline.yaml` is the
  same in v1.1.1 and v1.1.2. Redeploy with the current pipeline stack; see
  the [short path](docs/UPGRADING.md#pipeline-template-changed-no).
- **No new or changed parameters,** and nothing to do in Mimir or Saga. The
  deploy updates the Step Functions state machine roles in place: they now
  trust `states.amazonaws.com` only for state machines in the same account.
- `deploy.sh` and the pipeline run the repo's `aws-cdk` CLI (2.1149.0)
  through `npx`. If you run `cdk` from a global install instead, upgrade it
  to 2.1149.0 or later first; older CLIs cannot read the cloud assembly that
  `aws-cdk-lib` 2.278.0 writes.

### Changed

- The `aws-cdk` CLI devDependency moves to 2.1149.0. `aws-cdk-lib` 2.278.0
  writes cloud assembly schema 55, which older CLIs cannot read. If you run
  `cdk` from a global install instead of `npx cdk` in the repo, upgrade it
  to 2.1149.0 or later.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))
- With `aws-cdk-lib` 2.278.0, the Step Functions state machine roles trust
  `states.amazonaws.com` only for state machines in the same account
  (`aws:SourceAccount` and `aws:SourceArn` conditions). The roles update in
  place on the next deploy.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))
- The cdk-nag `AwsSolutions-L1` (latest Lambda runtime) suppression now
  covers every stack. `aws-cdk-lib` 2.278.0 lists Node.js 26 and Python 3.15
  as the newest runtimes; the functions stay on Node.js 24 and Python 3.14.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))
- `CUSTOM_ACTIONS_GUIDE.md` matches the code again: it lists every action
  route (the four `generate-*` Saga actions and `story-research` instead of
  `/actions/rough-cut`, and the reframe actions), describes token
  authentication for Mimir actions and the `SagaActionsApiKey` for Saga
  actions instead of an `X-API-Key` API Gateway key, names Amazon Nova Pro
  and the `<prefix>-CoreStack` stack, and adds the registration step in
  `lambda/register-mimir-integrations`. The README lists the Reframe +
  Graphics and Reframe Custom actions among the auto-registered Mimir
  integrations.
  ([#74](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/74))

### Fixed

- The graphics overlay image installs its Node.js packages with `npm ci`
  from `package-lock.json`, so builds use the locked versions.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))
- A Reframe Custom stitch that reports `ERROR` or `CANCELED` now fails the
  run with `ReframeCustom.StitchFailed`, naming the stitch job and its error.
  Before, an `ERROR` ended the run as succeeded with nothing uploaded, and a
  `CANCELED` kept polling until the run timed out.
  ([#71](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/71))
- A Reframe Custom failure in the Mimir details, classify or upload step now
  fails the run with `ReframeCustom.MimirDetailsFailed`,
  `ReframeCustom.ClassifyFailed` or `ReframeCustom.UploadFailed`, with the
  caught error in the cause. Before, these failures ended the run as
  succeeded with nothing published to Mimir.
  ([#71](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/71))
- Reframe Custom on a freshly generated Mimir item no longer fails straight
  away with "cannot find asset". The Mimir details step retries for about
  75 seconds while Mimir returns 404 or has no rendition yet
  (`MimirItemNotReady`), and uses the proxy when the high-res file is not
  there yet.
  ([#72](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/72),
  [#25](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/25))
- Short-form rough cuts (VO, VOSOT and AI VO) run to the profile's ~30-second
  target. The narrative is centered between a nat-sound B-roll head and tail
  instead of V1 ending with the voice-over. Package timelines keep their
  layout. Every rough cut now reports the built timeline length as
  `totalDurationMs` rather than the model's estimate.
  ([#73](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/73),
  [#34](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/34))

### Security

- Dependency update: `aws-cdk-lib` 2.278.0, which bundles `minimatch`
  11.0.9 (Dependabot alert #51). Replaces #61.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))
- Dependency update: `@aws-sdk/xml-builder` 3.972.43 in the root lockfile
  and all 27 Lambda lockfiles that resolved it. It no longer depends on
  `fast-xml-parser`, which clears the `fast-xml-parser` alerts (#18-#45 and
  #52-#79). Replaces #41, #42, #60, #63, #64, #65 and #66.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))
- Dependency update: `puppeteer` 25.19.0 (Chrome headless shell 158) in
  `lambda/graphics-overlay-handler`. Replaces #62.
  ([#70](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/70))

## [1.1.1] - 2026-11-30

A patch release. Reframe Custom now works on sources that are not 1920x1080,
and it fails with a clear error when a scene encode fails. The graphics
overlay renderer moves to Puppeteer 25 for security fixes and launches
`chrome-headless-shell`, so Reframe + Graphics works on cold starts. Pull
requests now run the unit tests and a credential-free `cdk synth` in CI.

### Upgrade steps

- **Pipeline template changed: no.** `scripts/deploy-pipeline.yaml` is the
  same in v1.1.0 and v1.1.1. Redeploy with the current pipeline stack; see
  the [short path](docs/UPGRADING.md#pipeline-template-changed-no).
- **No new or changed parameters,** and nothing to do in Mimir or Saga. The
  build rebuilds the graphics overlay container image (Node.js 22,
  `chrome-headless-shell`). Right after the deploy, the first overlay render
  in each new Lambda environment can take about 30 seconds longer while
  Lambda loads the new image.

### Added

- A GitHub Actions workflow runs the unit tests, `tsc` and a credential-free
  `cdk synth` on every pull request and on pushes to `main`.
  ([#57](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/57))

### Fixed

- Reframe Custom sizes its crops from the source video's real dimensions
  (read with `ffprobe`), so sources other than 1920x1080 no longer fail in
  MediaConvert. A failed or cancelled scene encode now fails the run with
  `ReframeCustom.SceneEncodeFailed`, naming the scene and the MediaConvert
  error, instead of stitching a partial video or waiting until the run times
  out.
  ([#67](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/67))
- The graphics overlay renderer launches `chrome-headless-shell` instead of
  full Chrome. With Puppeteer 25, full Chrome 158 did not start within 60
  seconds on a cold Lambda container, so Reframe + Graphics failed at
  `RenderOverlay`. The image is also about 860 MB smaller, and the log line
  for each render now includes the browser launch time.
  ([#68](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/68))

### Security

- Dependency update: `aws-cdk-lib` 2.273.0 for the patched `brace-expansion`
  it bundles in the root lockfile (Dependabot alerts #2, #5, #12 and #13).
  ([#58](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/58))
- Dependency update: `puppeteer` 25.18.1 in
  `lambda/graphics-overlay-handler`, which drops the vulnerable `extract-zip`,
  `js-yaml`, `basic-ftp`, `ip-address` and `zod` 3 (Dependabot alerts #8-#11,
  #14-#17, #46 and #47). The image now installs Node.js 22. Replaces #4 and
  #39.
  ([#59](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/59))

## [1.1.0] - 2026-11-29

Four Saga rough-cut actions (Generate VO, Generate VOSOT, Generate AI VO and
Generate Package), producer-editable overlay fields on Reframe + Graphics, an
optional metadata filter for the embeddings webhook, and a configurable Polly
voice and Lottie template name. Security fixes keep API keys out of
templates, CodeBuild and Step Functions input, require a token on the
Webhooks API, and make Mimir custom actions fail closed. Rough Cut moves off
Bedrock models that reached end of life. Two changes reject requests that
1.0.0 accepted, and the Saga action paths changed, so read the upgrade steps
before you deploy.

### Upgrade steps

- **Pipeline template changed: yes.** `scripts/deploy-pipeline.yaml` differs
  between v1.0.0 and v1.1.0. Update the pipeline stack with the new template
  before the build; see the
  [full path](docs/UPGRADING.md#pipeline-template-changed-yes). Keep the
  existing `MimirApiKey` and `SagaApiKey` values when you update the stack
  (`UsePreviousValue=true`, or "Use existing value" in the console): a blank
  key creates no secret.
  ([#31](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/31),
  [#47](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/47),
  [#52](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/52),
  [#53](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/53))
- **The SSM config is authoritative after the first build.** In 1.0.0 every
  build copied the pipeline stack's parameters into the saved config. Now
  they only seed it on the first build. On an existing deploy, set a new or
  changed parameter with `MSAI_PARAM_OVERRIDES` on `start-build` (the value
  is then saved to SSM), not by changing the stack parameter. This includes
  the new `MimirAllowedTenant` and `GraphicsTemplatePrefix` stack parameters.
  `GitBranch`, `RepoUrl`, `ProductName` and `VisibilityGroupMap` still apply
  from the stack on every build.
  ([#31](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/31))
- **New parameters.** All are optional. A parameter missing from
  `parameters.json` or the SSM config takes its default.

  | Parameter | Default | What it does |
  |---|---|---|
  | `MimirAllowedTenant` | blank | Your Mimir tenant id. Recommended: while blank, any Mimir user in your region can trigger your custom actions. ([#52](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/52)) |
  | `MimirAllowedAudience` | blank, derived by `./deploy.sh` | Token audience for custom actions. ([#52](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/52)) |
  | `GraphicsTemplatePrefix` | `graphics-overlay` | Base name of the Reframe + Graphics Lottie templates in the templates bucket. ([#53](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/53)) |
  | `PollyEngine` | `generative` | Polly engine for AI voice-over: `standard`, `neural`, `long-form` or `generative`. ([#51](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/51)) |
  | `PollyVoiceId` | `Stephen` | Polly voice for AI voice-over. ([#51](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/51)) |
  | `EnableEmbeddingsWebhook` | `true` | `false` removes the **Embed Video Content** webhook from Mimir. ([#43](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/43)) |
  | `EmbeddingsFilterField` | blank | Mimir metadata field id to filter embeddings on. Set it together with `EmbeddingsFilterValues`, or `cdk synth` fails. ([#43](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/43)) |
  | `EmbeddingsFilterValues` | blank | One value or a comma-separated list to match. ([#43](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/43)) |
  | `EmbeddingsFilterFieldKey` | blank | Optional `metadata.formData` key for the pipeline check; blank looks it up. ([#43](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/43)) |

  Changed parameters: a blank `MimirAllowedIssuer` now means "derive it at
  deploy time" instead of "accept any Cognito issuer", and the pipeline
  template's `SagaApiUrl` has no default and must be an `http(s)://` URL.
- **Mimir custom actions fail closed without an issuer.** While
  `MimirAllowedIssuer` is blank, `mimir-handler` rejects every custom action
  with `401`. `./deploy.sh` fills in `MimirAllowedIssuer` and
  `MimirAllowedAudience` from `https://<MimirInstance>.mjoll.no/api/v1` when
  they are blank, so a deploy through `./deploy.sh` or the pipeline needs no
  action. Export `MIMIR_API_BASE` if your Mimir host is not
  `<instance>.mjoll.no`. If the lookup fails, the deploy prints a warning and
  the actions return `401` until you set the issuer. A plain `cdk deploy`
  skips the lookup, so set both values yourself. Then set
  `MimirAllowedTenant`.
  ([#52](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/52))
- **Webhook calls need the `x-mimir-webhook-token` header.** Every
  `/webhook/*` route returns `401` without it and `403` with a wrong value.
  No action is needed for webhooks that point at this API: the deploy
  creates the `MimirWebhookToken` secret, and the registration custom
  resource adds the header to each of them before the API stage that
  enforces it is deployed. A webhook you create by hand between deploys
  needs the header too, or a redeploy.
  ([#44](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/44),
  [#50](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/50))
- **Repoint the Saga custom actions.** `/actions/rough-cut` is gone. Point
  your Saga custom actions at `/actions/generate-vo`,
  `/actions/generate-vosot`, `/actions/generate-ai-vo` and
  `/actions/generate-package` (the `GenerateVoEndpoint`,
  `GenerateVosotEndpoint`, `GenerateAiVoEndpoint` and
  `GeneratePackageEndpoint` outputs of `<prefix>-CoreStack`), with the same
  `?apiKey=<key>` query parameter.
  ([#6](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/6))
- **API keys live only in Secrets Manager; rotate them after the upgrade.**
  The stacks create the API key secrets without a value, and `./deploy.sh`
  writes the values from `parameters.json` with `PutSecretValue`
  (`scripts/sync-api-key-secrets.js`). The deploying identity needs
  `secretsmanager:GetSecretValue` and `secretsmanager:PutSecretValue` on
  them. The secrets are now retained when a stack is deleted. Keys are no
  longer in templates, the CodeBuild project definition or Step Functions
  execution input, but templates, CDK assets, build records and execution
  history from earlier deploys still hold the old values. Rotate the Mimir
  and Saga API keys once 1.1.0 is deployed.
  ([#45](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/45),
  [#46](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/46),
  [#47](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/47))
- **Rough Cut uses Claude Sonnet 4.6.** `AGENT_MODEL_ID` changes from
  `us.anthropic.claude-sonnet-4-20250514-v1:0` to
  `us.anthropic.claude-sonnet-4-6`, and the fallback from
  `us.amazon.nova-premier-v1:0` to `us.amazon.nova-pro-v1:0`. Make sure the
  account can invoke Claude Sonnet 4.6 in Amazon Bedrock; if it can't, the
  agent falls back to Nova Pro. The deploy rebuilds the AgentCore runtime
  image.
  ([#48](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/48))
- **AI voice-over sounds different and costs more.** The default changes
  from Polly neural `Matthew` to generative `Stephen` (about $30 against $16
  per 1M characters). To keep the 1.0.0 voice, set `PollyVoiceId=Matthew`
  and `PollyEngine=neural`.
  ([#51](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/51))
- **Custom Lottie templates.** Don't upload your own templates over the
  `templates/graphics-overlay-*` keys: a deploy that changes
  `graphics/templates/` overwrites them. Upload them under your own name,
  for example `templates/my-station-1080x1920-9x16.json` and the 1x1 and 4x5
  files, and set `GraphicsTemplatePrefix=my-station`.
  ([#53](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/53))
- **MCP Gateway connectors.** The `GatewayMcpEndpoint` output is removed.
  Use `GatewayUrl`, which already ends in `/mcp`; `scripts/get-mcp-config.sh`
  prints it.
  ([#28](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/28))

### Added

- **Generate VO**, **Generate VOSOT** and **Generate AI VO** rough-cut
  workflows, with per-section B-roll alignment and a script written to a new
  Saga linear instance, plus customer-agnostic graphics reference templates,
  authoring docs and After Effects scripts.
  ([#3](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/3))
- **Generate Package** Saga action for the full rough cut (script, B-roll,
  SOT and AI voice).
  ([#6](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/6))
- Generate VOSOT writes two linear instances, `<story> - VOSOT VO` and
  `<story> - VOSOT SOT`, so the anchor can start the SOT on their own timing.
  ([#8](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/8))
- B-roll guardrails: no sub-minimum flash-frame shots, no same-source jump
  cuts, and rotation across source clips.
  ([#11](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/11))
- Producer-editable **Title**, **Summary**, **GFX** and **Add Text on Scr**
  fields on the Reframe + Graphics Mimir custom action. A blank field keeps
  the AI-generated value.
  ([#38](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/38))
- Optional metadata filter for the embeddings webhook (one Mimir webhook per
  value, plus a fail-open check in the pipeline), and
  `EnableEmbeddingsWebhook`.
  ([#43](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/43))
- `PollyEngine` and `PollyVoiceId` parameters. A `PollyEngine` other than
  `standard`, `neural`, `long-form` or `generative` fails `cdk synth`.
  ([#51](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/51))
- `GraphicsTemplatePrefix` parameter, and a test that every overlay
  category has a dropdown index and a colour, and a seamless ticker loop in
  each template with per-category sidebars.
  ([#53](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/53))
- Post-deploy smoke test in the pipeline: the build fails when `SagaApiUrl`
  doesn't return JSON.
  ([#31](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/31))
- MCP Gateway: a `CognitoScope` output, connector settings in SSM under
  `/fonn-custom-actions/mcp-gateway/`, and a live `tools/list` check in
  `scripts/get-mcp-config.sh` (skip it with `--no-verify`).
  ([#28](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/28))

### Changed

- Saga actions are `generate-vo`, `generate-vosot`, `generate-ai-vo` and
  `generate-package`; `/actions/rough-cut` is removed.
  ([#6](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/6))
- Re-running an action updates its own linear instance, matched by title,
  instead of the first unassigned one.
  ([#7](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/7))
- Linear instances hold the script only; the media deliverable is the
  Cutter sequence.
  ([#8](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/8))
- The agent trusts a reporter script only when exactly one substantive
  linear instance exists, and never uses `story.content` as the script;
  otherwise it writes the script from the story context. Short-form scripts
  target the profile's duration, and Generate Package targets about 1:30.
  ([#9](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/9),
  [#33](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/33))
- Natural sound plays at 10% instead of 20%.
  ([#5](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/5))
- Reframe + Graphics burns in captions only when the producer ticks **Add
  Text on Scr**. Before, every item with a Mimir WebVTT got captions.
  ([#38](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/38))
- The pipeline's SSM config is authoritative after the first build, and
  `SagaApiUrl` has no default.
  ([#31](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/31))
- Rough Cut uses Claude Sonnet 4.6, falling back to Amazon Nova Pro.
  ([#48](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/48))
- AI voice-over defaults to Polly generative `Stephen`.
  ([#51](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/51))
- README: a one-line `curl` command launches the pipeline stack without a
  clone.
  ([2a026fb](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/commit/2a026fb))

### Fixed

- Reframe + Graphics completes for items without captions instead of
  failing with `States.Runtime`.
  ([#3](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/3))
- AI voice-over no longer reads newsroom cues such as "PKG VO" aloud.
  ([#5](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/5))
- A thin placeholder instance or a script the agent wrote earlier is no
  longer used as the input script.
  ([#9](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/9))
- `cdk synth` fails when the FFmpeg layer binaries are missing, so an empty
  layer is never published. Run `./deploy.sh`, which downloads them, before
  a plain `cdk deploy`.
  ([#10](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/10))
- The MCP Gateway stack no longer outputs an endpoint ending in `/mcp/mcp`,
  and `scripts/get-mcp-config.sh` finds the prefixed stack name.
  ([#28](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/28))
- No single black frames between adjacent clips: Cutter boundaries snap to
  29.97 fps frames, and source durations come from the item's technical
  metadata instead of a 60-second default.
  ([#30](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/30),
  [#14](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/14))
- Builds no longer overwrite operator fixes to the saved config, and new
  stacks no longer default `SagaApiUrl` to the Mimir web URL.
  ([#31](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/31))
- AI VO scripts name the station at most once, at the sign-off.
  ([#33](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/33),
  [#21](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/issues/21))
- Reframe outputs are tagged `content_type = 02_social_post` (Social Post)
  instead of inheriting the source's value.
  ([#36](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/36),
  [#37](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/37))
- Rough Cut no longer fails at Script Analysis with `ResourceNotFoundException`
  because its model reached end of life.
  ([#48](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/48))
- The Reframe Custom fallback to Reframe + Graphics passes `userMetadata`
  again, and `mimir-handler` returns `400` for a malformed request body
  instead of crashing.
  ([#49](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/49))
- Rough Cut runs are reliable: one bad asset no longer drops a step for
  every asset, the transcript merge moves out of JSONata, model output is
  normalised and retried once, and the agent always calls back to Saga on
  failure.
  ([#50](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/50))
- Docs: the README Saga Custom Actions section lists the current
  `Generate*Endpoint` and `StoryResearchEndpoint` outputs and
  `/actions/generate-*` paths instead of the removed `RoughCutEndpoint` and
  `/actions/rough-cut`, and the Embeddings Filter example uses neutral
  placeholder values.
  ([#54](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/54))

### Security

- Mimir custom actions fail closed without an issuer, check the token
  audience, and can be pinned to your tenant with `MimirAllowedTenant`. User
  tokens are no longer logged.
  ([#52](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/52))
- The Mimir Webhooks API requires the `x-mimir-webhook-token` header,
  checked in constant time by a Lambda authorizer. CORS is removed and the
  stage is throttled to 50 requests per second, burst 100.
  ([#44](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/44),
  [#50](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/50))
- The Mimir API key and the user's ID token are no longer in Step Functions
  execution input, and `mimir-handler` redacts the token and the
  `Authorization` header in its request log.
  ([#45](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/45))
- API key values are no longer in the CoreStack or SagaFeedsStack
  templates.
  ([#46](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/46))
- The pipeline passes API keys to CodeBuild as `SECRETS_MANAGER` variables
  instead of `PLAINTEXT` values in the project definition.
  ([#47](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/47))
- Dependency updates: `aws-cdk-lib` 2.262.0 for the patched
  `brace-expansion`
  ([4ce1e13](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/commit/4ce1e13)),
  `ip-address` 10.4.0
  ([#1](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/1))
  and `js-yaml` 4.3.1
  ([#2](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/pull/2))
  in `lambda/graphics-overlay-handler`.

## [1.0.0] - 2026-07-23

First public release.

[Unreleased]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.4.1...v1.5.0
[1.4.1]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.3.4...v1.4.0
[1.3.4]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.1.4...v1.2.0
[1.1.4]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/releases/tag/v1.0.0
