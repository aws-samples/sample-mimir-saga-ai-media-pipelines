const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');

const bedrockClient = new BedrockRuntimeClient();
const secretsClient = new SecretsManagerClient();
const s3Client = new S3Client();

const STAGING_BUCKET = process.env.VIDEO_STAGING_BUCKET;
const AWS_ACCOUNT_ID = process.env.AWS_ACCOUNT_ID || '';
const MODEL_ID = process.env.SUMMARIZER_MODEL_ID || 'us.amazon.nova-pro-v1:0';
const { bedrockModelId, costWorkflow } = require('./cost-allocation');
const { NOVA_S3_VIDEO_MAX_BYTES, sourceMediaBucketPatterns, bucketAllowed, checkProxyInPlace, converseWithProxyFallback, stripUrlQueries } = require('./source-media');
const { TRANSCRIPT_ONLY_ERRORS, TRANSCRIPT_ONLY_MAX_CHARS, namedError, isLiveRecordingWithoutFlatFile, noVideoNoTranscriptError, noVideoLogText, parseTranscript, splitText } = require('./transcript-only');
const lw = require('./live-windows');
const SOURCE_MEDIA_BUCKETS = sourceMediaBucketPatterns();

const MIMIR_BASE_URL = process.env.MIMIR_API_BASE || 'https://us.mjoll.no';

let cachedMimirApiKey = null;

async function getMimirApiKey() {
  if (cachedMimirApiKey) return cachedMimirApiKey;
  const response = await secretsClient.send(
    new GetSecretValueCommand({ SecretId: process.env.MIMIR_API_KEY_SECRET_ARN })
  );
  cachedMimirApiKey = response.SecretString;
  return cachedMimirApiKey;
}

/**
 * Reads the transcript that the state machine's Transcribe fallback just produced,
 * given the exact S3 URI it wrote (state field transcribeStatus.transcriptS3Uri,
 * from the poll step).
 *
 * Using the URI the state machine hands us — rather than re-fetching from Mimir —
 * avoids a race: PublishTranscript PUTs the transcript to Mimir immediately before
 * this handler runs, and Mimir may not have generated the pre-signed
 * timedTranscriptUrl yet. It also ties us to exactly this execution's output, so a
 * stale transcript from a previous run can never be picked up. Returns
 * { text, segments } (transcript-only.js parseTranscript), or null when
 * Transcribe didn't run this execution (no URI provided) or the object is missing.
 */
async function readTranscriptFromS3Uri(s3Uri) {
  const match = (s3Uri || '').match(/^s3:\/\/([^/]+)\/(.+)$/);
  if (!match) return null;
  const [, bucket, key] = match;
  try {
    const resp = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return parseTranscript(JSON.parse(await resp.Body.transformToString()));
  } catch (err) {
    if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) return null;
    console.warn(`Transcript read from ${s3Uri} failed (non-fatal): ${err.message}`);
    return null;
  }
}

/**
 * Fetches the spoken-word transcript for an item, if available, so the summary
 * can reflect what is said in addition to what is shown.
 *
 * Looks for Mimir's timedTranscriptUrl (a pre-signed URL) on the item details;
 * if absent, re-fetches the item from Mimir. The timed transcript is a JSON
 * object of word entries ({ content, startTime, endTime }). Returns
 * { text, segments } (transcript-only.js parseTranscript), or null when no
 * transcript exists.
 */
async function getTranscript(itemDetails, apiKey) {
  let url = itemDetails.mimirDetails?.timedTranscriptUrl || itemDetails.timedTranscriptUrl;

  if (!url && itemDetails.id && apiKey) {
    try {
      const r = await fetch(`${MIMIR_BASE_URL}/api/v1/items/${itemDetails.id}`, {
        headers: { 'Accept': 'application/json', 'x-mimir-cognito-id-token': `Bearer ${apiKey}` },
      });
      if (r.ok) url = (await r.json()).timedTranscriptUrl;
    } catch (err) {
      console.warn(`Transcript URL lookup failed (non-fatal): ${err.message}`);
    }
  }

  if (!url) return null;

  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    // Mimir timed transcript format: { "0": { content, startTime, endTime }, ... }
    return parseTranscript(await r.json());
  } catch (err) {
    console.warn(`Transcript fetch failed (non-fatal): ${err.message}`);
    return null;
  }
}

/**
 * Determines if a video is already in our S3 account or needs to be staged.
 * 
 * If the item has an S3 URI in our account, use it directly.
 * Otherwise, download from Mimir proxy URL and stage to our bucket.
 * 
 * Returns { bucket, key } for the video location.
 */
// Bedrock Converse supported video container formats. Anything else defaults to
// mp4 (our staged proxy is always mp4).
const BEDROCK_VIDEO_FORMATS = new Set(['mkv', 'mov', 'mp4', 'webm', 'flv', 'mpeg', 'mpg', 'wmv', 'three_gp']);
function videoFormatFromKey(key) {
  const ext = (key.split('.').pop() || '').toLowerCase();
  return BEDROCK_VIDEO_FORMATS.has(ext) ? ext : 'mp4';
}

async function resolveVideoLocation(itemDetails) {
  // 1. The Mimir proxy in place, when SourceMediaBucketArns is set and the
  //    pre-signed proxy URL is an S3 URL in a listed bucket (source-media.js).
  const proxy = await checkProxyInPlace({
    proxyUrl: itemDetails.proxyUrl,
    consumer: 'nova-video',
    patterns: SOURCE_MEDIA_BUCKETS,
    head: (Bucket, Key) => s3Client.send(new HeadObjectCommand({ Bucket, Key })),
  });
  if (proxy.inPlace) {
    console.log(`Proxy readable in place at s3://${proxy.bucket}/${proxy.key}`);
    return { bucket: proxy.bucket, key: proxy.key, source: 'proxy-in-place', format: videoFormatFromKey(proxy.key) };
  }
  if (SOURCE_MEDIA_BUCKETS.length > 0) console.log(`Not reading the proxy in place: ${proxy.reason}`);

  // 2. The customer's original object in S3. Mimir reports it via the ingest
  // source fields (surfaced by mimir-details-handler). The original is read in
  // place when its bucket matches SourceMediaBucketArns (or no list is set),
  // HeadObject succeeds (this role can read it) and it is within Nova's 1 GB S3
  // limit. 3. Otherwise we stage the pre-signed Mimir proxy.
  const bucket = itemDetails.ingestSourceS3Bucket || itemDetails.mimirDetails?.ingestSourceS3Bucket;
  const key = itemDetails.ingestSourceFullPath || itemDetails.mimirDetails?.ingestSourceFullPath;

  if (bucket && key) {
    if (!bucketAllowed(bucket, SOURCE_MEDIA_BUCKETS)) {
      console.log(`s3://${bucket} matches no SourceMediaBucketArns pattern, will stage from proxy`);
    } else {
      try {
        const head = await s3Client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        if (head.ContentLength > NOVA_S3_VIDEO_MAX_BYTES) {
          console.log(`Original s3://${bucket}/${key} is ${(head.ContentLength / 1e9).toFixed(2)} GB, over Nova's 1 GB S3 video limit, will stage from proxy`);
        } else {
          console.log(`Video accessible directly at s3://${bucket}/${key}`);
          return { bucket, key, source: 'direct-s3', format: videoFormatFromKey(key) };
        }
      } catch (err) {
        console.log(`Cannot access s3://${bucket}/${key} directly (${err.name}), will stage from proxy`);
      }
    }
  }

  return stageProxy(itemDetails);
}

// Nova reads a video from S3 up to 1 GB: a larger proxy is not staged
// (VideoTooLarge), and the handler uses the transcript alone.
function assertWithinNovaLimit(bytes, abort = () => {}) {
  if (!(bytes > NOVA_S3_VIDEO_MAX_BYTES)) return;
  abort();
  throw namedError('VideoTooLarge', `a video over Nova's 1 GB S3 video limit (${(bytes / 1e9).toFixed(2)} GB)`);
}

// Download from the Mimir proxy URL and stage to our S3 bucket.
async function stageProxy(itemDetails) {
  const videoUrl = itemDetails.proxyUrl || itemDetails.highResUrl;
  if (!videoUrl) {
    // The handler summarizes from the transcript instead, or fails with
    // noVideoNoTranscriptError.
    throw namedError('NoVideoFile', 'No video URL available (no proxy or highRes URL, and no accessible S3 location)');
  }

  console.log('Downloading video from Mimir proxy URL...');
  const videoResponse = await fetch(videoUrl);
  if (!videoResponse.ok) {
    throw new Error(`Failed to download video: ${videoResponse.status} ${videoResponse.statusText}`);
  }
  assertWithinNovaLimit(Number(videoResponse.headers?.get?.('content-length')), () => videoResponse.body?.cancel?.());

  const videoBuffer = Buffer.from(await videoResponse.arrayBuffer());
  assertWithinNovaLimit(videoBuffer.byteLength);
  const videoSizeMB = (videoBuffer.byteLength / (1024 * 1024)).toFixed(1);
  console.log(`Video downloaded: ${videoSizeMB} MB`);

  // Stage to our S3 bucket
  const key = `summarizer/${itemDetails.id}/${Date.now()}.mp4`;
  await s3Client.send(new PutObjectCommand({
    Bucket: STAGING_BUCKET,
    Key: key,
    Body: videoBuffer,
    ContentType: 'video/mp4'
  }));
  console.log(`Video staged to s3://${STAGING_BUCKET}/${key}`);

  return { bucket: STAGING_BUCKET, key, source: 'staged-from-proxy', format: 'mp4', videoSizeMB };
}

exports.handler = async (event) => {
  console.log('Summarizer handler received:', JSON.stringify(event, stripUrlQueries, 2));
  
  try {
    const { itemDetails, mimirApiKey } = event;
    const contentType = itemDetails.itemType;
    
    if (contentType !== 'video') {
      // The state machine sends only video items here. Return no summary text,
      // so nothing can be written over the item's description.
      return {
        id: itemDetails.id,
        title: itemDetails.title,
        itemType: contentType,
        status: 'skipped',
        reason: `Summarization for ${contentType} items is not supported`,
        timestamp: new Date().toISOString()
      };
    }

    // One window of a segmented live recording (the state machine's
    // FlattenLiveWindows Map): notes on that window, for the final summary.
    if (event.liveWindow) return await summarizeLiveWindow(event);

    // Resolve video location (direct S3 or stage from Mimir). With no video
    // Nova can read (NoVideoFile, VideoTooLarge), the summary is written from
    // the transcript alone (transcript-only mode). A segmented live recording
    // comes with the state machine's live branch result instead
    // (live-windows.js liveFlatState): one flattened MP4, several windows, or
    // transcript-only with the reason.
    const live = lw.liveFlatState(itemDetails);
    let firstLocation = null;
    let noVideo = null;
    let noVideoReason = null;
    let noVideoDetail = null;
    if (live && live.mode === 'single') {
      firstLocation = live.location;
      console.log(`Using video at: s3://${firstLocation.bucket}/${firstLocation.key} (source: ${firstLocation.source})`);
    } else if (live && live.mode === 'fallback') {
      noVideo = namedError('NoVideoFile', `no flattened video (${live.reason})`);
      noVideoReason = live.reason;
      noVideoDetail = live.detail;
      console.log(`No flattened live video: ${live.reason}: ${live.detail}`);
    } else if (!live) {
      try {
        firstLocation = await resolveVideoLocation(itemDetails);
        console.log(`Using video at: s3://${firstLocation.bucket}/${firstLocation.key} (source: ${firstLocation.source})`);
      } catch (err) {
        if (!TRANSCRIPT_ONLY_ERRORS.has(err.name)) throw err;
        noVideo = err;
        console.log(`No video Nova can read: ${noVideoLogText(itemDetails, err)}`);
      }
    }

    // Fetch the spoken-word transcript (if any) so the summary reflects both
    // what is shown and what is said. Cap length to keep the prompt bounded.
    // The state machine ensures a transcript exists in Mimir before invoking this
    // handler (running AWS Transcribe and publishing it back when needed), so we
    // simply read whatever transcript is available. Falls back to visual-only.
    const apiKey = mimirApiKey || await getMimirApiKey();
    // Prefer the transcript this execution just generated — the state machine
    // hands us its exact S3 URI. Fall back to Mimir's stored transcript when
    // Transcribe didn't run (the item already had one).
    const freshTranscriptUri = itemDetails.transcribeStatus?.transcriptS3Uri;
    const timed = (freshTranscriptUri && await readTranscriptFromS3Uri(freshTranscriptUri))
      || (await getTranscript(itemDetails, apiKey));
    const transcript = timed ? timed.text : null;
    const modelId = bedrockModelId(MODEL_ID, costWorkflow(event));

    if (noVideo) {
      if (!transcript) throw noVideoNoTranscriptError(itemDetails, noVideo);
      return await summarizeTranscriptOnly({ itemDetails, transcript, modelId, reason: noVideoReason || noVideo.name, detail: noVideoDetail });
    }
    if (live && live.mode === 'windows') {
      return await summarizeFromWindows({ itemDetails, windows: live.windows, modelId, usedTranscript: !!transcript });
    }

    const transcriptExcerpt = transcript ? transcript.slice(0, 12000) : null;
    console.log(transcriptExcerpt
      ? `Transcript available: ${transcript.length} chars (using ${transcriptExcerpt.length})`
      : 'No transcript available — visual-only summary');

    // Build the prompt. When a transcript is present, ask the model to combine
    // spoken content with the visuals; otherwise fall back to a visual summary.
    const prompt = `Provide a concise summary of this video content suitable for a media asset management system. Include:
1. A brief description of the main subject/topic (1-2 sentences)${transcriptExcerpt ? ', drawing on both what is said (transcript) and what is shown (video)' : ''}
2. Key points or statements made${transcriptExcerpt ? ' (from the transcript)' : ''}, and key visual elements/activities shown
3. Any text overlays, graphics, or lower-thirds visible
4. The general tone and style (news report, interview, B-roll, etc.)

Keep the summary under 200 words. Do not invent facts not supported by the video or transcript.
Write plain text for a metadata field: no Markdown (no headings, bold or bullet symbols).`;

    // Assemble the Converse content: video first, then the transcript (if any),
    // then the instruction prompt.
    // The workflow's tagged application inference profile when configured
    // (cost allocation), else MODEL_ID (modelId above); modelUsed still
    // reports MODEL_ID.
    const inputFor = (location) => {
      const content = [
        { video: { format: location.format || 'mp4', source: { s3Location: { uri: `s3://${location.bucket}/${location.key}` } } } },
      ];
      if (transcriptExcerpt) {
        content.push({ text: `Transcript of the spoken audio:\n"""\n${transcriptExcerpt}\n"""` });
      }
      content.push({ text: prompt });
      return {
        modelId,
        messages: [{ role: 'user', content }],
        inferenceConfig: {
          maxTokens: 1024,
          temperature: 0.3
        }
      };
    };

    console.log(`Calling Bedrock Converse with model: ${MODEL_ID} via ${modelId}`);
    let converse;
    try {
      converse = await converseWithProxyFallback({
        send: (input) => bedrockClient.send(new ConverseCommand(input)),
        inputFor,
        location: firstLocation,
        stageProxy: () => stageProxy(itemDetails),
      });
    } catch (err) {
      // A flattened live window Nova will not read: the transcript instead.
      if (live && live.mode === 'single' && transcript && err.name === 'ValidationException') {
        console.warn(`Bedrock rejected the flattened live video (${err.name}): using the transcript alone`);
        return await summarizeTranscriptOnly({ itemDetails, transcript, modelId, reason: 'LiveVideoRejected', detail: `${err.name}: ${String(err.message).slice(0, 300)}` });
      }
      throw err;
    }
    const { response, location: videoLocation } = converse;
    
    const summary = (response.output?.message?.content?.[0]?.text || '').trim();
    if (!summary) {
      // Never hand an empty or placeholder text to UpdateMimirWithSummary: it
      // would overwrite the item's description.
      throw namedError('SummaryEmpty', `Model ${MODEL_ID} returned no summary text for item ${itemDetails.id}`);
    }
    console.log('Summary generated successfully, length:', summary.length);

    return {
      id: itemDetails.id,
      title: itemDetails.title,
      itemType: contentType,
      summary,
      modelUsed: MODEL_ID,
      mode: 'video',
      videoSource: videoLocation.source,
      usedTranscript: !!transcriptExcerpt,
      ...(live ? { liveWindows: 1 } : {}),
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    // Throw, so the state machine's catch marks this item failed and nothing is
    // written to Mimir. A returned payload would be PATCHed into the description.
    console.error('Error in summarizer handler:', error);
    throw error;
  }
};

const PLAIN_TEXT = 'Write plain text for a metadata field: no Markdown (no headings, bold or bullet symbols).';

async function converseText(modelId, text, maxTokens) {
  const response = await bedrockClient.send(new ConverseCommand({
    modelId,
    messages: [{ role: 'user', content: [{ text }] }],
    inferenceConfig: { maxTokens, temperature: 0.3 },
  }));
  return (response.output?.message?.content?.[0]?.text || '').trim();
}

/**
 * Transcript-only mode: the summary from the transcript alone, for an item
 * with no video Nova can read (`reason`: NoVideoFile or VideoTooLarge). A
 * transcript over TRANSCRIPT_ONLY_MAX_CHARS is summarized part by part, then
 * the part notes are summarized into one text.
 */
async function summarizeTranscriptOnly({ itemDetails, transcript, modelId, reason, detail, maxChars = TRANSCRIPT_ONLY_MAX_CHARS }) {
  const parts = splitText(transcript, maxChars);
  console.log(JSON.stringify({ action: 'transcript-only', mode: 'transcript-only', reason, ...(detail ? { detail } : {}), itemId: itemDetails.id,
    liveRecordingWithoutFlatFile: isLiveRecordingWithoutFlatFile(itemDetails), transcriptChars: transcript.length, parts: parts.length }));
  console.log(`Mode: transcript-only (${reason}) — summarizing ${transcript.length} transcript chars in ${parts.length} part(s) with ${MODEL_ID} via ${modelId}`);

  let source = parts[0];
  let sourceLabel = 'Transcript of the recording';
  if (parts.length > 1) {
    const notes = [];
    for (let i = 0; i < parts.length; i++) {
      const note = await converseText(modelId, `Transcript, part ${i + 1} of ${parts.length}, of one recording:
"""
${parts[i]}
"""

List the main topics, statements and decisions in this part in at most 150 words. Do not invent facts not in the transcript. ${PLAIN_TEXT}`, 1024);
      if (note) notes.push(`Part ${i + 1}: ${note}`);
    }
    source = notes.join('\n\n');
    sourceLabel = `Notes on the ${parts.length} consecutive parts of the transcript of the recording`;
  }

  const summary = await converseText(modelId, `${sourceLabel}:
"""
${source}
"""

There is no video of this recording, only its transcript. Provide a concise summary of the recording suitable for a media asset management system. Include:
1. A brief description of the main subject/topic (1-2 sentences)
2. Key points, statements or decisions made
3. The general type of recording (meeting, news report, interview, etc.)

Keep the summary under 200 words. Do not invent facts not supported by the transcript, and do not describe visuals.
${PLAIN_TEXT}`, 1024);
  if (!summary) {
    throw namedError('SummaryEmpty', `Model ${MODEL_ID} returned no summary text for item ${itemDetails.id} (transcript-only)`);
  }
  console.log('Summary generated successfully (transcript-only), length:', summary.length);
  return {
    id: itemDetails.id,
    title: itemDetails.title,
    itemType: itemDetails.itemType,
    summary,
    modelUsed: MODEL_ID,
    mode: 'transcript-only',
    modeReason: reason,
    ...(detail ? { modeDetail: detail } : {}),
    videoSource: 'none',
    usedTranscript: true,
    transcriptParts: parts.length,
    timestamp: new Date().toISOString()
  };
}

exports.summarizeTranscriptOnly = summarizeTranscriptOnly;

/**
 * One window of a segmented live recording: notes (at most 150 words) from
 * the window's flattened MP4 and its slice of the transcript. Returns the
 * window with its notes; the final SummarizeContent call joins them.
 */
async function summarizeLiveWindow(event) {
  const { itemDetails, liveWindow: w, mimirApiKey } = event;
  const modelId = bedrockModelId(MODEL_ID, costWorkflow(event));
  const timed = await getTranscript(itemDetails, mimirApiKey || await getMimirApiKey());
  const slice = timed ? lw.transcriptSlice(timed.segments, w) : '';
  const total = Number(event.windowCount) || 0;
  const content = [
    { video: { format: 'mp4', source: { s3Location: { uri: `s3://${w.bucket}/${w.key}` } } } },
  ];
  if (slice) content.push({ text: `Transcript of the spoken audio in this window (times from the start of the window):\n"""\n${slice}\n"""` });
  content.push({ text: `This video is window ${w.index + 1}${total ? ` of ${total}` : ''} of one long recording, from ${lw.clock(w.startMs)} to ${lw.clock(w.endMs)}.
List the main topics, statements, decisions and what is shown in this window in at most 150 words${slice ? ', drawing on both the transcript and the video' : ''}. Do not invent facts not supported by the video or transcript. ${PLAIN_TEXT}` });
  console.log(JSON.stringify({ action: 'live-window', step: 'summarize', itemId: itemDetails.id, window: w.index, startMs: w.startMs, endMs: w.endMs,
    key: w.key, transcriptChars: slice.length }));
  const response = await bedrockClient.send(new ConverseCommand({
    modelId,
    messages: [{ role: 'user', content }],
    inferenceConfig: { maxTokens: 1024, temperature: 0.3 },
  }));
  const notes = (response.output?.message?.content?.[0]?.text || '').trim();
  return { index: w.index, startMs: w.startMs, endMs: w.endMs, bucket: w.bucket, key: w.key, rendition: w.rendition, cacheHit: w.cacheHit, notes };
}

/**
 * The summary of a segmented live recording from its windows' notes, in one
 * text call.
 */
async function summarizeFromWindows({ itemDetails, windows, modelId, usedTranscript }) {
  const notes = windows.filter((w) => w.notes)
    .map((w) => `Window ${w.index + 1} (${lw.clock(w.startMs)} to ${lw.clock(w.endMs)}): ${w.notes}`);
  if (!notes.length) {
    throw namedError('SummaryEmpty', `Model ${MODEL_ID} returned no notes for any of the ${windows.length} windows of item ${itemDetails.id}`);
  }
  console.log(JSON.stringify({ action: 'live-window', step: 'summarize-final', itemId: itemDetails.id, windows: windows.length, notes: notes.length }));
  const summary = await converseText(modelId, `Notes on the ${windows.length} consecutive windows of one recording, each written from that window's video and transcript:
"""
${notes.join('\n\n')}
"""

Provide a concise summary of the whole recording suitable for a media asset management system. Include:
1. A brief description of the main subject/topic (1-2 sentences)
2. Key points, statements or decisions made, and key visual elements
3. The general type of recording (meeting, news report, interview, etc.)

Keep the summary under 200 words. Do not invent facts not supported by the notes.
${PLAIN_TEXT}`, 1024);
  if (!summary) {
    throw namedError('SummaryEmpty', `Model ${MODEL_ID} returned no summary text for item ${itemDetails.id} (${windows.length} live windows)`);
  }
  return {
    id: itemDetails.id,
    title: itemDetails.title,
    itemType: itemDetails.itemType,
    summary,
    modelUsed: MODEL_ID,
    mode: 'video-windows',
    videoSource: 'live-flat',
    usedTranscript,
    liveWindows: windows.length,
    timestamp: new Date().toISOString()
  };
}

exports.summarizeFromWindows = summarizeFromWindows;
