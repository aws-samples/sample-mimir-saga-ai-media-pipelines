const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');

const secretsClient = new SecretsManagerClient();
// Set by the stack from MimirInstance (lib/mimir-api-base.ts); us when unset.
const MIMIR_BASE_URL = process.env.MIMIR_API_BASE || 'https://us.mjoll.no';
let cachedMimirApiKey = null;

// JSON.stringify replacer for log lines: drops the query string of every URL,
// where a pre-signed URL carries its signature (X-Amz-*). Same as
// stripUrlQueries in lambda/*/source-media.js.
function stripUrlQueries(_key, value) {
  return typeof value === 'string' ? value.replace(/(https?:\/\/[^\s"?#]*)\?[^\s"#]*/gi, '$1?<query omitted>') : value;
}

async function getMimirApiKey() {
  if (cachedMimirApiKey) return cachedMimirApiKey;
  
  const response = await secretsClient.send(
    new GetSecretValueCommand({ SecretId: process.env.MIMIR_API_KEY_SECRET_ARN })
  );
  cachedMimirApiKey = response.SecretString;
  return cachedMimirApiKey;
}

// Thrown while Mimir has no usable item yet: a 404 for an item it is still
// ingesting or, when the caller sets requireRendition, an item with neither a
// highRes nor a proxy URL. Step Functions matches on error.name, so a caller can
// retry on 'MimirItemNotReady' alone.
class MimirItemNotReady extends Error {
  constructor(message) {
    super(message);
    this.name = 'MimirItemNotReady';
  }
}

async function getMimirItemDetails(apiKey, itemId) {
  const url = `${MIMIR_BASE_URL}/api/v1/items/${itemId}`;
  
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Accept': 'application/json',
      'x-mimir-cognito-id-token': `Bearer ${apiKey}`
    }
  });
  
  if (response.status === 404) {
    throw new MimirItemNotReady(`Mimir item ${itemId} not found (404); it may still be ingesting`);
  }
  if (!response.ok) {
    throw new Error(`Mimir API error: ${response.status} ${response.statusText}`);
  }
  
  return await response.json();
}

exports.handler = async (event) => {
  console.log('Getting Mimir details for item:', event.id);
  
  try {
    const mimirApiKey = event.mimirApiKey || await getMimirApiKey();
    const details = await getMimirItemDetails(mimirApiKey, event.id);
    
    console.log('Mimir API response:', JSON.stringify(details, stripUrlQueries, 2));
    
    // Normalise technical_media_duration onto a stable top-level field so
    // Step Functions `.$:` references never hard-fail on items whose
    // technicalMetadata is still being populated by Mimir's ingest pipeline.
    // Mimir reports media duration in MILLISECONDS; keep that unit here and
    // let callers divide if they need seconds.
    const technicalDurationMs = details?.technicalMetadata?.formData?.technical_media_duration;
    const videoDurationMs = typeof technicalDurationMs === 'number' ? technicalDurationMs : 0;

    // Full resolution when Mimir has it, else the proxy. A new item can have
    // its proxy before its highRes.
    const sourceVideoUri = details.highRes || details.proxy || '';
    const rendition = details.highRes ? 'highRes' : details.proxy ? 'proxy' : 'none';
    console.log(`Mimir item ${event.id}: source rendition ${rendition}`);
    // Opt-in: other callers (the embedding poll loop, saga feeds) handle an item
    // with no renditions yet themselves and must keep getting a normal result.
    if (event.requireRendition && !sourceVideoUri) {
      throw new MimirItemNotReady(`Mimir item ${event.id} has no highRes or proxy URL yet`);
    }

    return {
      ...event,
      proxyUrl: details.proxy,
      highRes: details.highRes,
      highResUrl: details.highRes,
      thumbnailUrl: details.thumbnail,
      sourceVideoUri,
      // Which rendition sourceVideoUri is: 'highRes', 'proxy' or 'none'.
      sourceRendition: rendition,
      ingestSourceS3Bucket: details.ingestSourceS3Bucket || '',
      ingestSourceFullPath: details.ingestSourceFullPath || '',
      sourceFileLocation: details.sourceFileLocation || details.source?.scheme || '',
      videoDurationMs,
      mimirDetails: details
    };
  } catch (error) {
    console.error('Error getting Mimir details:', error);
    throw error;
  }
};
