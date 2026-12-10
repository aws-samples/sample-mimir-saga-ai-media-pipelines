# Mimir Custom Actions API Guide

This API Gateway supports multiple custom actions for Mimir and Saga. The current structure allows you to easily add new custom actions.

## Current API Structure

All actions are `POST` routes on the `Mimir Custom Actions API` (stage `prod`) in the `<prefix>-CoreStack` stack (`MSAI-CoreStack` with the default `productName`).

- **Base URL**: `https://<api-id>.execute-api.<region>.amazonaws.com/prod/actions/` (stack output `ApiBaseUrl`)
- **Mimir actions** (handled by `lambda/mimir-handler`, authenticated with the Mimir user's ID token):
  - **Summarizer Action**: `POST /actions/summarizer`
  - **Chapterize Action**: `POST /actions/chapterize`
  - **Reframe Actions**: `POST /actions/reframe-9-16`, `POST /actions/reframe-1-1`, `POST /actions/reframe-4-5` (and `POST /actions/vertical-reframe`, see below)
  - **Reframe + Graphics Action**: `POST /actions/reframe-with-graphics`
  - **Reframe Custom Action**: `POST /actions/reframe-custom`
- **Saga actions** (handled by `lambda/saga-action-handler`, authenticated with the shared `SagaActionsApiKey`):
  - **Rough Cut Actions**: `POST /actions/generate-vo`, `POST /actions/generate-vosot`, `POST /actions/generate-ai-vo`, `POST /actions/generate-package`
  - **Story Research Action**: `POST /actions/story-research`

The Mimir webhooks (`/webhook/item-embed`, `/webhook/item-change`, `/webhook/item-create`) are on a separate `Mimir Webhooks API`; see [Webhook Authentication](README.md#webhook-authentication) in the README.

## Adding New Custom Actions

To add a new custom action, follow these steps:

### 1. Create Lambda Function

If the new Mimir action only starts a Step Functions execution, the shortest path is to add a `case` for it to the `switch (actionType)` in `lambda/mimir-handler/index.js` and point the new route at the existing `mimirHandler` (step 2). `mimir-handler` already verifies the caller's token, and the action name is read from the route path (`/actions/<action>`).

For a separate handler, create a new Lambda function in the `lambda/` directory. It must verify the Mimir user's token itself before doing any work (see [Authentication](#authentication)):

```javascript
// lambda/your-new-action/index.js
//
// Copy validateMimirUserToken, checkTenant and ForbiddenError from
// lambda/mimir-handler/index.js, and add "aws-jwt-verify" to this
// Lambda's package.json.
const corsHeaders = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type,X-API-Key,Authorization',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
};

exports.handler = async (event) => {
  // Don't log the raw event: the body carries the caller's ID token (userToken).
  console.log('Received request for new action:', event.resource);
  
  try {
    const body = JSON.parse(event.body);
    const { items, userToken, actionData, userId, userEmail } = body;

    // Authenticate first: 401 for a bad token, 403 for another tenant.
    try {
      checkTenant(await validateMimirUserToken(userToken));
    } catch (authErr) {
      const forbidden = authErr instanceof ForbiddenError;
      return {
        statusCode: forbidden ? 403 : 401,
        headers: corsHeaders,
        body: JSON.stringify({ message: forbidden ? 'Forbidden' : 'Unauthorized', status: 'error' }),
      };
    }
    
    // Your custom action logic here
    
    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({
        message: 'Custom action completed successfully',
        status: 'success',
        itemsToProcess: items.length
      })
    };
    
  } catch (error) {
    console.error('Error processing request:', error);
    // A non-2xx answer makes Mimir show "Failed triggering <action>: <message>".
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({
        message: 'Error processing action: ' + error.message,
        status: 'error'
      })
    };
  }
};
```

A new Saga (story) action goes in `lambda/saga-action-handler/index.js` instead: add the path to `ROUGH_CUT_TYPES` or to the `else if` chain that picks the state machine. That handler checks the shared `SagaActionsApiKey`.

### 2. Update Infrastructure Stack

Add the new Lambda function and endpoint to `lib/infrastructure-stack.ts`:

```typescript
// Add after `actionsResource` is defined (below the existing mimirHandler Lambda function)
const yourNewActionHandler = new lambda.Function(this, 'YourNewActionHandler', {
  functionName: `${resourcePrefix}-your-new-action-handler`,
  runtime: lambda.Runtime.NODEJS_24_X,
  handler: 'index.handler',
  code: lambda.Code.fromAsset('lambda/your-new-action'),
  timeout: cdk.Duration.seconds(30),
  environment: {
    // The token checks copied from mimir-handler read these
    MIMIR_ALLOWED_ISSUER: mimirAllowedIssuer,
    MIMIR_ALLOWED_AUDIENCE: mimirAllowedAudience,
    MIMIR_ALLOWED_TENANT: mimirAllowedTenant,
    // Add any other environment variables your action needs
  },
});

// Add the API Gateway endpoint
const yourNewActionResource = actionsResource.addResource('your-new-action');
yourNewActionResource.addMethod('POST', new apigateway.LambdaIntegration(yourNewActionHandler));
```

If you added a `case` to `mimir-handler` instead, add only the route, with `new apigateway.LambdaIntegration(mimirHandler)`, and pass your state machine's ARN to `mimirHandler` with `addEnvironment` and `grantStartExecution`, as the existing reframe routes do.

### 3. Register the Action in Mimir

Mimir actions are registered in Mimir on every deploy by the `MimirIntegrationsRegistration` custom resource. Add an entry to the `customActions` array in `registerCustomActions()` in `lambda/register-mimir-integrations/index.js`:

```javascript
{
  label: 'Your New Action',
  tooltip: 'What the action does',
  url: `${actionsApiUrl}your-new-action`,
  externalId: 'your-new-action',
  icon: '',
  includeJWT: true, // required: the handler authenticates with this token
  allowedBy: { type: 'everyone' },
  mdfSchemas: null,
  metadataEnabled: false
}
```

Also add the `externalId` to `ourExternalIds` in `deleteCustomActions()`, so the action is removed from Mimir when the stack is deleted. Saga actions are not registered automatically; create them in the Saga web UI (see [Saga Custom Actions](README.md#saga-custom-actions-manual-one-time-setup) in the README).

### 4. Add Output (Optional)

Add an output for the new endpoint:

```typescript
new cdk.CfnOutput(this, 'YourNewActionEndpoint', {
  value: api.url + 'actions/your-new-action',
  description: 'Your New Custom Action Endpoint URL',
});
```

### 5. Deploy

Deploy the updated infrastructure from the repository root:

```bash
./deploy.sh
```

`deploy.sh` builds the project, derives the Mimir token issuer and audience, and deploys the five stacks in order. A plain `npx cdk deploy MSAI-CoreStack` skips the issuer lookup, so pass `MimirAllowedIssuer` and `MimirAllowedAudience` yourself; with a blank issuer every Mimir action returns `401`.

## Current Endpoints

### Summarizer Action
- **Endpoint**: `POST /actions/summarizer`
- **Description**: Generates summaries for content using Amazon Nova Pro (`us.amazon.nova-pro-v1:0`). Runs Amazon Transcribe first when a video or audio item has no Mimir transcript (`EnableTranscribeFallback`, on by default)
- **Handler**: `lambda/mimir-handler/index.js` → `SummarizeContent` State Machine (`<prefix>-summarize-content`)
- **Supported Items**: Video, audio, and text items
- **Mimir action**: **Summarize** (registered automatically)

### Chapterize Action
- **Endpoint**: `POST /actions/chapterize`
- **Description**: Generates transcript-informed chapter markers for video content using Amazon Nova Pro
- **Handler**: `lambda/mimir-handler/index.js` → `ChapterizeContent` State Machine (`<prefix>-chapterize-content`)
- **Supported Items**: Video items only
- **Mimir action**: **Chapterize** (registered automatically)

### Reframe Actions
- **Endpoints**: `POST /actions/reframe-9-16`, `POST /actions/reframe-1-1`, `POST /actions/reframe-4-5`
- **Description**: Smart crops video to 9:16, 1:1 or 4:5 with AWS Elemental MediaConvert Smart Cropping (us-west-2), and creates a new Mimir item with the result
- **Handler**: `lambda/mimir-handler/index.js` → `VerticalReframe` State Machine (`<prefix>-vertical-reframe`), with `aspectRatio` set from the path
- **Supported Items**: Video items only
- **Mimir actions**: **Reframe 9:16**, **Reframe 1:1**, **Reframe 4:5** (registered automatically)
- `POST /actions/vertical-reframe` is still routed and behaves like `reframe-9-16`, but is not registered as a Mimir action

### Reframe + Graphics Action
- **Endpoint**: `POST /actions/reframe-with-graphics`
- **Description**: Smart crops video to 9:16, 1:1 and 4:5 and composites a Lottie motion-graphics overlay (AI-chosen category and headline) on each
- **Handler**: `lambda/mimir-handler/index.js` → `ReframeWithGraphics` State Machine (`<prefix>-reframe-with-graphics`), one execution per item
- **Supported Items**: Video items only
- **Mimir action**: **Reframe + Graphics** (registered automatically), with a metadata form whose values arrive in `actionData`:

  | Field key | Type | Effect |
  |---|---|---|
  | `title` | text | Overrides the AI headline; blank keeps the AI value |
  | `summary` | text | Overrides the AI summary; blank keeps the AI value |
  | `gfx_template` | choice | Overrides the AI category: `BREAKING NEWS`, `ENTERTAINMENT NEWS`, `LOCAL NEWS`, `NATIONAL NEWS`, `NEWS & POLITICS`, `SPORTS`, `WEATHER`, `WORLD NEWS` |
  | `toa` | checkbox | Burns in captions only when `true` |

- **Templates**: `templates/<GraphicsTemplatePrefix>-1080x1920-9x16.json`, `-1080x1080-1x1.json` and `-1080x1350-4x5.json` in the Lottie templates bucket (`GraphicsTemplatePrefix` defaults to `graphics-overlay`)

### Reframe Custom Action
- **Endpoint**: `POST /actions/reframe-custom`
- **Description**: Per-scene 9:16 reframe: detects scenes with Amazon Rekognition, chooses a CROP or TILE layout per scene, and adds the graphics overlay. Falls back to the Reframe + Graphics workflow when the CMAF conversion or the Elemental Inference step fails; a failed scene encode fails the run with `ReframeCustom.SceneEncodeFailed`
- **Handler**: `lambda/mimir-handler/index.js` → `ReframeCustom` State Machine (`<prefix>-reframe-custom`, ARN also in SSM `/fonn-custom-actions/reframe-custom/state-machine-arn`), one execution per item
- **Supported Items**: Video items only
- **Mimir action**: **Reframe Custom** (registered automatically)

### Rough Cut Actions
- **Endpoints**: `POST /actions/generate-vo`, `POST /actions/generate-vosot`, `POST /actions/generate-ai-vo`, `POST /actions/generate-package` (stack outputs `GenerateVoEndpoint`, `GenerateVosotEndpoint`, `GenerateAiVoEndpoint`, `GeneratePackageEndpoint`)
- **Description**: Generates a rough cut timeline from a Saga story using AgentCore. All four start the same state machine; the path only sets `roughCutType`, which selects the agent's profile:

  | Path | `roughCutType` | Output |
  |---|---|---|
  | `generate-vo` | `vo` | Script + B-roll for an anchor to read live. No AI voice |
  | `generate-vosot` | `vosot` | VO plus sound-on-tape interview clips and natural sound. No AI voice |
  | `generate-ai-vo` | `ai-vo` | Script + B-roll with narration synthesized by Amazon Polly |
  | `generate-package` | `package` | The full rough cut: script, B-roll, SOT and AI voice |

- **Handler**: `lambda/saga-action-handler/index.js` → `RoughCutTimeline` State Machine (`<prefix>-rough-cut-timeline`)
- **Supported Items**: Saga stories with video assets
- **Saga action**: create one per path in the Saga web UI, with Types = `Story`

### Story Research Action
- **Endpoint**: `POST /actions/story-research` (stack output `StoryResearchEndpoint`)
- **Description**: Generates AI research notes for a story (scripts, key facts, interview questions, angles) with Amazon Nova Pro and writes them to the story's Research instance in Saga
- **Handler**: `lambda/saga-action-handler/index.js` → `StoryResearch` State Machine (`<prefix>-story-research`)
- **Supported Items**: Saga stories
- **Saga action**: create it in the Saga web UI, with Types = `Story`

## State Machine Workflows

### Summarizer Workflow (`SummarizeContent`)
1. Store input variables
2. Process items in parallel (max 3 concurrent)
3. For each supported item:
   - Get Mimir item details
   - If a video or audio item has no Mimir transcript, run Amazon Transcribe and publish the transcript to Mimir
   - Call Amazon Nova Pro for summarization
   - Update original Mimir item with generated summary

### Chapterize Workflow (`ChapterizeContent`)
1. Store input variables
2. Process items in parallel (max 3 concurrent)
3. For each video item:
   - Get Mimir item details
   - If the item has no Mimir transcript, run Amazon Transcribe and publish the transcript to Mimir
   - Call Amazon Nova Pro for chapter detection
   - Update Mimir item with timed metadata chapters

### Rough Cut Workflow (`RoughCutTimeline`)
1. Gather story context from the Saga API (`GatherStoryContext`)
2. Reuse each asset's Mimir transcript, or transcribe it with Amazon Transcribe (`TranscribeAssets`)
3. Classify the clips (`ClassifyAssets`)
4. Embed any assets that have no embeddings yet (`EnsureEmbeddings`)
5. Invoke the AgentCore rough cut agent and wait for its callback (`InvokeRoughCutAgent`): script analysis → source material → voice-over (AI VO and Package only) → timeline assembly
6. The agent creates the Mimir Cutter timeline and writes the script to a Saga linear instance

## Example Request Format

Mimir custom actions should expect the following request format from Mimir:

```json
{
  "items": [
    {
      "id": "item-id",
      "itemType": "video",
      "title": "Item title",
      "metadata": {
        // Item metadata
      }
    }
  ],
  "userToken": "<Mimir user's Cognito ID token>",
  "actionData": {
    // Values from the action's metadata form, if it has one
  },
  "userId": "user-id",
  "userEmail": "user@example.com"
}
```

`items` must be an array, or `mimir-handler` returns `400`. `userToken` is present only when the action is registered with `includeJWT: true`.

Saga custom actions receive the Saga story payload instead:

```json
{
  "event": "story",
  "action": { },
  "triggeredByUserId": "user-id",
  "story": {
    "mId": "story-id",
    "mTitle": "Story title"
    // Other story fields
  }
}
```

`saga-action-handler` returns `400` unless `event` is `story` and `story` has an `mId` (or `mRefId`).

## Response Format

Custom actions return responses in this format:

```json
{
  "message": "Started processing 1 items with summarizer action",
  "status": "success|error",
  "executionArn": "arn:aws:states:...",
  "itemsToProcess": 1,
  "actionType": "summarizer"
}
```

- Reframe + Graphics and Reframe Custom start one execution per item and return `executions` (an array of `{ "itemId", "executionArn" }`) instead of `executionArn` and `itemsToProcess`.
- When no item qualifies (for example no video items), the response is `status: "success"` with `processedItems: []`.
- Saga actions return `message`, `status` and `executionArn`.
- Errors return `message` and `status: "error"`, with status code `400` (bad body or unknown action), `401` (authentication failed) or `403` (wrong Mimir tenant). After the request was accepted, a Mimir action returns `502` when Step Functions refused to start the run and `500` for any other error; Mimir shows both as "Failed triggering <action>: <message>". A Saga action still returns `200` with `status: "error"` there, because what Saga shows for a non-2xx answer is not known.

## Authentication

There is no API Gateway API key on these routes; each handler authenticates the request itself.

- **Mimir actions** (`mimir-handler`): Mimir sends the user's Cognito ID token as `userToken` in the request body (`includeJWT`). The handler verifies its signature and expiry, that the issuer equals `MimirAllowedIssuer`, the audience (`MimirAllowedAudience`, when set) and the `mimir:tenant_id` claim (`MimirAllowedTenant`, when set). A failed token check returns `401`; another tenant returns `403`. While `MimirAllowedIssuer` is blank, every request returns `401`. See [Mimir custom action authentication](README.md#mimir-custom-action-authentication) in the README.
- **Saga actions** (`saga-action-handler`): the request must carry the shared key in the `x-api-key` header or as an `apiKey` (or `api-key`) query parameter, for example `.../prod/actions/generate-package?apiKey=<key>`. The key is generated at deploy time in the `SagaActionsApiKey` secret in AWS Secrets Manager (JSON field `apiKey`; ARN in the `SagaActionsApiKeyArn` stack output). A missing or wrong key returns `401`.
