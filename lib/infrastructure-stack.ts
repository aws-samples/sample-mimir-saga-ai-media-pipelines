import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as stepfunctions from 'aws-cdk-lib/aws-stepfunctions';
import * as stepfunctionsTasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3vectors from 'aws-cdk-lib/aws-s3vectors';
import { Construct } from 'constructs';
import * as path from 'path';
import { apiSecret, grantSecretRead } from './constructs/api-secrets';
import { resolveGraphicsTemplatePrefix } from './graphics-template-prefix';
import { stateMachineDefinition } from './state-machine-definition';
import { mimirApiBase as resolveMimirApiBase } from './mimir-api-base';
import { addStateMachineFailureAlarm, createAlarmTopic } from './state-machine-alarms';
import { createInferenceProfiles, jobTagEnvironment } from './cost-allocation';
import { resolveVideoModelId } from './video-model';
import { resolveHeadlineModelId } from './headline-model';
import { ssmRoot } from './naming';
import { resolveSourceMediaBucketArns, sourceMediaBucketPatterns } from './source-media-buckets';

export interface InfrastructureStackProps extends cdk.StackProps {
  // Product display name, e.g. "Mimir Saga AI"
  productName: string;
  // Product acronym used to prefix resource names, e.g. "MSAI"
  acronym: string;
}

// Staging bucket prefixes that hold staged video copies (the media itself, not
// derived data): Embed and Rough Cut (videos/), the Summarize and Chapterize
// Bedrock copies, the Reframe input, and Reframe Custom's source copy, CMAF
// segments and keyframes, and the MP4 windows flattened from live recordings
// (live-flat/). transcripts/, embeddings/ and the rest keep 7 days.
export const STAGED_MEDIA_PREFIXES = ['videos/', 'summarizer/', 'chapterize/', 'vertical-reframe/', 'reframe-custom/', 'live-flat/'];

export class InfrastructureStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: InfrastructureStackProps) {
    super(scope, id, props);

    // Resource naming prefix derived from the product acronym (e.g. "msai")
    const resourcePrefix = props.acronym.toLowerCase();

    // Tagged Bedrock application inference profiles, one per workflow and
    // model (cost-allocation/workflows.json). The Lambdas that call Bedrock get
    // them in BEDROCK_INFERENCE_PROFILES (applied below, after the Lambdas);
    // with enableBedrockInferenceProfiles=false there are none and they call
    // the model ids as before.
    const inferenceProfiles = createInferenceProfiles(this, resourcePrefix, 'lambda', '');

    // Read configuration from CDK context (populated from parameters.json in bin/).
    // MimirApiKey, SagaApiKey and SagaApiUrl are deliberately not read here:
    // they go straight from parameters.json into Secrets Manager.
    // One Mimir API base URL for every function that calls Mimir (validated;
    // https://us.mjoll.no when MimirInstance is blank). See lib/mimir-api-base.ts.
    const mimirApiBase = resolveMimirApiBase(this.node.tryGetContext('mimirInstance'), process.env.MIMIR_API_BASE);
    const summaryFieldName = this.node.tryGetContext('summaryFieldName') || 'description';
    // Mimir metadata field IDs are unique per tenant (GET /api/v1/mdfs/default).
    // Blank content type field: no clip classification and no social-post tag
    // on Reframe outputs. Blank clip type field: no clip classification.
    const mimirContentTypeFieldId = String(this.node.tryGetContext('mimirContentTypeFieldId') ?? '').trim();
    const mimirClipTypeFieldId = String(this.node.tryGetContext('mimirClipTypeFieldId') ?? '').trim();
    const mimirRawContentTypeValue = String(this.node.tryGetContext('mimirRawContentTypeValue') ?? '').trim() || 'raw';
    const mimirSocialPostContentTypeValue = String(this.node.tryGetContext('mimirSocialPostContentTypeValue') ?? '').trim() || '02_social_post';
    // Required for Mimir custom actions: the Cognito issuer of your Mimir
    // tenant. mimir-handler rejects every request (401) while it is blank,
    // because any AWS account can mint valid tokens from its own Cognito pool.
    const mimirAllowedIssuer = String(this.node.tryGetContext('mimirAllowedIssuer') || '').trim();
    if (!mimirAllowedIssuer) {
      cdk.Annotations.of(this).addWarningV2('msai:mimirAllowedIssuerUnset',
        'MimirAllowedIssuer is not set: every Mimir custom action (Summarize, Chapterize, Reframe...) will be rejected with 401 until it is set. ./deploy.sh derives it from https://<MimirInstance>.mjoll.no/api/v1; when deploying another way, set it to clientConfig.cognitoEndpoint from that URL and redeploy. See README "Mimir custom action authentication".');
    } else if (!/^https:\/\/cognito-idp\.[a-z0-9-]+\.amazonaws\.com\/[A-Za-z0-9_-]+$/.test(mimirAllowedIssuer)) {
      throw new Error(`MimirAllowedIssuer must look like https://cognito-idp.<region>.amazonaws.com/<userPoolId>, got ${JSON.stringify(mimirAllowedIssuer)}`);
    }
    // Optional: comma-separated Mimir app client IDs to pin the token audience.
    const mimirAllowedAudience = String(this.node.tryGetContext('mimirAllowedAudience') || '').trim();
    // Recommended: your Mimir tenant id. The regional Mimir user pool and app
    // client are shared by every tenant in the region, so without this any
    // Mimir user in the region can trigger these custom actions.
    const mimirAllowedTenant = String(this.node.tryGetContext('mimirAllowedTenant') || '').trim();
    if (!mimirAllowedTenant) {
      cdk.Annotations.of(this).addWarningV2('msai:mimirAllowedTenantUnset',
        'MimirAllowedTenant is not set: any Mimir user in your Mimir region (not just your tenant) can trigger these custom actions. Set it to your Mimir tenant id (the mimir-handler log prints it after one action). See README "Mimir custom action authentication".');
    }
    // When true, the Summarize action runs AWS Transcribe on items that lack a
    // Mimir transcript, publishes the transcript back to Mimir, and uses it in
    // the summary. Set to 'false' to keep summaries visual-only (avoids
    // Transcribe cost). Default: true.
    const enableTranscribeFallback = String(this.node.tryGetContext('enableTranscribeFallback') ?? 'true') !== 'false';
    // The Bedrock model for the calls that send video or images: Summarize,
    // Chapterize and the Reframe Custom scene analysis (lib/video-model.ts).
    // Story research and graphics classification send text only and stay on
    // Nova Pro. Default us.amazon.nova-pro-v1:0.
    const videoModelId = resolveVideoModelId(this.node.tryGetContext('videoModelId'));
    // The Bedrock model that writes the Reframe + Graphics overlay lines
    // (classify-category-handler; lib/headline-model.ts). Default Nova Pro.
    const headlineModelId = resolveHeadlineModelId(this.node.tryGetContext('headlineModelId'));
    // How many clips the rough cut embeds at once when a story has clips with
    // no embeddings (EnsureEmbeddings Map). Each clip holds one Nova 2
    // Multimodal Embeddings async job for about 31 s. Bedrock allows 30
    // concurrent async jobs per model per account and Region (quota
    // L-44704E61, not adjustable), shared with the EmbedVideoContent state
    // machine and any other rough cut running at the same time. Default 10
    // leaves 20 for those. Integer 1-30.
    const roughCutEmbedConcurrencyRaw = String(this.node.tryGetContext('roughCutEmbedConcurrency') ?? '').trim();
    const roughCutEmbedConcurrency = roughCutEmbedConcurrencyRaw === '' ? 10 : Number(roughCutEmbedConcurrencyRaw);
    if (!Number.isInteger(roughCutEmbedConcurrency) || roughCutEmbedConcurrency < 1 || roughCutEmbedConcurrency > 30) {
      throw new Error(`RoughCutEmbedConcurrency ${JSON.stringify(roughCutEmbedConcurrencyRaw)} must be an integer from 1 to 30 (Bedrock allows 30 concurrent Nova 2 Multimodal Embeddings async jobs per account and Region).`);
    }
    // Days a staged media copy is kept: reframe outputs in the reframed-videos
    // bucket (current and noncurrent versions; Mimir holds its own copy after
    // the upload) and the staged video copies in the staging bucket
    // (STAGED_MEDIA_PREFIXES). Transcripts, embeddings and other derived data
    // keep the staging bucket's 7-day rule. Integer >= 1, default 3.
    const stagedMediaRetentionDaysRaw = String(this.node.tryGetContext('stagedMediaRetentionDays') ?? '').trim();
    const stagedMediaRetentionDays = stagedMediaRetentionDaysRaw === '' ? 3 : Number(stagedMediaRetentionDaysRaw);
    if (!Number.isInteger(stagedMediaRetentionDays) || stagedMediaRetentionDays < 1) {
      throw new Error(`StagedMediaRetentionDays ${JSON.stringify(stagedMediaRetentionDaysRaw)} must be a whole number of days, 1 or more.`);
    }
    // Optional: only embed items whose Mimir metadata field `embeddingsFilterField`
    // equals one of `embeddingsFilterValues` (comma-separated, exact,
    // case-sensitive). Both unset = embed every video item.
    const embeddingsFilterField = String(this.node.tryGetContext('embeddingsFilterField') ?? '').trim();
    const embeddingsFilterValues = [...new Set(String(this.node.tryGetContext('embeddingsFilterValues') ?? '')
      .split(',').map((v) => v.trim()).filter((v) => v !== ''))];
    if (embeddingsFilterField && embeddingsFilterValues.length === 0) {
      throw new Error('EmbeddingsFilterField is set but EmbeddingsFilterValues is empty. Set both (values comma-separated) or clear both to embed every video item.');
    }
    if (!embeddingsFilterField && embeddingsFilterValues.length > 0) {
      throw new Error('EmbeddingsFilterValues is set but EmbeddingsFilterField is empty. Set both or clear both to embed every video item.');
    }
    const embeddingsFilter = embeddingsFilterField
      ? { field: embeddingsFilterField, values: embeddingsFilterValues }
      : undefined;
    // Optional explicit metadata.formData key for the defensive check (e.g. the
    // field UUID). Blank = the handler resolves it from the Mimir MDFs. The
    // webhook condition always uses embeddingsFilterField (the fieldId).
    const embeddingsFilterFieldKey = embeddingsFilter
      ? String(this.node.tryGetContext('embeddingsFilterFieldKey') ?? '').trim()
      : '';
    // 'false' = register no embed webhook in Mimir (removes an existing one).
    // The embedding state machine stays deployed for scripts and Rough Cut.
    const enableEmbeddingsWebhook = String(this.node.tryGetContext('enableEmbeddingsWebhook') ?? 'true') !== 'false';
    // 'false' = no Saga wire feeds resources here: the feed-items table and its
    // SSM parameter, the feeds webhook workflow and the /webhook/item-create and
    // /webhook/item-change endpoints with their Lambdas (bin/app.ts also skips
    // SagaFeedsStack). For accounts that run feeds separately.
    const enableSagaFeeds = String(this.node.tryGetContext('enableSagaFeeds') ?? 'true') !== 'false';
    // 'false' = the account already has the API Gateway CloudWatch Logs role
    // (an account-wide setting); the REST APIs create no AWS::ApiGateway::Account.
    const manageAccountSettings = String(this.node.tryGetContext('manageAccountSettings') ?? 'true') !== 'false';
    // Base name of the Reframe + Graphics Lottie templates in the templates
    // bucket (`templates/<prefix>-<w>x<h>-<aspect>.json`). Default
    // 'graphics-overlay' is the reference template the bucket deployment
    // uploads; give a customer template its own prefix. Throws on a bad value.
    const graphicsTemplatePrefix = resolveGraphicsTemplatePrefix(this.node.tryGetContext('graphicsTemplatePrefix'));
    // Optional: customer media buckets (comma-separated bucket ARNs, IAM
    // wildcards allowed) that Summarize, Chapterize, Embed and Rough Cut may
    // read the Mimir proxy (first) or the original from in place, and that
    // Reframe, Reframe + Graphics and Reframe Custom read the rendition they
    // render from in place (grantSourceMediaRead and MediaConvertRole list the
    // roles).
    // Blank = no grant. Throws on a bad value.
    const sourceMediaBucketArns = resolveSourceMediaBucketArns(this.node.tryGetContext('sourceMediaBucketArns'));
    const sourceMediaBuckets = JSON.stringify(sourceMediaBucketPatterns(sourceMediaBucketArns));

    // S3 bucket for processed video outputs
    // Holds only reframe outputs and their intermediates (smart-crop,
    // composited, overlays, captions, Reframe Custom scenes and final). Mimir
    // keeps the uploaded copy, so these expire after StagedMediaRetentionDays;
    // the bucket is versioned, so noncurrent versions expire too.
    const outputBucket = new s3.Bucket(this, 'ReframedVideoBucket', {
      bucketName: `${resourcePrefix}-reframed-videos-${this.account}-${this.region}`,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      versioned: true,
      enforceSSL: true,
      lifecycleRules: [{
        id: 'expire-staged-reframe-outputs',
        expiration: cdk.Duration.days(stagedMediaRetentionDays),
        noncurrentVersionExpiration: cdk.Duration.days(stagedMediaRetentionDays),
      }],
    });


    // Mimir and Saga API secrets. Their values are NOT in this template:
    // deploy.sh writes them from parameters.json after deploying this stack
    // (scripts/sync-api-key-secrets.js). See lib/constructs/value-less-secret.ts.
    // With MimirApiKeySecretArn / SagaApiKeySecretArn / SagaApiUrlSecretArn set,
    // the existing secret is imported instead and nothing writes to it
    // (lib/constructs/api-secrets.ts).
    const mimirApiKeySecret = apiSecret(this, 'MimirApiKey', 'API key for calling Mimir API', 'mimirApiKeySecretArn');
    const sagaApiKeySecret = apiSecret(this, 'SagaApiKey', 'API key for calling Saga API', 'sagaApiKeySecretArn');
    const sagaApiUrlSecret = apiSecret(this, 'SagaApiUrl', 'Base URL for Saga API', 'sagaApiUrlSecretArn');

    // Auto-generated key that Saga sends as the `x-api-key` header when triggering
    // story actions. After deploy, retrieve this value from Secrets Manager and set
    // it in Saga's "Configure Auth" dialog (Auth type: API key) when creating each
    // Saga custom action. See the deployment guide.
    const sagaActionsApiKeySecret = new secretsmanager.Secret(this, 'SagaActionsApiKey', {
      description: 'Shared x-api-key for authenticating Saga story action requests. Set this value in Saga Configure Auth.',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({}),
        generateStringKey: 'apiKey',
        excludePunctuation: true,
        passwordLength: 32,
      },
    });

    // Lambda function for getting Mimir item details
    const mimirDetailsHandler = new lambda.Function(this, 'MimirDetailsHandler', {
      functionName: `${resourcePrefix}-mimir-details-handler-infra`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-details-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
      },
    });

    // Lambda function for Mimir asset creation
    const mimirAssetHandler = new lambda.Function(this, 'MimirAssetHandler', {
      functionName: `${resourcePrefix}-mimir-asset-handler-infra`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-asset-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        OUTPUT_BUCKET_NAME: outputBucket.bucketName,
        // Optional JSON map of content provider -> Mimir visibility group id,
        // e.g. {"ABC":"mytenant:GROUP-ABC","*":"mytenant:GROUP-DEFAULT"}.
        // When empty, created items use the tenant's default visibility.
        VISIBILITY_GROUP_MAP: this.node.tryGetContext('visibilityGroupMap') || '',
      },
    });

    // Video Staging Bucket (shared across summarizer, embeddings, transcription)
    const videoStagingBucket = new s3.Bucket(this, 'VideoEmbeddingStagingBucket', {
      bucketName: `${resourcePrefix}-video-embedding-staging-${this.account}-${this.region}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      enforceSSL: true,
      // Transient staging: staged video copies and embedding intermediates are
      // large and short-lived, so expire everything here after 7 days. Durable
      // derived metadata (e.g. camera-stability maps) must NOT live here — it
      // goes in the mediaAnalysisBucket below.
      // Staged video copies (STAGED_MEDIA_PREFIXES) expire sooner, after
      // StagedMediaRetentionDays; S3 honours the shorter of two overlapping
      // expirations, so they never outlive the 7 days either.
      lifecycleRules: [{
        expiration: cdk.Duration.days(7),
      }, ...STAGED_MEDIA_PREFIXES.map((prefix) => ({
        id: `expire-staged-media-${prefix.replace(/\/$/, '')}`,
        prefix,
        expiration: cdk.Duration.days(stagedMediaRetentionDays),
      }))],
    });

    // Durable derived-metadata bucket. Analysis outputs like camera-stability
    // maps are small but must persist for the life of the clip — the rough cut
    // agent reads them at generation time to keep shaky footage out of B-roll.
    // They intentionally do NOT live in the transient staging bucket (7-day
    // expiry), which may also be barely used in customer-account deployments
    // that read source video directly from S3. Layout mirrors the Mimir item
    // id: stability/{itemId}/segments.json.
    const mediaAnalysisBucket = new s3.Bucket(this, 'MediaAnalysisBucket', {
      bucketName: `${resourcePrefix}-media-analysis-${this.account}-${this.region}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      enforceSSL: true,
    });

    // Lambda function for Bedrock summarization
    const summarizerHandler = new lambda.Function(this, 'SummarizerHandler', {
      functionName: `${resourcePrefix}-summarizer-handler-infra`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/summarizer-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 10240,
      ephemeralStorageSize: cdk.Size.mebibytes(10240),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        SUMMARIZER_MODEL_ID: videoModelId,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
      },
    });

    // Lambda function for updating Mimir with summary
    const mimirUpdateHandler = new lambda.Function(this, 'MimirUpdateHandler', {
      functionName: `${resourcePrefix}-mimir-update-handler-infra`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-update-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        SUMMARY_FIELD_NAME: summaryFieldName,
      },
    });

    // Lambda function for chapterizing content
    const chapterizeHandler = new lambda.Function(this, 'ChapterizeHandler', {
      functionName: `${resourcePrefix}-chapterize-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/chapterize-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 10240,
      ephemeralStorageSize: cdk.Size.mebibytes(10240),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        CHAPTERIZE_MODEL_ID: videoModelId,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
      },
    });

    // Fixed role names (the Terraform module's names), so a customer can name
    // these roles in their media bucket policies. A name change replaces the
    // role on update.
    const grantSourceMediaRead = (fn: lambda.Function, roleName: string) => {
      (fn.role!.node.defaultChild as iam.CfnRole).roleName = roleName;
      // Read the proxy or original in place: s3:GetObject on objects only (no list, no write).
      if (sourceMediaBucketArns.length > 0) {
        fn.addToRolePolicy(new iam.PolicyStatement({
          actions: ['s3:GetObject'],
          resources: sourceMediaBucketArns.map((arn) => `${arn}/*`),
        }));
      }
    };
    grantSourceMediaRead(summarizerHandler, `${resourcePrefix}-summarizer-handler-infra`);
    grantSourceMediaRead(chapterizeHandler, `${resourcePrefix}-chapterize-handler`);

    // Lambda function for updating Mimir with chapters
    const mimirLoggingHandler = new lambda.Function(this, 'MimirLoggingHandler', {
      functionName: `${resourcePrefix}-mimir-logging-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-logging-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
      },
    });

    // Grant Lambda permissions
    mimirDetailsHandler.grantInvoke(new iam.ServicePrincipal('states.amazonaws.com'));
    summarizerHandler.grantInvoke(new iam.ServicePrincipal('states.amazonaws.com'));
    mimirUpdateHandler.grantInvoke(new iam.ServicePrincipal('states.amazonaws.com'));
    chapterizeHandler.grantInvoke(new iam.ServicePrincipal('states.amazonaws.com'));
    mimirLoggingHandler.grantInvoke(new iam.ServicePrincipal('states.amazonaws.com'));
    
    grantSecretRead(mimirApiKeySecret, mimirDetailsHandler);
    grantSecretRead(mimirApiKeySecret, mimirAssetHandler);
    grantSecretRead(mimirApiKeySecret, summarizerHandler);
    videoStagingBucket.grantReadWrite(summarizerHandler);
    grantSecretRead(mimirApiKeySecret, mimirUpdateHandler);
    grantSecretRead(mimirApiKeySecret, chapterizeHandler);
    videoStagingBucket.grantReadWrite(chapterizeHandler);
    grantSecretRead(mimirApiKeySecret, mimirLoggingHandler);
    outputBucket.grantRead(mimirAssetHandler);

    // Grant Bedrock permissions to summarizer and chapterize
    summarizerHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: ['*'],
    }));

    chapterizeHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: ['*'],
    }));

    // Video staging + Transcribe Lambdas — declared before the Summarizer state
    // machine so they can be referenced by the transcribe-fallback branch. They
    // are also used later by the rough cut and embedding state machines.
    const videoToS3Handler = new lambda.Function(this, 'VideoToS3Handler', {
      functionName: `${resourcePrefix}-video-to-s3-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/video-to-s3-handler'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 1024,
      environment: {
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
      },
    });

    // Transcribe Handler Lambda for transcript generation pipeline
    const transcribeHandler = new lambda.Function(this, 'TranscribeHandler', {
      functionName: `${resourcePrefix}-transcribe-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/transcribe-handler'),
      timeout: cdk.Duration.seconds(60),
      memorySize: 256,
      environment: {
        // Tags for the Transcribe jobs it starts (cost allocation).
        ...jobTagEnvironment(this, 'shared'),
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
      },
    });
    // HeadObject on the proxy or original (video-to-s3); Amazon Transcribe reads the
    // media with the caller's permissions (transcribe-handler).
    grantSourceMediaRead(videoToS3Handler, `${resourcePrefix}-video-to-s3-handler`);
    grantSourceMediaRead(transcribeHandler, `${resourcePrefix}-transcribe-handler`);

    // Transcribe handler IAM permissions
    videoStagingBucket.grantReadWrite(transcribeHandler);
    videoStagingBucket.grantWrite(videoToS3Handler);
    grantSecretRead(mimirApiKeySecret, videoToS3Handler);

    transcribeHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'transcribe:StartTranscriptionJob',
        'transcribe:GetTranscriptionJob',
        'transcribe:DeleteTranscriptionJob',
        // StartTranscriptionJob with Tags (cost allocation) also authorizes this.
        'transcribe:TagResource',
      ],
      resources: ['*'],
    }));

    grantSecretRead(mimirApiKeySecret, transcribeHandler);

    // Transcribe service role — allows Amazon Transcribe to read/write the staging bucket
    const transcribeServiceRole = new iam.Role(this, 'TranscribeServiceRole', {
      assumedBy: new iam.ServicePrincipal('transcribe.amazonaws.com'),
    });
    videoStagingBucket.grantRead(transcribeServiceRole);
    videoStagingBucket.grantWrite(transcribeServiceRole);

    // FFmpeg Lambda layer — provides /opt/bin/ffmpeg and /opt/bin/ffprobe
    // Binaries are in layers/ffmpeg/bin/ (gitignored, download separately).
    // Used by the live-flatten handler (below), the stability-analysis handler
    // and the reframe-custom CMAF/keyframe/tile handlers (later in this stack).
    //
    // GUARD: fail synth LOUDLY if the binaries are missing. A prior incident
    // shipped an empty (674-byte) layer built from just the .gitignore/README,
    // which made ffprobe/ffmpeg ENOENT at runtime and silently disabled camera
    // stability analysis. Never publish an empty FFmpeg layer again — run
    // deploy.sh (which downloads the static build) before `cdk deploy`.
    for (const bin of ['ffmpeg', 'ffprobe']) {
      const binPath = path.join('layers', 'ffmpeg', 'bin', bin);
      if (!require('fs').existsSync(binPath)) {
        throw new Error(
          `FFmpeg layer binary missing: ${binPath}. The FFmpeg static build is ` +
          `not vendored in git — run ./deploy.sh (or the download steps in it) to ` +
          `populate layers/ffmpeg/bin/ before deploying, so the stability-analysis ` +
          `handler and CMAF/keyframe/tile handlers get working ffmpeg/ffprobe.`
        );
      }
    }
    const ffmpegLayer = new lambda.LayerVersion(this, 'FfmpegLayer', {
      layerVersionName: 'ffmpeg-static',
      code: lambda.Code.fromAsset('layers/ffmpeg'),
      compatibleRuntimes: [lambda.Runtime.NODEJS_24_X],
      description: 'Static FFmpeg build for CMAF conversion and keyframe extraction',
    });

    // Live flatten: joins the MPEG-TS segments of a segmented live recording
    // (no proxy or highRes) into 15-minute MP4 windows with ffmpeg -c copy,
    // for Summarize and Chapterize (state machine live branch). Reads segments
    // from the SourceMediaBucketArns buckets (GetObject only, no list) and
    // writes only under live-flat/ in staging.
    const liveFlattenHandler = new lambda.Function(this, 'LiveFlattenHandler', {
      functionName: `${resourcePrefix}-live-flatten-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/live-flatten-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 2048,
      ephemeralStorageSize: cdk.Size.mebibytes(4096),
      layers: [ffmpegLayer],
      environment: {
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
        FFMPEG_PATH: '/opt/bin/ffmpeg',
      },
    });
    grantSourceMediaRead(liveFlattenHandler, `${resourcePrefix}-live-flatten-handler`);
    // HeadObject (cache check) and PutObject on its own prefix only.
    liveFlattenHandler.addToRolePolicy(new iam.PolicyStatement({
      actions: ['s3:GetObject', 's3:PutObject'],
      resources: [videoStagingBucket.arnForObjects('live-flat/*')],
    }));

    // Summarize state machine
    // Definition: state-machines/summarize-content*.asl.json (shared with the Terraform module).

    const processSummarizerStateMachine = new stepfunctions.StateMachine(this, 'ProcessSummarizerStateMachine', {
      stateMachineName: `${resourcePrefix}-summarize-content`,
      definitionBody: stateMachineDefinition(enableTranscribeFallback ? 'summarize-content' : 'summarize-content.no-transcribe-fallback'),
      definitionSubstitutions: {
        LiveFlattenHandlerArn: liveFlattenHandler.functionArn,
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        MimirUpdateHandlerArn: mimirUpdateHandler.functionArn,
        Partition: cdk.Aws.PARTITION,
        SummarizerHandlerArn: summarizerHandler.functionArn,
        ...(enableTranscribeFallback ? {
          TranscribeHandlerArn: transcribeHandler.functionArn,
          VideoToS3HandlerArn: videoToS3Handler.functionArn,
        } : {}),
      },
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'SummarizerStateMachineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL
      }
    });
    // The definition is not a fromChainable graph, so grant what it calls.
    mimirDetailsHandler.grantInvoke(processSummarizerStateMachine);
    summarizerHandler.grantInvoke(processSummarizerStateMachine);
    liveFlattenHandler.grantInvoke(processSummarizerStateMachine);
    mimirUpdateHandler.grantInvoke(processSummarizerStateMachine);
    if (enableTranscribeFallback) {
      transcribeHandler.grantInvoke(processSummarizerStateMachine);
      videoToS3Handler.grantInvoke(processSummarizerStateMachine);
    }

    // Chapterize state machine
    // Definition: state-machines/chapterize-content*.asl.json (shared with the Terraform module).

    const processChapterizeStateMachine = new stepfunctions.StateMachine(this, 'ProcessChapterizeStateMachine', {
      stateMachineName: `${resourcePrefix}-chapterize-content`,
      definitionBody: stateMachineDefinition(enableTranscribeFallback ? 'chapterize-content' : 'chapterize-content.no-transcribe-fallback'),
      definitionSubstitutions: {
        ChapterizeHandlerArn: chapterizeHandler.functionArn,
        LiveFlattenHandlerArn: liveFlattenHandler.functionArn,
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        MimirLoggingHandlerArn: mimirLoggingHandler.functionArn,
        Partition: cdk.Aws.PARTITION,
        ...(enableTranscribeFallback ? {
          TranscribeHandlerArn: transcribeHandler.functionArn,
          VideoToS3HandlerArn: videoToS3Handler.functionArn,
        } : {}),
      },
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'ChapterizeStateMachineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL
      }
    });
    // The definition is not a fromChainable graph, so grant what it calls.
    mimirDetailsHandler.grantInvoke(processChapterizeStateMachine);
    chapterizeHandler.grantInvoke(processChapterizeStateMachine);
    liveFlattenHandler.grantInvoke(processChapterizeStateMachine);
    mimirLoggingHandler.grantInvoke(processChapterizeStateMachine);
    if (enableTranscribeFallback) {
      transcribeHandler.grantInvoke(processChapterizeStateMachine);
      videoToS3Handler.grantInvoke(processChapterizeStateMachine);
    }

    // Lambda function to handle API Gateway requests and start Step Functions
    const mimirHandler = new lambda.Function(this, 'MimirCustomActionHandler', {
      functionName: `${resourcePrefix}-mimir-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/mimir-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        MIMIR_ALLOWED_ISSUER: mimirAllowedIssuer,
        MIMIR_ALLOWED_AUDIENCE: mimirAllowedAudience,
        MIMIR_ALLOWED_TENANT: mimirAllowedTenant,
        LOTTIE_TEMPLATE_PREFIX: graphicsTemplatePrefix,
        SUMMARIZER_STATE_MACHINE_ARN: processSummarizerStateMachine.stateMachineArn,
        CHAPTERIZE_STATE_MACHINE_ARN: processChapterizeStateMachine.stateMachineArn,
      },
    });

    // Grant Lambda permissions. mimir-handler no longer reads the Mimir key:
    // it is not forwarded in execution input, each consumer reads it itself.
    processSummarizerStateMachine.grantStartExecution(mimirHandler);
    processChapterizeStateMachine.grantStartExecution(mimirHandler);

    // API Gateway
    const apiLogGroup = new logs.LogGroup(this, 'MimirCustomActionsApiLogs', { retention: logs.RetentionDays.ONE_MONTH });
    const api = new apigateway.RestApi(this, 'MimirCustomActionsApi', {
      restApiName: 'Mimir Custom Actions API',
      cloudWatchRole: manageAccountSettings,
      description: 'API Gateway for Mimir custom actions',
      deployOptions: {
        stageName: 'prod',
        accessLogDestination: new apigateway.LogGroupLogDestination(apiLogGroup),
        accessLogFormat: apigateway.AccessLogFormat.jsonWithStandardFields(),
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        tracingEnabled: true,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: ['Content-Type', 'X-API-Key', 'Authorization'],
      },
    });

    // Custom actions resource
    const actionsResource = api.root.addResource('actions');
    

    // POST /actions/summarizer endpoint
    const summarizerResource = actionsResource.addResource('summarizer');
    summarizerResource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    // POST /actions/chapterize endpoint
    const chapterizeResource = actionsResource.addResource('chapterize');
    chapterizeResource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));
    
    // POST /actions/vertical-reframe endpoint
    const verticalReframeResource = actionsResource.addResource('vertical-reframe');
    verticalReframeResource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    // Additional reframe aspect ratio endpoints
    const reframe916Resource = actionsResource.addResource('reframe-9-16');
    reframe916Resource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    const reframe11Resource = actionsResource.addResource('reframe-1-1');
    reframe11Resource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    const reframe45Resource = actionsResource.addResource('reframe-4-5');
    reframe45Resource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    // POST /actions/rough-cut endpoint — uses saga-action-handler (Saga payload format)
    const sagaActionHandler = new lambda.Function(this, 'SagaActionHandler', {
      functionName: `${resourcePrefix}-saga-action-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/saga-action-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        SAGA_API_KEY_SECRET_ARN: sagaApiKeySecret.secretArn,
        SAGA_API_URL_SECRET_ARN: sagaApiUrlSecret.secretArn,
        SAGA_ACTIONS_API_KEY_SECRET_ARN: sagaActionsApiKeySecret.secretArn,
        ROUGH_CUT_STATE_MACHINE_ARN: 'placeholder', // set after state machine creation
      },
    });
    // No Mimir key grant: the key is no longer forwarded in execution input.
    sagaActionsApiKeySecret.grantRead(sagaActionHandler);

    // The three rough-cut actions all run the SAME state machine and agent;
    // saga-action-handler maps each path to a distinct roughCutType, which
    // selects the agent's prompt/constraint profile. Separate routes let Saga
    // expose them as distinct custom actions.
    //
    // POST /actions/generate-vo — Generate VO: script + B-roll for linear TV,
    // where an anchor reads the script live. NEVER synthesizes an AI voice.
    const generateVoResource = actionsResource.addResource('generate-vo');
    generateVoResource.addMethod('POST', new apigateway.LambdaIntegration(sagaActionHandler));

    // POST /actions/generate-vosot — Generate VOSOT: VO plus sound-on-tape
    // interview clips and preserved natural sound (anchor reads VO live).
    const generateVosotResource = actionsResource.addResource('generate-vosot');
    generateVosotResource.addMethod('POST', new apigateway.LambdaIntegration(sagaActionHandler));

    // POST /actions/generate-ai-vo — Generate AI VO: reporter-driven
    // digital/social workflow that DOES synthesize narration (Polly).
    const generateAiVoResource = actionsResource.addResource('generate-ai-vo');
    generateAiVoResource.addMethod('POST', new apigateway.LambdaIntegration(sagaActionHandler));

    // POST /actions/generate-package — Generate Package: the full rough cut
    // (script + B-roll + SOT + AI voice), unconstrained.
    const generatePackageResource = actionsResource.addResource('generate-package');
    generatePackageResource.addMethod('POST', new apigateway.LambdaIntegration(sagaActionHandler));

    // Mimir Webhooks API Gateway
    //
    // Server-to-server only: Mimir calls these routes, no browser does, so there
    // is no CORS. Every method requires the WebhookTokenAuthorizer below, which
    // checks the x-mimir-webhook-token header against a generated secret before
    // any integration (Lambda or Step Functions) runs. Mimir can only send static
    // custom headers on webhooks (no request signing), so a shared token is the
    // strongest credential it can present; register-mimir-integrations sets it
    // on every Mimir webhook that targets this API.
    const webhookTokenSecret = new secretsmanager.Secret(this, 'MimirWebhookToken', {
      description: 'Shared token Mimir sends in the x-mimir-webhook-token header on every webhook call. Set automatically on Mimir webhooks by the MimirIntegrationsRegistration custom resource.',
      generateSecretString: {
        excludePunctuation: true,
        passwordLength: 64,
      },
    });

    const webhookAuthorizerHandler = new lambda.Function(this, 'WebhookTokenAuthorizerHandler', {
      functionName: `${resourcePrefix}-webhook-authorizer`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/webhook-authorizer')),
      timeout: cdk.Duration.seconds(10),
      environment: {
        WEBHOOK_TOKEN_SECRET_ARN: webhookTokenSecret.secretArn,
      },
    });
    webhookTokenSecret.grantRead(webhookAuthorizerHandler);

    const webhookAuthorizer = new apigateway.RequestAuthorizer(this, 'WebhookTokenAuthorizer', {
      handler: webhookAuthorizerHandler,
      // A missing header is rejected by API Gateway with 401 before the
      // authorizer Lambda is even invoked.
      identitySources: [apigateway.IdentitySource.header('x-mimir-webhook-token')],
      resultsCacheTtl: cdk.Duration.minutes(5),
    });

    // Plain string (not a Stage Ref) so the registration custom resource can
    // build the URL without depending on the Stage; see webhookApiBaseUrl.
    const webhookStageName = 'prod';
    const webhookApiLogGroup = new logs.LogGroup(this, 'MimirWebhooksApiLogs', { retention: logs.RetentionDays.ONE_MONTH });
    const webhookApi = new apigateway.RestApi(this, 'ItemChangeWebhookApi', {
      restApiName: 'Mimir Webhooks API',
      cloudWatchRole: manageAccountSettings,
      description: 'API Gateway for all Mimir webhooks',
      deployOptions: {
        stageName: webhookStageName,
        accessLogDestination: new apigateway.LogGroupLogDestination(webhookApiLogGroup),
        accessLogFormat: apigateway.AccessLogFormat.jsonWithStandardFields(),
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        // Never log full request data: it would put the token header in CloudWatch.
        dataTraceEnabled: false,
        tracingEnabled: true,
        // Second guard behind the authorizer: caps what anyone, including a
        // caller with a leaked token, can push into the pipelines.
        // shortcut: fixed limits sized for webhook traffic; raise them for
        // large bulk ingests (Mimir gets 429s above the burst).
        throttlingRateLimit: 50,
        throttlingBurstLimit: 100,
      },
      defaultMethodOptions: {
        authorizer: webhookAuthorizer,
        authorizationType: apigateway.AuthorizationType.CUSTOM,
      },
    });
    // The CloudFormation-owned Deployment predates the removal of the OPTIONS
    // mocks and still serves them; salting the logical id forces a clean one.
    webhookApi.latestDeployment?.addToLogicalId({ snapshot: 'no-options-mocks-f1' });

    // Saga feeds webhooks: item-change copies media onto feed placeholder items,
    // item-create (through the feeds webhook workflow) handles new feed items.
    let itemChangeHandler: lambda.Function | undefined;
    let itemCreateHandler: lambda.Function | undefined;
    if (enableSagaFeeds) {
      // Create Lambda for item change webhook
      itemChangeHandler = new lambda.Function(this, 'ItemChangeWebhookHandler', {
        functionName: `${resourcePrefix}-item-change-webhook`,
        runtime: lambda.Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/item-change-webhook')),
        environment: {
          MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
          MIMIR_API_BASE: mimirApiBase,
        },
        timeout: cdk.Duration.seconds(30),
      });

      // Create Lambda for item create webhook
      itemCreateHandler = new lambda.Function(this, 'ItemCreateWebhookHandler', {
        functionName: `${resourcePrefix}-item-create-webhook`,
        runtime: lambda.Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/item-create-webhook')),
        environment: {
          MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
          MIMIR_API_BASE: mimirApiBase,
        },
        timeout: cdk.Duration.seconds(30),
      });

      // Grant permissions to read Mimir API key
      grantSecretRead(mimirApiKeySecret, itemChangeHandler);
      grantSecretRead(mimirApiKeySecret, itemCreateHandler);
    }

    let sagaFeedItemsTable: dynamodb.Table | undefined;
    if (enableSagaFeeds) {
      // DynamoDB table for Saga feed items lookup
      sagaFeedItemsTable = new dynamodb.Table(this, 'SagaFeedItemsTable', {
        tableName: `${resourcePrefix}-saga-feed-items`,
        partitionKey: { name: 'title', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        pointInTimeRecovery: true,
      });

      // Store table name in SSM Parameter Store
      new ssm.StringParameter(this, 'SagaFeedItemsTableNameParameter', {
        parameterName: `${ssmRoot(this)}/saga-feeds/dynamodb/table-name`,
        stringValue: sagaFeedItemsTable.tableName,
        description: 'DynamoDB table name for Saga feed items'
      });
    }
    // S3 Vector Bucket and Index for video embeddings
    const vectorBucket = new s3vectors.CfnVectorBucket(this, 'VideoEmbeddingsVectorBucket', {
      vectorBucketName: `${resourcePrefix}-video-embeddings-${this.account}`,
    });

    const vectorIndex = new s3vectors.CfnIndex(this, 'VideoEmbeddingsVectorIndex', {
      vectorBucketName: vectorBucket.vectorBucketName,
      indexName: 'video-embeddings-index',
      dataType: 'float32',
      dimension: 1024,
      distanceMetric: 'cosine',
    });
    vectorIndex.addDependency(vectorBucket);

    // Story Context Handler Lambda for rough cut pipeline
    const storyContextHandler = new lambda.Function(this, 'StoryContextHandler', {
      functionName: `${resourcePrefix}-story-context-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/story-context-handler'),
      // Enriches every asset on the story; 160+ assets ran past 30 s at 128 MB.
      timeout: cdk.Duration.seconds(120),
      environment: {
        SAGA_API_KEY_SECRET_ARN: sagaApiKeySecret.secretArn,
        SAGA_API_URL_SECRET_ARN: sagaApiUrlSecret.secretArn,
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        VECTOR_BUCKET_NAME: vectorBucket.vectorBucketName!,
        VECTOR_INDEX_NAME: 'video-embeddings-index',
      },
    });

    // Lambda to invoke AgentCore Runtime with TaskToken (fire-and-forget pattern)
    const invokeRoughCutAgent = new lambda.Function(this, 'InvokeRoughCutAgent', {
      functionName: `${resourcePrefix}-invoke-rough-cut-agent`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/invoke-rough-cut-agent'),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      environment: {
        // Written by MSAI-AgentCoreStack.
        ROUGH_CUT_RUNTIME_ARN_PARAMETER: `${ssmRoot(this)}/agentcore/rough-cut-agent/runtime-arn`,
      },
    });

    // Grant invoke Lambda permissions
    invokeRoughCutAgent.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock-agentcore:InvokeAgentRuntime'],
      resources: [`arn:aws:bedrock-agentcore:${this.region}:${this.account}:runtime/*`],
    }));
    invokeRoughCutAgent.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['ssm:GetParameter'],
      resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter${ssmRoot(this)}/agentcore/*`],
    }));
    invokeRoughCutAgent.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['states:SendTaskFailure'],
      resources: ['*'],
    }));

    // Grant story-context-handler permissions to read secrets
    grantSecretRead(sagaApiKeySecret, storyContextHandler);
    grantSecretRead(sagaApiUrlSecret, storyContextHandler);
    grantSecretRead(mimirApiKeySecret, storyContextHandler);

    // Grant story-context-handler permissions to query S3 Vector Index
    storyContextHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['s3vectors:QueryVectors', 's3vectors:ListVectors', 's3vectors:GetVectors'],
      resources: ['*'],
    }));

    // (videoToS3Handler + transcribeHandler are declared earlier, before the
    // Summarizer state machine, so the transcribe-fallback branch can use them.)

    const classifyClipHandler = new lambda.Function(this, 'ClassifyClipHandler', {
      functionName: `${resourcePrefix}-classify-clip-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/classify-clip-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        TRANSCRIPT_STAGING_BUCKET: videoStagingBucket.bucketName,
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        MIMIR_CONTENT_TYPE_FIELD_ID: mimirContentTypeFieldId,
        MIMIR_CLIP_TYPE_FIELD_ID: mimirClipTypeFieldId,
        MIMIR_RAW_CONTENT_TYPE_VALUE: mimirRawContentTypeValue,
      },
    });

    // Embedding Lambdas — declared before rough cut state machine so their ARNs are available
    const embeddingTriggerHandler = new lambda.Function(this, 'EmbeddingTriggerHandler', {
      functionName: `${resourcePrefix}-embedding-trigger-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/embedding-trigger-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
        // Read by the 'filter' action (defensive check in the embedding state machine)
        ...(embeddingsFilter ? {
          EMBEDDINGS_FILTER_FIELD: embeddingsFilter.field,
          EMBEDDINGS_FILTER_VALUES: JSON.stringify(embeddingsFilter.values),
          ...(embeddingsFilterFieldKey
            ? { EMBEDDINGS_FILTER_FIELD_KEY: embeddingsFilterFieldKey }
            // For the fieldId -> formData key (field UUID) lookup in the MDFs
            : { MIMIR_API_BASE: mimirApiBase, MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn }),
        } : {}),
      },
    });
    // Read access only when the handler has to look the field up in Mimir.
    if (embeddingsFilter && !embeddingsFilterFieldKey) {
      grantSecretRead(mimirApiKeySecret, embeddingTriggerHandler);
    }
    // Bedrock reads the embedding input with the caller's permissions.
    grantSourceMediaRead(embeddingTriggerHandler, `${resourcePrefix}-embedding-trigger-handler`);

    const embeddingStoreHandler = new lambda.Function(this, 'EmbeddingStoreHandler', {
      functionName: `${resourcePrefix}-embedding-store-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/embedding-store-handler'),
      timeout: cdk.Duration.minutes(2),
      environment: {
        VECTOR_BUCKET_NAME: vectorBucket.vectorBucketName!,
        VECTOR_INDEX_NAME: 'video-embeddings-index',
      },
    });

    // RoughCutTimeline state machine (JSONata, Standard, 60 min timeout). Invokes AgentCore through a Lambda with lambda:invoke.waitForTaskToken; the agent calls SendTaskSuccess/SendTaskFailure when done.
    // Definition: state-machines/rough-cut-timeline*.asl.json (shared with the Terraform module).

    const roughCutStateMachine = new stepfunctions.StateMachine(this, 'RoughCutTimelineStateMachine', {
      stateMachineName: `${resourcePrefix}-rough-cut-timeline`,
      definitionBody: stateMachineDefinition('rough-cut-timeline'),
      definitionSubstitutions: {
        ClassifyClipHandlerArn: classifyClipHandler.functionArn,
        EmbeddingStoreHandlerArn: embeddingStoreHandler.functionArn,
        EmbeddingTriggerHandlerArn: embeddingTriggerHandler.functionArn,
        InvokeRoughCutAgentArn: invokeRoughCutAgent.functionArn,
        MimirApiKeyArn: mimirApiKeySecret.secretArn,
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        RoughCutEmbedConcurrency: String(roughCutEmbedConcurrency),
        // WriteFailureNote passes these explicitly, as GatherStoryContext gets
        // them, so the note does not depend on the Lambda's environment.
        SagaApiKeySecretArn: sagaApiKeySecret.secretArn,
        SagaApiUrlSecretArn: sagaApiUrlSecret.secretArn,
        StoryContextHandlerArn: storyContextHandler.functionArn,
        TranscribeHandlerArn: transcribeHandler.functionArn,
        VideoToS3HandlerArn: videoToS3Handler.functionArn,
      },
      stateMachineType: stepfunctions.StateMachineType.STANDARD,
      // No `timeout` here: fromString ignores it. TimeoutSeconds is in the definition.
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'RoughCutStateMachineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL
      }
    });

    // Grant state machine permission to invoke story-context-handler
    storyContextHandler.grantInvoke(roughCutStateMachine);

    // Grant state machine permission to invoke the AgentCore invoker Lambda
    invokeRoughCutAgent.grantInvoke(roughCutStateMachine);

    // Grant state machine permission to invoke video-to-s3-handler (for TranscribeAssets Map)
    videoToS3Handler.grantInvoke(roughCutStateMachine);

    // Grant state machine permission to invoke transcribe-handler (for TranscribeAssets Map)
    transcribeHandler.grantInvoke(roughCutStateMachine);

    // Grant state machine permission to invoke mimir-details-handler (for GetMimirDetailsForDownload in TranscribeAssets Map)
    mimirDetailsHandler.grantInvoke(roughCutStateMachine);

    // Grant state machine permission to invoke embedding handlers (for EnsureEmbeddings Map)
    embeddingTriggerHandler.grantInvoke(roughCutStateMachine);
    embeddingStoreHandler.grantInvoke(roughCutStateMachine);

    // Wire rough cut state machine to saga-action-handler
    sagaActionHandler.addEnvironment('ROUGH_CUT_STATE_MACHINE_ARN', roughCutStateMachine.stateMachineArn);
    roughCutStateMachine.grantStartExecution(sagaActionHandler);

    // ---------------------------------------------------------------------------
    // Story Research — generates VO script, package script, key facts, etc.
    // from story transcripts using Bedrock, writes back to Saga Research instance
    // ---------------------------------------------------------------------------
    const storyResearchHandler = new lambda.Function(this, 'StoryResearchHandler', {
      functionName: `${resourcePrefix}-story-research-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/story-research-handler'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 512,
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        MIMIR_API_BASE: mimirApiBase,
        SAGA_API_KEY_SECRET_ARN: sagaApiKeySecret.secretArn,
        SAGA_API_URL_SECRET_ARN: sagaApiUrlSecret.secretArn,
        TRANSCRIPT_STAGING_BUCKET: videoStagingBucket.bucketName,
        BEDROCK_MODEL_ID: 'us.amazon.nova-pro-v1:0',
        BEDROCK_REGION: this.region,
      },
    });

    // Permissions for story-research-handler
    grantSecretRead(mimirApiKeySecret, storyResearchHandler);
    grantSecretRead(sagaApiKeySecret, storyResearchHandler);
    grantSecretRead(sagaApiUrlSecret, storyResearchHandler);
    videoStagingBucket.grantRead(storyResearchHandler);
    storyResearchHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel', 'bedrock:Converse'],
      resources: ['*'],
    }));

    // Story Research state machine
    // Definition: state-machines/story-research*.asl.json (shared with the Terraform module).

    const storyResearchStateMachine = new stepfunctions.StateMachine(this, 'StoryResearchStateMachine', {
      stateMachineName: `${resourcePrefix}-story-research`,
      definitionBody: stateMachineDefinition('story-research'),
      definitionSubstitutions: {
        MimirApiKeyArn: mimirApiKeySecret.secretArn,
        StoryContextHandlerArn: storyContextHandler.functionArn,
        StoryResearchHandlerArn: storyResearchHandler.functionArn,
      },
      stateMachineType: stepfunctions.StateMachineType.STANDARD,
      // No `timeout` here: fromString ignores it. TimeoutSeconds is in the definition.
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'StoryResearchStateMachineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL,
      },
    });

    storyContextHandler.grantInvoke(storyResearchStateMachine);
    storyResearchHandler.grantInvoke(storyResearchStateMachine);

    // Add story-research API endpoint and wire to saga-action-handler
    const storyResearchResource = actionsResource.addResource('story-research');
    storyResearchResource.addMethod('POST', new apigateway.LambdaIntegration(sagaActionHandler));
    sagaActionHandler.addEnvironment('STORY_RESEARCH_STATE_MACHINE_ARN', storyResearchStateMachine.stateMachineArn);
    storyResearchStateMachine.grantStartExecution(sagaActionHandler);

    new cdk.CfnOutput(this, 'StoryResearchEndpoint', {
      value: `${api.url}actions/story-research`,
      description: 'Story Research custom action endpoint',
    });
    new cdk.CfnOutput(this, 'StoryResearchStateMachineArn', {
      value: storyResearchStateMachine.stateMachineArn,
      description: 'ARN of the Story Research state machine',
    });

    let sagaFeedsWebhookProcessor: stepfunctions.StateMachine | undefined;
    if (enableSagaFeeds && sagaFeedItemsTable && itemCreateHandler) {
      // Step Functions role
      const stepFunctionsRole = new iam.Role(this, 'WebhookStepFunctionsRole', {
        assumedBy: new iam.ServicePrincipal('states.amazonaws.com'),
        managedPolicies: [
          iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaRole')
        ]
      });

      sagaFeedItemsTable.grantReadData(stepFunctionsRole);
      itemCreateHandler.grantInvoke(stepFunctionsRole);

      // Saga feeds webhook workflow
      // Definition: state-machines/saga-feeds-webhook*.asl.json (shared with the Terraform module).

      // Express State Machine
      const logGroup = new logs.LogGroup(this, 'SagaFeedsWebhookLogGroup');
      
      sagaFeedsWebhookProcessor = new stepfunctions.StateMachine(this, 'SagaFeedsWebhookProcessor', {
        stateMachineName: `${resourcePrefix}-saga-feeds-webhook`,
        definitionBody: stateMachineDefinition('saga-feeds-webhook'),
        definitionSubstitutions: {
          ItemCreateWebhookHandlerArn: itemCreateHandler.functionArn,
          Partition: cdk.Aws.PARTITION,
          SagaFeedItemsTableName: sagaFeedItemsTable.tableName,
        },
        stateMachineType: stepfunctions.StateMachineType.EXPRESS,
        logs: {
          destination: logGroup,
          level: stepfunctions.LogLevel.ALL,
          includeExecutionData: true
        },
        tracingEnabled: true
      });
      // The definition is not a fromChainable graph, so grant what it calls.
      itemCreateHandler.grantInvoke(sagaFeedsWebhookProcessor);
      sagaFeedsWebhookProcessor.addToRolePolicy(new iam.PolicyStatement({
        actions: ['dynamodb:GetItem'],
        resources: [this.formatArn({ service: 'dynamodb', resource: 'table', resourceName: sagaFeedItemsTable.tableName })],
      }));
    }

    // Camera-stability analysis (ffmpegLayer is declared before the Summarize
    // state machine, for the live-flatten handler) — scores per-second global motion (FFmpeg
    // vidstabdetect) and writes a usable/unusable segment map to
    // stability/{itemId}/segments.json. The rough cut agent uses it to avoid
    // B-roll moments where the operator is hunting for or reframing a shot.
    const stabilityAnalysisHandler = new lambda.Function(this, 'StabilityAnalysisHandler', {
      functionName: `${resourcePrefix}-stability-analysis-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/stability-analysis-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 3008,
      ephemeralStorageSize: cdk.Size.mebibytes(2048),
      layers: [ffmpegLayer],
      environment: {
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        // Durable store for the stability maps this handler writes.
        STABILITY_BUCKET: mediaAnalysisBucket.bucketName,
        FFMPEG_PATH: '/opt/bin/ffmpeg',
        FFPROBE_PATH: '/opt/bin/ffprobe',
      },
    });
    videoStagingBucket.grantReadWrite(stabilityAnalysisHandler);
    mediaAnalysisBucket.grantReadWrite(stabilityAnalysisHandler);
    // Read access to arbitrary customer ingest buckets (named at runtime via
    // Mimir's ingestSourceS3Bucket) — used to analyze the source object directly
    // when deployed in the customer's account, instead of the pre-signed proxy.
    stabilityAnalysisHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['s3:GetObject'],
      resources: ['arn:aws:s3:::*/*'],
    }));

    // Embedding state machine. The embeddings-filter variant adds the defensive EmbeddingsFilterField/Values check for executions not started by the filtered Mimir webhook.
    // Definition: state-machines/embed-video-content*.asl.json (shared with the Terraform module).

    const embeddingStateMachine = new stepfunctions.StateMachine(this, 'EmbedVideoContentStateMachine', {
      stateMachineName: `${resourcePrefix}-embed-video-content`,
      definitionBody: stateMachineDefinition(embeddingsFilter ? 'embed-video-content.embeddings-filter' : 'embed-video-content'),
      definitionSubstitutions: {
        EmbeddingStoreHandlerArn: embeddingStoreHandler.functionArn,
        EmbeddingTriggerHandlerArn: embeddingTriggerHandler.functionArn,
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        MimirUpdateHandlerArn: mimirUpdateHandler.functionArn,
        Partition: cdk.Aws.PARTITION,
        StabilityAnalysisHandlerArn: stabilityAnalysisHandler.functionArn,
        VideoToS3HandlerArn: videoToS3Handler.functionArn,
      },
      stateMachineType: stepfunctions.StateMachineType.STANDARD,
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'EmbeddingStateMachineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL
      }
    });
    // The definition is not a fromChainable graph, so grant what it calls. The other Lambdas are granted below.
    stabilityAnalysisHandler.grantInvoke(embeddingStateMachine);

    let stepFunctionsIntegration: apigateway.AwsIntegration | undefined;
    if (sagaFeedsWebhookProcessor) {
      // API Gateway role for Step Functions
      const apiGatewayStepFunctionsRole = new iam.Role(this, 'ApiGatewayStepFunctionsRole', {
        assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
        inlinePolicies: {
          StepFunctionsAccess: new iam.PolicyDocument({
            statements: [new iam.PolicyStatement({
              actions: ['states:StartSyncExecution'],
              resources: [sagaFeedsWebhookProcessor.stateMachineArn]
            })]
          })
        }
      });

      // Step Functions integration
      stepFunctionsIntegration = new apigateway.AwsIntegration({
        service: 'states',
        action: 'StartSyncExecution',
        options: {
          credentialsRole: apiGatewayStepFunctionsRole,
          requestTemplates: {
            'application/json': JSON.stringify({
              stateMachineArn: sagaFeedsWebhookProcessor.stateMachineArn,
              input: "$util.escapeJavaScript($input.json('$'))"
            })
          },
          integrationResponses: [{
            statusCode: '200',
            responseTemplates: {
              'application/json': '$input.path("$.output")'
            }
          }]
        }
      });
    }

    // API Gateway role for Embedding State Machine (async StartExecution)
    const embeddingApiGatewayRole = new iam.Role(this, 'EmbeddingApiGatewayRole', {
      assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      inlinePolicies: {
        StepFunctionsAccess: new iam.PolicyDocument({
          statements: [new iam.PolicyStatement({
            actions: ['states:StartExecution'],
            resources: [embeddingStateMachine.stateMachineArn]
          })]
        })
      }
    });

    // Embedding Step Functions integration (async)
    const embeddingIntegration = new apigateway.AwsIntegration({
      service: 'states',
      action: 'StartExecution',
      options: {
        credentialsRole: embeddingApiGatewayRole,
        requestTemplates: {
          'application/json': JSON.stringify({
            stateMachineArn: embeddingStateMachine.stateMachineArn,
            input: "$util.escapeJavaScript($input.json('$'))"
          })
        },
        integrationResponses: [{
          statusCode: '200',
          responseTemplates: {
            'application/json': '{"executionArn": $input.json("$.executionArn"), "startDate": $input.json("$.startDate")}'
          }
        }]
      }
    });

    // Webhook endpoints
    const webhookResource = webhookApi.root.addResource('webhook');
    if (itemChangeHandler && stepFunctionsIntegration) {
      const itemChangeResource = webhookResource.addResource('item-change');
      const itemCreateResource = webhookResource.addResource('item-create');

      itemChangeResource.addMethod('POST', new apigateway.LambdaIntegration(itemChangeHandler));
      itemCreateResource.addMethod('POST', stepFunctionsIntegration, {
        methodResponses: [{
          statusCode: '200',
          responseModels: {
            'application/json': apigateway.Model.EMPTY_MODEL
          }
        }]
      });
    }

    // Embedding webhook endpoint (async)
    const itemEmbedResource = webhookResource.addResource('item-embed');
    itemEmbedResource.addMethod('POST', embeddingIntegration, {
      methodResponses: [{
        statusCode: '200',
        responseModels: {
          'application/json': apigateway.Model.EMPTY_MODEL
        }
      }]
    });

    // Video Embedding IAM Permissions
    // (videoToS3Handler grants are set earlier, near its declaration.)
    videoStagingBucket.grantReadWrite(embeddingTriggerHandler);
    videoStagingBucket.grantRead(embeddingStoreHandler);

    videoStagingBucket.grantRead(classifyClipHandler);
    grantSecretRead(mimirApiKeySecret, classifyClipHandler);

    embeddingTriggerHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel', 'bedrock:StartAsyncInvoke', 'bedrock:GetAsyncInvoke'],
      resources: ['*'],
    }));

    embeddingStoreHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['s3vectors:PutVectors'],
      resources: ['*'],
    }));

    // Grant state machine permission to invoke Lambdas
    videoToS3Handler.grantInvoke(embeddingStateMachine);
    embeddingTriggerHandler.grantInvoke(embeddingStateMachine);
    embeddingStoreHandler.grantInvoke(embeddingStateMachine);
    classifyClipHandler.grantInvoke(roughCutStateMachine);
    mimirDetailsHandler.grantInvoke(embeddingStateMachine);
    mimirUpdateHandler.grantInvoke(embeddingStateMachine);

    // ===== Vertical Reframe Pipeline (MediaConvert Smart Cropping + Elemental Inference) =====
    // Note: Smart Cropping is only available in us-west-2

    // IAM role for MediaConvert (with Elemental Inference permissions). Fixed
    // name (the Terraform module's), so a customer can name it in a media
    // bucket policy: MediaConvert reads an original in place as this role.
    const mediaConvertRole = new iam.Role(this, 'MediaConvertRole', {
      roleName: `${resourcePrefix}-media-convert-role`,
      assumedBy: new iam.ServicePrincipal('mediaconvert.amazonaws.com'),
      inlinePolicies: {
        S3Access: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['s3:GetObject', 's3:PutObject'],
              resources: [
                videoStagingBucket.bucketArn + '/*',
                outputBucket.bucketArn + '/*'
              ]
            }),
            // s3:GetObjectVersion is required for versioned buckets (reframed-videos has versioning enabled).
            // MediaConvert's MGILoader uses the versioned S3 API when fetching overlay files from versioned buckets.
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['s3:GetObjectVersion'],
              resources: [outputBucket.bucketArn + '/*']
            }),
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['s3:ListBucket'],
              resources: [videoStagingBucket.bucketArn, outputBucket.bucketArn]
            }),
            // Reframe reads the Mimir original in place (FileInput s3://...):
            // s3:GetObject on objects only (no list, no write).
            ...(sourceMediaBucketArns.length > 0 ? [new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['s3:GetObject'],
              resources: sourceMediaBucketArns.map((arn) => `${arn}/*`),
            })] : []),
          ]
        }),
        ElementalInference: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: [
                'elemental-inference:CreateFeed',
                'elemental-inference:AssociateFeed',
                'elemental-inference:PutMedia',
                'elemental-inference:GetMetadata',
                'elemental-inference:DeleteFeed',
                'elemental-inference:TagResource'
              ],
              resources: ['*']
            })
          ]
        })
      }
    });

    // Vertical Reframe Lambda
    const verticalReframeHandler = new lambda.Function(this, 'VerticalReframeHandler', {
      functionName: `${resourcePrefix}-vertical-reframe-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/vertical-reframe-handler'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 1024,
      ephemeralStorageSize: cdk.Size.mebibytes(10240),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
        VIDEO_STAGING_BUCKET: videoStagingBucket.bucketName,
        OUTPUT_BUCKET: outputBucket.bucketName,
        MEDIACONVERT_ROLE_ARN: mediaConvertRole.roleArn,
        MIMIR_API_BASE: mimirApiBase,
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
        MIMIR_CONTENT_TYPE_FIELD_ID: mimirContentTypeFieldId,
        MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE: mimirSocialPostContentTypeValue,
        // Tags for the MediaConvert jobs it starts; each state machine passes
        // its own workflow as costWorkflow.
        ...jobTagEnvironment(this, 'shared'),
      },
    });
    // HeadObject on the original before MediaConvert reads it in place.
    grantSourceMediaRead(verticalReframeHandler, `${resourcePrefix}-vertical-reframe-handler`);

    grantSecretRead(mimirApiKeySecret, verticalReframeHandler);
    videoStagingBucket.grantReadWrite(verticalReframeHandler);
    outputBucket.grantReadWrite(verticalReframeHandler);

    // Grant MediaConvert permissions
    verticalReframeHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      // TagResource: CreateJob with Tags (cost allocation) also authorizes it.
      actions: ['mediaconvert:CreateJob', 'mediaconvert:GetJob', 'mediaconvert:DescribeEndpoints', 'mediaconvert:TagResource'],
      resources: ['*'],
    }));
    verticalReframeHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['iam:PassRole'],
      resources: [mediaConvertRole.roleArn],
    }));

    // Vertical Reframe state machine (poll loop for MediaConvert job)
    // Definition: state-machines/vertical-reframe*.asl.json (shared with the Terraform module).

    const verticalReframeStateMachine = new stepfunctions.StateMachine(this, 'VerticalReframeStateMachine', {
      stateMachineName: `${resourcePrefix}-vertical-reframe`,
      definitionBody: stateMachineDefinition('vertical-reframe'),
      definitionSubstitutions: {
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        Partition: cdk.Aws.PARTITION,
        VerticalReframeHandlerArn: verticalReframeHandler.functionArn,
      },
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'VerticalReframeStateMachineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
        level: stepfunctions.LogLevel.ALL
      }
    });

    verticalReframeHandler.grantInvoke(verticalReframeStateMachine);
    mimirDetailsHandler.grantInvoke(verticalReframeStateMachine);
    verticalReframeStateMachine.grantStartExecution(mimirHandler);
    mimirHandler.addEnvironment('VERTICAL_REFRAME_STATE_MACHINE_ARN', verticalReframeStateMachine.stateMachineArn);

    // Add vertical-reframe to the mimir-handler environment
    // (The mimir-handler routes actions to state machines by actionType)

    // ---------------------------------------------------------------------------
    // Reframe + Graphics pipeline
    // ---------------------------------------------------------------------------

    // S3 bucket for Lottie templates (graphics overlay JSON files)
    const lottieTemplatesBucket = new s3.Bucket(this, 'LottieTemplatesBucket', {
      bucketName: `${resourcePrefix}-lottie-templates-${this.account}-${this.region}`,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      enforceSSL: true,
      versioned: true,
    });

    // Classify Category Lambda (Node.js — lightweight Bedrock call)
    const classifyCategoryHandler = new lambda.Function(this, 'ClassifyCategoryHandler', {
      functionName: `${resourcePrefix}-classify-category-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/classify-category-handler'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        CLASSIFY_MODEL_ID: headlineModelId,
        TRANSCRIPT_STAGING_BUCKET: videoStagingBucket.bucketName,
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
      },
    });

    classifyCategoryHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: ['*'],
    }));
    videoStagingBucket.grantRead(classifyCategoryHandler);
    // Reads the Mimir key itself (to fetch timedTranscriptUrl); it is no longer
    // passed in the Step Functions execution input.
    grantSecretRead(mimirApiKeySecret, classifyCategoryHandler);

    // Graphics Overlay Handler — Docker Lambda (rlottie-python + FFmpeg)
    const graphicsOverlayHandler = new lambda.DockerImageFunction(this, 'GraphicsOverlayHandler', {
      functionName: `${resourcePrefix}-graphics-overlay-handler`,
      code: lambda.DockerImageCode.fromImageAsset('lambda/graphics-overlay-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 3008,
      ephemeralStorageSize: cdk.Size.mebibytes(10240),
      environment: {
        LOTTIE_TEMPLATES_BUCKET: lottieTemplatesBucket.bucketName,
        OUTPUT_BUCKET: outputBucket.bucketName,
      },
    });

    lottieTemplatesBucket.grantRead(graphicsOverlayHandler);
    outputBucket.grantReadWrite(graphicsOverlayHandler);

    // Reframe + Graphics state machine. Flow: classify category -> render overlay (parallel per aspect ratio) -> MediaConvert (smart crop + composite) -> upload to Mimir
    // Definition: state-machines/reframe-with-graphics*.asl.json (shared with the Terraform module).

    const reframeWithGraphicsStateMachine = new stepfunctions.StateMachine(this, 'ReframeWithGraphicsStateMachine', {
      stateMachineName: `${resourcePrefix}-reframe-with-graphics`,
      definitionBody: stateMachineDefinition('reframe-with-graphics'),
      definitionSubstitutions: {
        ClassifyCategoryHandlerArn: classifyCategoryHandler.functionArn,
        GraphicsOverlayHandlerArn: graphicsOverlayHandler.functionArn,
        LottieTemplatesBucketName: lottieTemplatesBucket.bucketName,
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        Partition: cdk.Aws.PARTITION,
        ReframedVideoBucketName: outputBucket.bucketName,
        VerticalReframeHandlerArn: verticalReframeHandler.functionArn,
      },
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'ReframeWithGraphicsStateMachineLogs', {
          retention: logs.RetentionDays.ONE_MONTH,
        }),
        level: stepfunctions.LogLevel.ALL,
      },
    });

    classifyCategoryHandler.grantInvoke(reframeWithGraphicsStateMachine);
    graphicsOverlayHandler.grantInvoke(reframeWithGraphicsStateMachine);
    verticalReframeHandler.grantInvoke(reframeWithGraphicsStateMachine);
    mimirDetailsHandler.grantInvoke(reframeWithGraphicsStateMachine);

    // Wire into mimir-handler so it can start the state machine
    reframeWithGraphicsStateMachine.grantStartExecution(mimirHandler);
    mimirHandler.addEnvironment('REFRAME_WITH_GRAPHICS_STATE_MACHINE_ARN', reframeWithGraphicsStateMachine.stateMachineArn);

    // API Gateway route for the new custom action
    const reframeGraphicsResource = actionsResource.addResource('reframe-with-graphics');
    reframeGraphicsResource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    // Upload Lottie templates to S3 on deploy.
    //
    // prune: false is deliberate. Customer templates are per-deployment content
    // rather than infrastructure, and `graphics/templates/*.json` is git-ignored
    // because the files embed station logos and licensed font outlines. With the
    // default prune: true, deploying from a fresh checkout syncs an empty
    // directory and deletes every template in the bucket, breaking the
    // ReframeWithGraphics pipeline with NoSuchKey at the RenderOverlay step.
    new s3deploy.BucketDeployment(this, 'LottieTemplatesDeployment', {
      sources: [s3deploy.Source.asset('graphics/templates')],
      destinationBucket: lottieTemplatesBucket,
      destinationKeyPrefix: 'templates',
      prune: false,
    });

    // ---------------------------------------------------------------------------
    // Reframe Custom pipeline
    // Per-scene intelligent reframe using Rekognition + Elemental Inference + Nova
    // ---------------------------------------------------------------------------

    // (ffmpegLayer is declared earlier, before the Embedding State Machine, so
    // the stability-analysis handler can use it too.)

    const reframeCustomCmafHandler = new lambda.Function(this, 'ReframeCustomCmafHandler', {
      functionName: `${resourcePrefix}-reframe-custom-cmaf-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/reframe-custom-cmaf-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 10240,  // max memory = ~6 vCPUs for FFmpeg multi-threaded encode
      ephemeralStorageSize: cdk.Size.mebibytes(10240),
      layers: [ffmpegLayer],
      environment: {
        STAGING_BUCKET: videoStagingBucket.bucketName,
        OUTPUT_BUCKET: outputBucket.bucketName,
        FFMPEG_PATH: '/opt/bin/ffmpeg',
        SOURCE_MEDIA_BUCKETS: sourceMediaBuckets,
      },
    });
    // HeadObject on the original before the scene encodes read it in place.
    grantSourceMediaRead(reframeCustomCmafHandler, `${resourcePrefix}-reframe-custom-cmaf-handler`);

    const reframeCustomEiHandler = new lambda.Function(this, 'ReframeCustomEiHandler', {
      functionName: `${resourcePrefix}-reframe-custom-ei-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/reframe-custom-ei-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 512,
      environment: {
        STAGING_BUCKET: videoStagingBucket.bucketName,
        EI_REGION: 'us-west-2',
      },
    });

    const reframeCustomSceneAnalysisHandler = new lambda.Function(this, 'ReframeCustomSceneAnalysisHandler', {
      functionName: `${resourcePrefix}-reframe-custom-scene-analysis-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/reframe-custom-scene-analysis-handler'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 1024,
      ephemeralStorageSize: cdk.Size.mebibytes(1024),
      layers: [ffmpegLayer],
      environment: {
        STAGING_BUCKET: videoStagingBucket.bucketName,
        NOVA_MODEL_ID: videoModelId,
        XY_VARIANCE_THRESHOLD: '5000',
        FFMPEG_PATH: '/opt/bin/ffmpeg',
      },
    });

    // Reuse the existing MediaConvert role from the vertical-reframe pipeline
    const rcMediaConvertRoleArn = mediaConvertRole.roleArn;

    const reframeCustomMediaConvertHandler = new lambda.Function(this, 'ReframeCustomMediaConvertHandler', {
      functionName: `${resourcePrefix}-reframe-custom-mediaconvert-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/reframe-custom-mediaconvert-handler'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 256,
      environment: {
        ...jobTagEnvironment(this, 'reframe-custom'),
        OUTPUT_BUCKET: outputBucket.bucketName,
        MEDIACONVERT_ROLE_ARN: rcMediaConvertRoleArn,
        MEDIACONVERT_REGION: 'us-west-2',
      },
    });

    const reframeCustomStitchHandler = new lambda.Function(this, 'ReframeCustomStitchHandler', {
      functionName: `${resourcePrefix}-reframe-custom-stitch-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/reframe-custom-stitch-handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 3008,
      ephemeralStorageSize: cdk.Size.mebibytes(10240),
      layers: [ffmpegLayer],
      environment: {
        OUTPUT_BUCKET: outputBucket.bucketName,
        FFMPEG_PATH: '/opt/bin/ffmpeg',
      },
    });

    // FFmpeg-based tile handler — produces stacked top/bottom layout
    const reframeCustomTileHandler = new lambda.Function(this, 'ReframeCustomTileHandler', {
      functionName: `${resourcePrefix}-reframe-custom-tile-handler`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/reframe-custom-tile-handler'),
      timeout: cdk.Duration.minutes(10),
      memorySize: 3008,
      ephemeralStorageSize: cdk.Size.mebibytes(2048),
      layers: [ffmpegLayer],
      environment: {
        OUTPUT_BUCKET: outputBucket.bucketName,
        FFMPEG_PATH: '/opt/bin/ffmpeg',
      },
    });

    // IAM grants — reframe-custom-cmaf-handler
    videoStagingBucket.grantReadWrite(reframeCustomCmafHandler);
    outputBucket.grantRead(reframeCustomCmafHandler);
    reframeCustomCmafHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['s3:DeleteObject', 's3:ListBucket'],
      resources: [videoStagingBucket.bucketArn, `${videoStagingBucket.bucketArn}/*`],
    }));
    reframeCustomCmafHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['rekognition:StartSegmentDetection', 'rekognition:GetSegmentDetection'],
      resources: ['*'],
    }));

    // IAM grants — reframe-custom-ei-handler
    videoStagingBucket.grantRead(reframeCustomEiHandler);
    reframeCustomEiHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'elemental-inference:CreateFeed',
        'elemental-inference:DeleteFeed',
        'elemental-inference:GetFeed',
        'elemental-inference:UpdateFeed',
        'elemental-inference:AssociateFeed',
        'elemental-inference:DisassociateFeed',
        'elemental-inference:PutMedia',
        'elemental-inference:GetMetadata',
      ],
      resources: ['*'],
    }));

    // IAM grants — reframe-custom-scene-analysis-handler
    videoStagingBucket.grantReadWrite(reframeCustomSceneAnalysisHandler);
    outputBucket.grantRead(reframeCustomSceneAnalysisHandler);
    reframeCustomSceneAnalysisHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: ['*'],
    }));

    // IAM grants — reframe-custom-mediaconvert-handler
    outputBucket.grantReadWrite(reframeCustomMediaConvertHandler);
    reframeCustomMediaConvertHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      // TagResource: CreateJob with Tags (cost allocation) also authorizes it.
      actions: ['mediaconvert:CreateJob', 'mediaconvert:GetJob', 'mediaconvert:DescribeEndpoints', 'mediaconvert:TagResource'],
      resources: ['*'],
    }));
    reframeCustomMediaConvertHandler.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['iam:PassRole'],
      resources: [rcMediaConvertRoleArn],
    }));

    // IAM grants — reframe-custom-tile-handler
    videoStagingBucket.grantRead(reframeCustomTileHandler);
    outputBucket.grantReadWrite(reframeCustomTileHandler);

    // IAM grants — reframe-custom-stitch-handler
    // Now uses FFmpeg — needs to read scene clips from output bucket and write final output
    outputBucket.grantReadWrite(reframeCustomStitchHandler);

    // ReframeCustom state machine
    // Definition: state-machines/reframe-custom*.asl.json (shared with the Terraform module).

    const reframeCustomStateMachine = new stepfunctions.StateMachine(this, 'ReframeCustomStateMachine', {
      stateMachineName: `${resourcePrefix}-reframe-custom`,
      definitionBody: stateMachineDefinition('reframe-custom'),
      definitionSubstitutions: {
        ClassifyCategoryHandlerArn: classifyCategoryHandler.functionArn,
        GraphicsOverlayHandlerArn: graphicsOverlayHandler.functionArn,
        GraphicsTemplatePrefix: graphicsTemplatePrefix,
        LottieTemplatesBucketName: lottieTemplatesBucket.bucketName,
        MimirDetailsHandlerArn: mimirDetailsHandler.functionArn,
        Partition: cdk.Aws.PARTITION,
        ReframeCustomCmafHandlerArn: reframeCustomCmafHandler.functionArn,
        ReframeCustomEiHandlerArn: reframeCustomEiHandler.functionArn,
        ReframeCustomMediaConvertHandlerArn: reframeCustomMediaConvertHandler.functionArn,
        ReframeCustomSceneAnalysisHandlerArn: reframeCustomSceneAnalysisHandler.functionArn,
        ReframeCustomStitchHandlerArn: reframeCustomStitchHandler.functionArn,
        ReframeCustomTileHandlerArn: reframeCustomTileHandler.functionArn,
        ReframeWithGraphicsStateMachineArn: reframeWithGraphicsStateMachine.stateMachineArn,
        ReframedVideoBucketName: outputBucket.bucketName,
        VerticalReframeHandlerArn: verticalReframeHandler.functionArn,
      },
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'ReframeCustomStateMachineLogs', {
          retention: logs.RetentionDays.ONE_MONTH,
        }),
        level: stepfunctions.LogLevel.ALL,
      },
    });
    // The definition is not a fromChainable graph, so grant what it calls. RCEmitFallbackMetric calls
    // cloudwatch:putMetricData (CallAwsService); RCInvokeFallback starts the
    // reframe-with-graphics state machine and waits for it (startExecution.sync),
    // which needs the execution and the Step Functions managed EventBridge rule.
    reframeCustomStateMachine.addToRolePolicy(new iam.PolicyStatement({
      actions: ['cloudwatch:putMetricData'],
      resources: ['*'],
    }));
    reframeCustomStateMachine.addToRolePolicy(new iam.PolicyStatement({
      actions: ['states:DescribeExecution', 'states:StopExecution'],
      resources: [this.formatArn({
        service: 'states',
        resource: 'execution',
        arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
        resourceName: `${this.splitArn(reframeWithGraphicsStateMachine.stateMachineArn, cdk.ArnFormat.COLON_RESOURCE_NAME).resourceName}*`,
      })],
    }));
    reframeCustomStateMachine.addToRolePolicy(new iam.PolicyStatement({
      actions: ['events:PutTargets', 'events:PutRule', 'events:DescribeRule'],
      resources: [this.formatArn({ service: 'events', resource: 'rule', resourceName: 'StepFunctionsGetEventsForStepFunctionsExecutionRule' })],
    }));

    // Grant state machine permissions
    reframeCustomCmafHandler.grantInvoke(reframeCustomStateMachine);
    reframeCustomEiHandler.grantInvoke(reframeCustomStateMachine);
    reframeCustomSceneAnalysisHandler.grantInvoke(reframeCustomStateMachine);
    reframeCustomMediaConvertHandler.grantInvoke(reframeCustomStateMachine);
    reframeCustomTileHandler.grantInvoke(reframeCustomStateMachine);
    reframeCustomStitchHandler.grantInvoke(reframeCustomStateMachine);
    mimirDetailsHandler.grantInvoke(reframeCustomStateMachine);
    classifyCategoryHandler.grantInvoke(reframeCustomStateMachine);
    graphicsOverlayHandler.grantInvoke(reframeCustomStateMachine);
    verticalReframeHandler.grantInvoke(reframeCustomStateMachine);

    reframeCustomStateMachine.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['cloudwatch:PutMetricData'],
      resources: ['*'],
    }));
    reframeWithGraphicsStateMachine.grantStartExecution(reframeCustomStateMachine);

    // Wire into mimir-handler
    reframeCustomStateMachine.grantStartExecution(mimirHandler);
    mimirHandler.addEnvironment('REFRAME_CUSTOM_STATE_MACHINE_ARN', reframeCustomStateMachine.stateMachineArn);

    // API Gateway route
    const reframeCustomResource = actionsResource.addResource('reframe-custom');
    reframeCustomResource.addMethod('POST', new apigateway.LambdaIntegration(mimirHandler));

    // SSM parameter for state machine ARN
    new ssm.StringParameter(this, 'ReframeCustomStateMachineArnParam', {
      parameterName: `${ssmRoot(this)}/reframe-custom/state-machine-arn`,
      stringValue: reframeCustomStateMachine.stateMachineArn,
      description: 'ARN of the ReframeCustom Step Functions state machine',
    });

    new cdk.CfnOutput(this, 'ReframeCustomStateMachineArn', {
      value: reframeCustomStateMachine.stateMachineArn,
      description: 'Step Functions state machine for Reframe Custom workflow',
    });

    new cdk.CfnOutput(this, 'ReframeCustomEndpoint', {
      value: api.url + 'actions/reframe-custom',
      description: 'Mimir Reframe Custom Action Endpoint URL',
    });

    // One failure alarm per state machine (failed or timed-out executions),
    // notifying the alarmTopicArn topic or a new topic with no subscriptions.
    // SagaFeedsStack adds the feeds ingestion machine's alarm on the same topic.
    const alarmTopic = createAlarmTopic(this, resourcePrefix);
    const alarmedStateMachines: [string, string, stepfunctions.IStateMachine | undefined][] = [
      ['SummarizeContent', 'summarize-content', processSummarizerStateMachine],
      ['ChapterizeContent', 'chapterize-content', processChapterizeStateMachine],
      ['RoughCutTimeline', 'rough-cut-timeline', roughCutStateMachine],
      ['StoryResearch', 'story-research', storyResearchStateMachine],
      ['SagaFeedsWebhook', 'saga-feeds-webhook', sagaFeedsWebhookProcessor],
      ['EmbedVideoContent', 'embed-video-content', embeddingStateMachine],
      ['VerticalReframe', 'vertical-reframe', verticalReframeStateMachine],
      ['ReframeWithGraphics', 'reframe-with-graphics', reframeWithGraphicsStateMachine],
      ['ReframeCustom', 'reframe-custom', reframeCustomStateMachine],
    ];
    for (const [id, key, stateMachine] of alarmedStateMachines) {
      if (stateMachine) addStateMachineFailureAlarm(this, `${id}FailedAlarm`, resourcePrefix, key, stateMachine, alarmTopic);
    }
    new cdk.CfnOutput(this, 'StateMachineAlarmTopicArn', {
      value: alarmTopic.topicArn,
      description: 'SNS topic the state machine failure alarms notify (subscribe to it to be told about failed runs)',
    });

    // Bedrock application inference profiles for the Lambdas that call Bedrock.
    const bedrockCallers: Array<[lambda.Function, string]> = [
      [summarizerHandler, 'summarizer-handler-infra'],
      [chapterizeHandler, 'chapterize-handler'],
      [storyResearchHandler, 'story-research-handler'],
      [classifyCategoryHandler, 'classify-category-handler'],
      [reframeCustomSceneAnalysisHandler, 'reframe-custom-scene-analysis-handler'],
    ];
    for (const [fn, key] of bedrockCallers) {
      for (const [k, v] of Object.entries(inferenceProfiles.envFor(`lambda:${key}`))) fn.addEnvironment(k, v);
    }

    // Register Mimir custom actions and webhooks (idempotent)
    const registerIntegrationsHandler = new lambda.Function(this, 'RegisterMimirIntegrations', {
      functionName: `${resourcePrefix}-register-mimir-integrations`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/register-mimir-integrations'),
      timeout: cdk.Duration.seconds(60),
      environment: {
        MIMIR_API_KEY_SECRET_ARN: mimirApiKeySecret.secretArn,
      },
    });
    grantSecretRead(mimirApiKeySecret, registerIntegrationsHandler);
    webhookTokenSecret.grantRead(registerIntegrationsHandler);

    // Built from the RestApi id rather than webhookApi.url so the custom resource
    // does not depend on the webhook Stage. That lets the Stage depend on the
    // custom resource (below): CloudFormation first puts the token header on the
    // Mimir webhooks, and only then deploys the Stage that starts enforcing it.
    // The old Stage ignores the extra header, so no webhook is rejected in between.
    const webhookApiBaseUrl = `https://${webhookApi.restApiId}.execute-api.${this.region}.${this.urlSuffix}/${webhookStageName}/`;

    const registerIntegrations = new cdk.CustomResource(this, 'MimirIntegrationsRegistration', {
      serviceToken: registerIntegrationsHandler.functionArn,
      properties: {
        MimirApiKeySecretArn: mimirApiKeySecret.secretArn,
        WebhookTokenSecretArn: webhookTokenSecret.secretArn,
        MimirBaseUrl: mimirApiBase,
        ActionsApiUrl: api.url + 'actions/',
        WebhookApiUrl: webhookApiBaseUrl,
        // '' = one unfiltered embed webhook; else one filtered webhook per value
        EmbeddingsFilter: embeddingsFilter ? JSON.stringify(embeddingsFilter) : '',
        EmbeddingsWebhookEnabled: String(enableEmbeddingsWebhook),
        // Force update on every deploy to keep URLs in sync
        DeployTimestamp: Date.now().toString(),
      },
    });
    webhookApi.deploymentStage.node.addDependency(registerIntegrations);

    // Outputs

    new cdk.CfnOutput(this, 'ApiBaseUrl', {
      value: api.url + 'actions/',
      description: 'Base URL for all Mimir Custom Actions',
    });

    new cdk.CfnOutput(this, 'SummarizerEndpoint', {
      value: api.url + 'actions/summarizer',
      description: 'Mimir Summarizer Custom Action Endpoint URL',
    });

    new cdk.CfnOutput(this, 'ChapterizeEndpoint', {
      value: api.url + 'actions/chapterize',
      description: 'Mimir Chapterize Custom Action Endpoint URL',
    });

    if (enableSagaFeeds) {
      new cdk.CfnOutput(this, 'ItemChangeWebhookEndpoint', {
        value: webhookApi.url + 'webhook/item-change',
        description: 'Item Change Webhook Endpoint URL',
      });

      new cdk.CfnOutput(this, 'ItemCreateWebhookEndpoint', {
        value: webhookApi.url + 'webhook/item-create',
        description: 'Item Create Webhook Endpoint URL',
      });
    }

    new cdk.CfnOutput(this, 'SagaActionsApiKeyArn', {
      value: sagaActionsApiKeySecret.secretArn,
      description: 'Secrets Manager ARN of the Saga actions x-api-key. Retrieve this value and set it in Saga Configure Auth (API key) when creating Saga custom actions.',
    });

    new cdk.CfnOutput(this, 'MimirApiKeyArn', {
      value: mimirApiKeySecret.secretArn,
      description: 'ARN of the Mimir API key (for us to authenticate with Mimir)',
    });

    // scripts/sync-api-key-secrets.js finds the secrets to fill through these outputs.
    new cdk.CfnOutput(this, 'SagaApiKeyArn', {
      value: sagaApiKeySecret.secretArn,
      description: 'ARN of the Saga API key secret',
    });

    new cdk.CfnOutput(this, 'SagaApiUrlArn', {
      value: sagaApiUrlSecret.secretArn,
      description: 'ARN of the Saga API URL secret',
    });

    // Export Mimir API key secret ARN to Parameter Store for cross-stack reference
    new ssm.StringParameter(this, 'MimirApiKeyArnParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/mimir-api-key-arn`,
      stringValue: mimirApiKeySecret.secretArn,
      description: 'ARN of the Mimir API key secret (for cross-stack reference)',
    });

    // Export Saga API key secret ARN to Parameter Store for cross-stack reference
    new ssm.StringParameter(this, 'SagaApiKeyArnParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/saga-api-key-arn`,
      stringValue: sagaApiKeySecret.secretArn,
      description: 'ARN of the Saga API key secret (for cross-stack reference)',
    });

    // Export Saga API URL secret ARN to Parameter Store for cross-stack reference
    new ssm.StringParameter(this, 'SagaApiUrlArnParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/saga-api-url-arn`,
      stringValue: sagaApiUrlSecret.secretArn,
      description: 'ARN of the Saga API URL secret (for cross-stack reference)',
    });

    // Export Vector Bucket name to Parameter Store for cross-stack reference
    new ssm.StringParameter(this, 'VectorBucketNameParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/vector-bucket-name`,
      stringValue: vectorBucket.vectorBucketName!,
      description: 'S3 Vector Bucket name (for cross-stack reference)',
    });

    // Export Video Staging Bucket name to Parameter Store for cross-stack reference
    new ssm.StringParameter(this, 'VideoStagingBucketNameParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/video-staging-bucket-name`,
      stringValue: videoStagingBucket.bucketName,
      description: 'Video staging bucket name (for cross-stack reference)',
    });

    // Export durable media-analysis bucket name (stability maps, etc.)
    new ssm.StringParameter(this, 'MediaAnalysisBucketNameParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/media-analysis-bucket-name`,
      stringValue: mediaAnalysisBucket.bucketName,
      description: 'Durable media-analysis bucket name (camera-stability maps, etc.)',
    });

    // Store webhook API base URL in Parameter Store for scripts
    new ssm.StringParameter(this, 'WebhookApiBaseUrlParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/webhook-api-base-url`,
      stringValue: webhookApi.url,
      description: 'Base URL of the Mimir Webhooks API Gateway',
    });

    // ARN (not value) of the webhook token, for scripts/create-mimir-webhook.sh
    new ssm.StringParameter(this, 'WebhookTokenSecretArnParameter', {
      parameterName: `${ssmRoot(this)}/infrastructure/webhook-token-secret-arn`,
      stringValue: webhookTokenSecret.secretArn,
      description: 'ARN of the secret Mimir sends in the x-mimir-webhook-token header',
    });

    new cdk.CfnOutput(this, 'OutputBucketName', {
      value: outputBucket.bucketName,
      description: 'S3 bucket for processed video outputs',
    });


    new cdk.CfnOutput(this, 'SummarizerStateMachineArn', {
      value: processSummarizerStateMachine.stateMachineArn,
      description: 'Step Functions state machine for content summarization workflow',
    });

    new cdk.CfnOutput(this, 'ChapterizeStateMachineArn', {
      value: processChapterizeStateMachine.stateMachineArn,
      description: 'Step Functions state machine for content chapterization workflow',
    });

    // For customer media bucket policies (README "Customer-owned S3 media").
    new cdk.CfnOutput(this, 'SummarizerHandlerRoleArn', {
      value: summarizerHandler.role!.roleArn,
      description: 'Role of the Summarize Lambda; grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'ChapterizeHandlerRoleArn', {
      value: chapterizeHandler.role!.roleArn,
      description: 'Role of the Chapterize Lambda; grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'VideoToS3HandlerRoleArn', {
      value: videoToS3Handler.role!.roleArn,
      description: 'Role of the video-to-s3 Lambda (HeadObject on the proxy or original for Embed and Rough Cut); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'TranscribeHandlerRoleArn', {
      value: transcribeHandler.role!.roleArn,
      description: 'Role of the Transcribe Lambda (Amazon Transcribe reads the proxy or original as this role); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'EmbeddingTriggerHandlerRoleArn', {
      value: embeddingTriggerHandler.role!.roleArn,
      description: 'Role of the embedding trigger Lambda (Bedrock reads the proxy or original as this role); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'LiveFlattenHandlerRoleArn', {
      value: liveFlattenHandler.role!.roleArn,
      description: 'Role of the live-flatten Lambda (reads the segments of a segmented live recording); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'VerticalReframeHandlerRoleArn', {
      value: verticalReframeHandler.role!.roleArn,
      description: 'Role of the Reframe Lambda (HeadObject on the original for Reframe and Reframe + Graphics); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'ReframeCustomCmafHandlerRoleArn', {
      value: reframeCustomCmafHandler.role!.roleArn,
      description: 'Role of the Reframe Custom CMAF Lambda (HeadObject on the original for the scene encodes); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'MediaConvertRoleArn', {
      value: mediaConvertRole.roleArn,
      description: 'MediaConvert service role (MediaConvert reads the original in place as this role for Reframe, Reframe + Graphics and Reframe Custom); grant it s3:GetObject in a media bucket policy that names roles',
    });

    new cdk.CfnOutput(this, 'RoughCutStateMachineArn', {
      value: roughCutStateMachine.stateMachineArn,
      description: 'Step Functions state machine for rough cut timeline generation',
    });

    new cdk.CfnOutput(this, 'GenerateVoEndpoint', {
      value: api.url + 'actions/generate-vo',
      description: 'Generate VO custom action (script + B-roll, no AI voice)',
    });

    new cdk.CfnOutput(this, 'GenerateVosotEndpoint', {
      value: api.url + 'actions/generate-vosot',
      description: 'Generate VOSOT custom action (VO + SOT interview clips + nat sound)',
    });

    new cdk.CfnOutput(this, 'GenerateAiVoEndpoint', {
      value: api.url + 'actions/generate-ai-vo',
      description: 'Generate AI VO custom action (synthesized narration)',
    });

    new cdk.CfnOutput(this, 'GeneratePackageEndpoint', {
      value: api.url + 'actions/generate-package',
      description: 'Generate Package custom action (full rough cut: B-roll + SOT + AI voice)',
    });

    if (sagaFeedItemsTable && sagaFeedsWebhookProcessor) {
      new cdk.CfnOutput(this, 'SagaFeedItemsTableName', {
        value: sagaFeedItemsTable.tableName,
        description: 'DynamoDB table for Saga feed items lookup',
      });

      new cdk.CfnOutput(this, 'SagaFeedsWebhookProcessorArn', {
        value: sagaFeedsWebhookProcessor.stateMachineArn,
        description: 'Step Functions Express workflow for Saga feeds webhook processing',
      });
    }

    new cdk.CfnOutput(this, 'ItemEmbedWebhookEndpoint', {
      value: webhookApi.url + 'webhook/item-embed',
      description: 'Item Embed Webhook Endpoint URL',
    });

    new cdk.CfnOutput(this, 'EmbeddingStateMachineArn', {
      value: embeddingStateMachine.stateMachineArn,
      description: 'Step Functions state machine for video embedding workflow',
    });

    new cdk.CfnOutput(this, 'ReframeWithGraphicsStateMachineArn', {
      value: reframeWithGraphicsStateMachine.stateMachineArn,
      description: 'Step Functions state machine for Reframe + Graphics workflow',
    });

    new cdk.CfnOutput(this, 'ReframeWithGraphicsEndpoint', {
      value: api.url + 'actions/reframe-with-graphics',
      description: 'Mimir Reframe + Graphics Custom Action Endpoint URL',
    });

    new cdk.CfnOutput(this, 'LottieTemplatesBucketName', {
      value: lottieTemplatesBucket.bucketName,
      description: 'S3 bucket for Lottie animation templates',
    });
  }
}
