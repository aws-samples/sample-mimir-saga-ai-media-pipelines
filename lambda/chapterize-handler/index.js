const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');

const bedrockClient = new BedrockRuntimeClient();
const secretsClient = new SecretsManagerClient();
const s3Client = new S3Client();

const STAGING_BUCKET = process.env.VIDEO_STAGING_BUCKET;
const MODEL_ID = process.env.CHAPTERIZE_MODEL_ID || 'us.amazon.nova-pro-v1:0';
const { bedrockModelId, costWorkflow } = require('./cost-allocation');
const { NOVA_S3_VIDEO_MAX_BYTES, sourceMediaBucketPatterns, bucketAllowed, checkProxyInPlace, converseWithProxyFallback, stripUrlQueries } = require('./source-media');
const { TRANSCRIPT_ONLY_ERRORS, TRANSCRIPT_ONLY_MAX_CHARS, namedError, isLiveRecordingWithoutFlatFile, noVideoNoTranscriptError, noVideoLogText, parseTranscript, hms, segmentParts, recordingDuration, chaptersFromPicks } = require('./transcript-only');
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
 * Reads the transcript this execution's Transcribe fallback just produced, given
 * the exact S3 URI the state machine wrote (state field
 * transcribeStatus.transcriptS3Uri). Using the URI the state machine hands us — 
 * rather than re-fetching from Mimir — avoids a race with Mimir's async transcript
 * processing and ties us to exactly this execution's output. Returns
 * { text, segments } (transcript-only.js parseTranscript), or null when no
 * URI was provided or the object is missing.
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
 * Fetches the spoken-word transcript for an item from Mimir, if available. Looks
 * for Mimir's timedTranscriptUrl (a pre-signed URL) on the item details; if absent
 * re-fetches the item by id. The timed transcript is a JSON object of word entries
 * ({ content, startTime, endTime }). Returns { text, segments }
 * (transcript-only.js parseTranscript), or null when no transcript exists.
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
    return parseTranscript(await r.json());
  } catch (err) {
    console.warn(`Transcript fetch failed (non-fatal): ${err.message}`);
    return null;
  }
}

// Bedrock Converse supported video container formats. Anything else defaults to
// mp4 (our staged proxy is always mp4).
const BEDROCK_VIDEO_FORMATS = new Set(['mkv', 'mov', 'mp4', 'webm', 'flv', 'mpeg', 'mpg', 'wmv', 'three_gp']);
function videoFormatFromKey(key) {
  const ext = (key.split('.').pop() || '').toLowerCase();
  return BEDROCK_VIDEO_FORMATS.has(ext) ? ext : 'mp4';
}

/**
 * Resolves video to an S3 location accessible by Bedrock.
 *
 * 1. The Mimir proxy in place, when SourceMediaBucketArns is set and the
 *    pre-signed proxy URL is an S3 URL in a listed bucket (source-media.js).
 * 2. The customer's original object in S3 (Mimir ingest source fields). It
 *    is read in place when its bucket matches SourceMediaBucketArns (or no list
 *    is set), HeadObject succeeds (this role can read it) and it is within
 *    Nova's 1 GB S3 limit.
 * 3. Otherwise we stage the pre-signed Mimir proxy.
 */
async function resolveVideoLocation(itemDetails) {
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

  const bucket = itemDetails.ingestSourceS3Bucket || itemDetails.mimirDetails?.ingestSourceS3Bucket;
  const key = itemDetails.ingestSourceFullPath || itemDetails.mimirDetails?.ingestSourceFullPath;

  if (bucket && key) {
    if (!bucketAllowed(bucket, SOURCE_MEDIA_BUCKETS)) {
      console.log(`s3://${bucket} matches no SourceMediaBucketArns pattern, staging from proxy`);
    } else {
      try {
        const head = await s3Client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        if (head.ContentLength > NOVA_S3_VIDEO_MAX_BYTES) {
          console.log(`Original s3://${bucket}/${key} is ${(head.ContentLength / 1e9).toFixed(2)} GB, over Nova's 1 GB S3 video limit, staging from proxy`);
        } else {
          console.log(`Video accessible directly at s3://${bucket}/${key}`);
          return { bucket, key, source: 'direct-s3', format: videoFormatFromKey(key) };
        }
      } catch (err) {
        console.log(`Cannot access s3://${bucket}/${key} (${err.name}), staging from proxy`);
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
    // The handler chapterizes from the timed transcript instead, or fails
    // with noVideoNoTranscriptError.
    throw namedError('NoVideoFile', 'No video URL available (no proxy or highRes URL, and no accessible S3 location)');
  }

  console.log('Downloading video from Mimir proxy...');
  const videoResponse = await fetch(videoUrl);
  if (!videoResponse.ok) {
    throw new Error(`Failed to download video: ${videoResponse.status}`);
  }
  assertWithinNovaLimit(Number(videoResponse.headers?.get?.('content-length')), () => videoResponse.body?.cancel?.());

  const videoBuffer = Buffer.from(await videoResponse.arrayBuffer());
  assertWithinNovaLimit(videoBuffer.byteLength);
  console.log(`Video downloaded: ${(videoBuffer.byteLength / (1024 * 1024)).toFixed(1)} MB`);

  const key = `chapterize/${itemDetails.id}/${Date.now()}.mp4`;
  await s3Client.send(new PutObjectCommand({
    Bucket: STAGING_BUCKET,
    Key: key,
    Body: videoBuffer,
    ContentType: 'video/mp4'
  }));
  console.log(`Video staged to s3://${STAGING_BUCKET}/${key}`);

  return { bucket: STAGING_BUCKET, key, source: 'staged-from-proxy', format: 'mp4' };
}

exports.handler = async (event) => {
  console.log('Chapterize handler received:', JSON.stringify(event, stripUrlQueries, 2));

  try {
    const { itemDetails, mimirApiKey } = event;

    // Get video duration from Mimir metadata
    const videoDurationMs =
      itemDetails.mimirDetails?.technicalMetadata?.formData?.technical_media_duration ||
      itemDetails.mimirDetails?.mediaDuration ||
      0;
    console.log(`Video duration: ${videoDurationMs}ms (${(videoDurationMs / 1000).toFixed(1)}s)`);

    // Resolve video location. With no video Nova can read (NoVideoFile,
    // VideoTooLarge), chapters come from the timed transcript alone
    // (transcript-only mode).
    let firstLocation = null;
    let noVideo = null;
    try {
      firstLocation = await resolveVideoLocation(itemDetails);
      console.log(`Using video at: s3://${firstLocation.bucket}/${firstLocation.key} (source: ${firstLocation.source})`);
    } catch (err) {
      if (!TRANSCRIPT_ONLY_ERRORS.has(err.name)) throw err;
      noVideo = err;
      console.log(`No video Nova can read: ${noVideoLogText(itemDetails, err)}`);
    }

    // Fetch the spoken-word transcript (if any) so chapter boundaries can follow
    // topic changes in the dialogue, not just visual cuts. Prefer the transcript
    // this execution just generated (state machine hands us its exact S3 URI);
    // fall back to Mimir's stored transcript when Transcribe didn't run.
    const apiKey = mimirApiKey || await getMimirApiKey();
    const freshTranscriptUri = itemDetails.transcribeStatus?.transcriptS3Uri;
    const timed = (freshTranscriptUri && await readTranscriptFromS3Uri(freshTranscriptUri))
      || (await getTranscript(itemDetails, apiKey));
    const transcript = timed ? timed.text : null;
    const modelId = bedrockModelId(MODEL_ID, costWorkflow(event));

    if (noVideo) {
      if (!timed) throw noVideoNoTranscriptError(itemDetails, noVideo);
      if (!timed.segments.length) throw noVideoNoTranscriptError(itemDetails, noVideo, 'a transcript with no timestamps');
      return await chapterizeTranscriptOnly({ itemDetails, segments: timed.segments, modelId, reason: noVideo.name });
    }

    const transcriptExcerpt = transcript ? transcript.slice(0, 12000) : null;
    console.log(transcriptExcerpt
      ? `Transcript available: ${transcript.length} chars (using ${transcriptExcerpt.length})`
      : 'No transcript available — visual-only chapterization');

    // Build prompt with duration context
    const durationContext = videoDurationMs > 0
      ? `This video is ${(videoDurationMs / 1000).toFixed(1)} seconds long. All timestamps must be within 0 to ${videoDurationMs} milliseconds.`
      : 'Estimate timestamps based on the visual content.';

    // Calculate expected chapter count based on duration
    const durationSec = videoDurationMs > 0 ? videoDurationMs / 1000 : 120;
    const expectedChapters = Math.max(3, Math.min(12, Math.round(durationSec / 20)));

    const prompt = `Analyze this video and identify the major scene changes and topic transitions to create chapters.

${durationContext}

For each chapter, provide:
1. Start time in milliseconds
2. End time in milliseconds
3. A descriptive title (5-10 words)

GUIDELINES:
- This video is ${Math.round(durationSec)} seconds long — aim for roughly ${expectedChapters} chapters (approximately one chapter per 15-30 seconds of content)
- Only create a new chapter when there is a clear change in subject, location, speaker, or activity${transcriptExcerpt ? '\n- Use the transcript to detect topic changes in the spoken content and align chapter boundaries and titles to what is being said' : ''}
- For interviews: one chapter per topic discussed, NOT per camera angle or gesture
- For B-roll sequences: group related shots of the same subject/location into one chapter
- Each chapter should be at least 5 seconds long
- Titles should describe the CONTENT/TOPIC, not camera movements
- Use unique, descriptive titles — avoid repeating the same title

Return ONLY valid JSON in this exact format:
{
  "chapters": [
    {"startMs": 0, "endMs": 30000, "title": "Opening Remarks"},
    {"startMs": 30000, "endMs": 90000, "title": "Main Discussion"}
  ]
}`;

    // Assemble the Converse content: video first, then the transcript (if any),
    // then the instruction prompt.
    // Call Nova Pro via Converse API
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
          maxTokens: 2048,
          temperature: 0.2
        }
      };
    };

    console.log(`Calling Bedrock Converse with model: ${MODEL_ID} via ${modelId}`);
    const { response, location: videoLocation } = await converseWithProxyFallback({
      send: (input) => bedrockClient.send(new ConverseCommand(input)),
      inputFor,
      location: firstLocation,
      stageProxy: () => stageProxy(itemDetails),
    });
    const responseText = response.output?.message?.content?.[0]?.text || '';
    console.log('Response text:', responseText.substring(0, 500));

    // Parse chapters from JSON response
    let chapters = [];
    try {
      const jsonMatch = responseText.match(/\{[\s\S]*"chapters"[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        chapters = parsed.chapters || [];
        console.log(`Parsed ${chapters.length} chapters`);
      }
    } catch (parseError) {
      console.error('Failed to parse chapters:', parseError.message);
    }

    if (!chapters.length) {
      throw namedError('ChapterizeNoChapters',
        `No chapters could be extracted from the ${MODEL_ID} response for item ${itemDetails.id}: ${responseText.substring(0, 200)}`);
    }

    // Validate and clean chapters
    const rawCount = chapters.length;
    chapters = chapters.map((ch, i) => ({
      startMs: ch.startMs || 0,
      endMs: ch.endMs || videoDurationMs,
      title: ch.title || `Chapter ${i + 1}`
    }));

    if (videoDurationMs > 0) {
      chapters = chapters
        .filter(ch => ch.startMs < videoDurationMs)
        .map(ch => ({ ...ch, endMs: Math.min(ch.endMs, videoDurationMs) }))
        .filter(ch => (ch.endMs - ch.startMs) >= 500);
    }

    // Merge consecutive chapters with identical titles
    if (chapters.length > 1) {
      const merged = [chapters[0]];
      for (let i = 1; i < chapters.length; i++) {
        const prev = merged[merged.length - 1];
        const curr = chapters[i];
        
        if (prev.title === curr.title) {
          // Extend previous chapter to cover this one
          prev.endMs = curr.endMs;
        } else {
          merged.push(curr);
        }
      }
      chapters = merged;
    }

    console.log(`Generated ${chapters.length} chapters (from ${rawCount} raw, after merge)`);
    if (!chapters.length) {
      throw namedError('ChapterizeNoChapters',
        `All ${rawCount} chapters from the ${MODEL_ID} response for item ${itemDetails.id} fall outside the ${videoDurationMs} ms video`);
    }

    return {
      id: itemDetails.id,
      title: itemDetails.title,
      chapters,
      modelUsed: MODEL_ID,
      mode: 'video',
      videoSource: videoLocation.source,
      timestamp: new Date().toISOString()
    };

  } catch (error) {
    // Throw, so the state machine's catch marks this item failed. An empty
    // chapter list would end the run SUCCEEDED with nothing written.
    console.error('Error in chapterize handler:', error);
    throw error;
  }
};

/**
 * Transcript-only mode: chapters from the timed transcript alone, for an item
 * with no video Nova can read (`reason`: NoVideoFile or VideoTooLarge). The
 * model gets the numbered transcript segments and names the segment each
 * chapter starts at; chaptersFromPicks turns those into ordered, gapless
 * chapters from 0 to the recording's duration. A transcript over
 * TRANSCRIPT_ONLY_MAX_CHARS is sent in parts, each chaptered on its own.
 */
async function chapterizeTranscriptOnly({ itemDetails, segments, modelId, reason, maxChars = TRANSCRIPT_ONLY_MAX_CHARS }) {
  const { durationMs, source: durationSource } = recordingDuration(itemDetails, segments);
  const parts = segmentParts(segments, maxChars);
  // About one chapter per 6 minutes of a long recording, 3 to 40.
  const expected = Math.max(3, Math.min(40, Math.round(durationMs / 60000 / 6)));
  console.log(JSON.stringify({ action: 'transcript-only', mode: 'transcript-only', reason, itemId: itemDetails.id,
    liveRecordingWithoutFlatFile: isLiveRecordingWithoutFlatFile(itemDetails), durationMs, durationSource,
    segments: segments.length, parts: parts.length }));
  console.log(`Mode: transcript-only (${reason}) — chapterizing ${segments.length} transcript segments (${hms(durationMs)}, duration from ${durationSource}) in ${parts.length} part(s) with ${MODEL_ID} via ${modelId}`);

  const picks = [];
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    const share = parts.length > 1
      ? Math.max(1, Math.round(expected * (part.endMs - part.startMs) / Math.max(1, durationMs)))
      : expected;
    const where = parts.length > 1
      ? `This is part ${p + 1} of ${parts.length} of the transcript: segments ${part.from} to ${part.to}, ${hms(part.startMs)} to ${hms(part.endMs)}.`
      : `The transcript has segments 0 to ${part.to}.`;
    const prompt = `There is no video of this recording, only its timed transcript. The recording is ${hms(durationMs)} long. Each line below is one transcript segment: [segment index] start time (hh:mm:ss) and the words spoken.
${where}

Divide it into chapters at the main changes of topic (agenda items, a new subject, a new story or segment of a program). Aim for roughly ${share} chapter${share === 1 ? '' : 's'}${parts.length > 1 ? ' in this part' : ''}; a chapter should cover at least a minute of speech.
The first chapter starts at segment ${part.from}.
For each chapter give the index of the segment where it starts and a descriptive title (5-10 words) naming its topic. Use unique titles. Do not invent topics not in the transcript.

Transcript:
"""
${part.text}
"""

Return ONLY valid JSON in this exact format:
{
  "chapters": [
    {"startSegment": ${part.from}, "title": "Call to Order and Roll Call"},
    {"startSegment": ${part.from + 1}, "title": "Public Comment on the Budget"}
  ]
}`;
    const response = await bedrockClient.send(new ConverseCommand({
      modelId,
      messages: [{ role: 'user', content: [{ text: prompt }] }],
      inferenceConfig: { maxTokens: 4096, temperature: 0.2 },
    }));
    const responseText = response.output?.message?.content?.[0]?.text || '';
    console.log(`Response text (part ${p + 1}/${parts.length}):`, responseText.substring(0, 500));
    try {
      const jsonMatch = responseText.match(/\{[\s\S]*"chapters"[\s\S]*\}/);
      const found = jsonMatch ? JSON.parse(jsonMatch[0]).chapters || [] : [];
      // Only starts inside this part; the part's first segment always opens a chapter.
      const inPart = found.filter((c) => Number(c?.startSegment) >= part.from && Number(c?.startSegment) <= part.to);
      if (inPart.length && !inPart.some((c) => Number(c.startSegment) === part.from)) {
        inPart.unshift({ startSegment: part.from, title: inPart[0].title });
      }
      picks.push(...inPart);
    } catch (parseError) {
      console.error(`Failed to parse chapters (part ${p + 1}/${parts.length}):`, parseError.message);
    }
  }

  const chapters = chaptersFromPicks(picks, segments, durationMs);
  console.log(`Generated ${chapters.length} chapters from ${picks.length} picks (transcript-only)`);
  if (!chapters.length) {
    throw namedError('ChapterizeNoChapters',
      `No chapters could be extracted from the ${MODEL_ID} response for item ${itemDetails.id} (transcript-only, ${segments.length} segments, ${durationMs} ms)`);
  }
  return {
    id: itemDetails.id,
    title: itemDetails.title,
    chapters,
    modelUsed: MODEL_ID,
    mode: 'transcript-only',
    modeReason: reason,
    videoSource: 'none',
    durationMs,
    durationSource,
    transcriptParts: parts.length,
    timestamp: new Date().toISOString()
  };
}

exports.chapterizeTranscriptOnly = chapterizeTranscriptOnly;
