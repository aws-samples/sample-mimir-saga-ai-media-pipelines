/**
 * Saga Custom Action Handler
 *
 * Handles custom action requests from Saga (story-level actions).
 * Saga payload format: { event, action, triggeredByUserId, story }
 * Auth: x-api-key header validated against API Gateway key secret.
 */

const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { SFNClient, StartExecutionCommand } = require('@aws-sdk/client-sfn');

const secretsClient = new SecretsManagerClient();

// JSON.stringify replacer for log lines: drops the query string of every URL,
// where a pre-signed URL carries its signature (X-Amz-*). Same as
// stripUrlQueries in lambda/*/source-media.js.
function stripUrlQueries(_key, value) {
  return typeof value === 'string' ? value.replace(/(https?:\/\/[^\s"?#]*)\?[^\s"#]*/gi, '$1?<query omitted>') : value;
}
const sfnClient = new SFNClient();

let cachedSagaActionsApiKey = null;

async function getSagaActionsApiKey() {
  if (cachedSagaActionsApiKey !== null) return cachedSagaActionsApiKey;
  const response = await secretsClient.send(
    new GetSecretValueCommand({ SecretId: process.env.SAGA_ACTIONS_API_KEY_SECRET_ARN })
  );
  // Secret is generated as JSON: { "apiKey": "..." }
  cachedSagaActionsApiKey = JSON.parse(response.SecretString).apiKey;
  return cachedSagaActionsApiKey;
}

const corsHeaders = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type,X-API-Key,Authorization',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
};

// Redact the shared auth key before logging. Saga sends it either as an
// `x-api-key` header or an `?apiKey=`/`?api-key=` query-string parameter, so
// logging the raw API Gateway event would leak the credential to CloudWatch.
function redactEventForLog(event) {
  const redacted = { ...event };
  if (event.headers) {
    redacted.headers = {};
    for (const [k, v] of Object.entries(event.headers)) {
      redacted.headers[k] = k.toLowerCase() === 'x-api-key' ? '***REDACTED***' : v;
    }
  }
  if (event.queryStringParameters) {
    redacted.queryStringParameters = { ...event.queryStringParameters };
    for (const k of ['apiKey', 'api-key']) {
      if (k in redacted.queryStringParameters) redacted.queryStringParameters[k] = '***REDACTED***';
    }
  }
  return redacted;
}

exports.handler = async (event) => {
  console.log('Saga action request:', JSON.stringify(redactEventForLog(event), stripUrlQueries, 2));

  try {
    // Authenticate the request via the shared x-api-key that Saga sends.
    // Configure this same value in Saga's "Configure Auth" dialog (Auth type:
    // API key) when creating each Saga custom action. The key is generated at
    // deploy time and stored in Secrets Manager (SagaActionsApiKey).
    const expectedApiKey = await getSagaActionsApiKey();
    // Saga sends the shared key. Prefer the x-api-key header, but also accept it
    // as an `apiKey` query-string parameter, since some Saga custom-action configs
    // can only append the key to the endpoint URL (not send a custom header).
    const headers = event.headers || {};
    const headerKey = Object.keys(headers).find(h => h.toLowerCase() === 'x-api-key');
    const qs = event.queryStringParameters || {};
    const requestApiKey = (headerKey && headers[headerKey]) || qs.apiKey || qs['api-key'];
    if (requestApiKey !== expectedApiKey) {
      console.error('Invalid or missing x-api-key');
      return {
        statusCode: 401,
        headers: corsHeaders,
        body: JSON.stringify({ message: 'Unauthorized', status: 'error' }),
      };
    }

    const body = JSON.parse(event.body);

    // Validate Saga payload
    if (body.event !== 'story' || !body.story) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({ message: 'Invalid Saga payload: expected event=story with story object', status: 'error' }),
      };
    }

    const storyId = body.story.mId || body.story.mRefId;
    if (!storyId) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({ message: 'No story ID found in payload', status: 'error' }),
      };
    }

    // Determine action from URL path
    const resourcePath = event.resource || event.requestContext?.resourcePath || '';
    const actionMatch = resourcePath.match(/\/(?:saga-actions|actions)\/([^\/]+)/);
    const actionType = actionMatch ? actionMatch[1] : 'unknown';
    console.log(`Saga action: ${actionType}, story: ${body.story.mTitle} (${storyId})`);

    // Rough-cut variants all run the SAME rough-cut state machine/agent; the
    // action only changes the "roughCutType", which the agent uses to select a
    // prompt/constraint profile (e.g. a stripped-down VO-only cut).
    // Map: action path -> rough cut type.
    const ROUGH_CUT_TYPES = {
      // Generate VO — script + B-roll for linear TV; anchor reads live. NEVER
      // synthesizes an AI voice.
      'generate-vo': 'vo',
      // Generate VOSOT — VO plus sound-on-tape interview clips + nat sound.
      // Anchor reads the VO live (no AI voice).
      'generate-vosot': 'vosot',
      // Generate AI VO — reporter-driven digital/social; DOES synthesize
      // narration. The only VO-family action that creates an AI voice.
      'generate-ai-vo': 'ai-vo',
      // Generate Package — the full rough cut (script + B-roll + SOT + AI voice).
      'generate-package': 'package',
    };

    let stateMachineArn;
    let roughCutType;
    if (actionType in ROUGH_CUT_TYPES) {
      stateMachineArn = process.env.ROUGH_CUT_STATE_MACHINE_ARN;
      roughCutType = ROUGH_CUT_TYPES[actionType];
    } else if (actionType === 'story-research') {
      stateMachineArn = process.env.STORY_RESEARCH_STATE_MACHINE_ARN;
    } else {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({ message: `Unknown saga action: ${actionType}`, status: 'error' }),
      };
    }

    const executionName = `${actionType}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const input = {
      storyId,
      sagaApiKeySecretArn: process.env.SAGA_API_KEY_SECRET_ARN,
      sagaApiUrlSecretArn: process.env.SAGA_API_URL_SECRET_ARN,
      // No mimirApiKey here: execution input is kept in execution history.
      // Downstream Lambdas read it from Secrets Manager (MIMIR_API_KEY_SECRET_ARN).
      story: body.story,
      triggeredByUserId: body.triggeredByUserId,
      actionType,
      // Only set for rough-cut actions; selects the agent's prompt/constraint profile.
      ...(roughCutType ? { roughCutType } : {}),
    };

    const result = await sfnClient.send(new StartExecutionCommand({
      stateMachineArn,
      name: executionName,
      input: JSON.stringify(input),
    }));

    console.log(`Started execution: ${result.executionArn}`);

    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({
        message: `Started ${actionType} for story: ${body.story.mTitle}`,
        status: 'success',
        executionArn: result.executionArn,
      }),
    };
  } catch (error) {
    // Stays 200 on purpose: Saga calls this endpoint from its own servers, and
    // what Saga shows a producer for a non-2xx answer is not documented or
    // observable from here (Mimir, by contrast, shows it as "Failed
    // triggering ..."; see mimir-handler). The error is logged here, and a run
    // that starts and then fails trips its state machine's failure alarm.
    console.error('Error:', error);
    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({ message: 'Error: ' + error.message, status: 'error' }),
    };
  }
};
