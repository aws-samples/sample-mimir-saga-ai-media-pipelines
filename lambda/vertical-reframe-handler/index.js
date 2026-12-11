/**
 * Vertical Reframe Handler
 * 
 * Creates a MediaConvert job with Smart Cropping (Elemental Inference) to
 * convert landscape video to vertical (9:16) format.
 * 
 * MediaConvert with Smart Cropping is only available in us-west-2.
 */

const { MediaConvertClient, CreateJobCommand, GetJobCommand } = require('@aws-sdk/client-mediaconvert');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, CopyObjectCommand } = require('@aws-sdk/client-s3');
const { costWorkflow, jobTags } = require('./cost-allocation');
const { sourceMediaBucketPatterns, checkInPlace, parseS3HttpUrl } = require('./source-media');
const { chooseUploadLocation, folderParentsOf, fetchUploadLocations, sourceOf } = require('./upload-location');

// MediaConvert must run in us-west-2 for Smart Cropping
const MEDIACONVERT_REGION = 'us-west-2';
const mediaConvertClient = new MediaConvertClient({ region: MEDIACONVERT_REGION });
const s3Client = new S3Client();
const secretsClient = new SecretsManagerClient();

const STAGING_BUCKET = process.env.VIDEO_STAGING_BUCKET;
const OUTPUT_BUCKET = process.env.OUTPUT_BUCKET;
const MEDIACONVERT_ROLE_ARN = process.env.MEDIACONVERT_ROLE_ARN;
const MEDIACONVERT_QUEUE_ARN = process.env.MEDIACONVERT_QUEUE_ARN || '';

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
 * The Mimir rendition this item renders from, read in place from a customer
 * media bucket (SourceMediaBucketArns), or null. The rendition is the one the
 * download below would fetch: highRes, else the proxy when there is no highRes
 * yet (never the 720p proxy instead of an existing highRes). Its URL must be an
 * S3 URL (parseS3HttpUrl) in a listed bucket, in a format MediaConvert reads,
 * and HeadObject must succeed. A blank pattern list returns null with no
 * HeadObject and no log line, so the item is handled exactly as before.
 */
async function originalInPlace(itemDetails) {
  const patterns = sourceMediaBucketPatterns();
  if (patterns.length === 0) return null;
  const rendition = itemDetails.highResUrl ? 'highRes' : 'proxy';
  const parsed = parseS3HttpUrl(itemDetails.highResUrl || itemDetails.proxyUrl);
  if (!parsed) {
    console.log(`Not reading the ${rendition} in place: its URL is not an S3 URL`);
    return null;
  }
  const check = await checkInPlace({
    ...parsed,
    consumer: 'mediaconvert',
    patterns,
    head: (Bucket, Key) => s3Client.send(new HeadObjectCommand({ Bucket, Key })),
  });
  if (!check.inPlace) {
    console.log(`Not reading the ${rendition} in place: ${check.reason}`);
    return null;
  }
  console.log(`Reading the ${rendition} in place at s3://${parsed.bucket}/${parsed.key} (source: direct-s3)`);
  return { bucket: parsed.bucket, key: parsed.key, source: 'direct-s3' };
}

/**
 * Resolves video to an S3 location: the original in place when it can be
 * read there, else a copy downloaded from Mimir into the staging bucket.
 * forceStage skips both in-place paths: the state machine sets it to retry
 * once with the downloaded copy after a MediaConvert job on the in-place
 * original ended in ERROR.
 */
async function resolveVideoLocation(itemDetails, { forceStage = false } = {}) {
  const s3Location = itemDetails.mimirDetails?.storage?.s3?.uri
    || itemDetails.mimirDetails?.media?.original?.s3Uri;

  if (!forceStage && s3Location && s3Location.startsWith('s3://')) {
    const parsed = s3Location.replace('s3://', '').split('/');
    const bucket = parsed[0];
    const key = parsed.slice(1).join('/');
    try {
      await s3Client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      console.log(`Video accessible directly at s3://${bucket}/${key}`);
      return { bucket, key, source: 'direct-s3' };
    } catch (err) {
      console.log(`Cannot access s3://${bucket}/${key} (${err.name}), staging from proxy`);
    }
  }

  if (!forceStage) {
    const inPlace = await originalInPlace(itemDetails);
    if (inPlace) return inPlace;
  }

  // Prefer highRes (full resolution) over proxy (720p) for better quality
  // and to avoid overlay size mismatch errors
  const videoUrl = itemDetails.highResUrl || itemDetails.proxyUrl;
  if (!videoUrl) {
    // A segmented live recording, for example, has neither.
    throw new Error(`Mimir item ${itemDetails.id} has no video file to reframe (no highRes or proxy URL, for example a segmented live recording)`);
  }
  const source = itemDetails.highResUrl ? 'staged-from-highres' : 'staged-from-proxy';

  console.log(`Downloading video from Mimir (${source === 'staged-from-highres' ? 'highRes' : 'proxy'})...`);
  const videoResponse = await fetch(videoUrl);
  if (!videoResponse.ok) {
    throw new Error(`Failed to download video: ${videoResponse.status}`);
  }

  const videoBuffer = Buffer.from(await videoResponse.arrayBuffer());
  console.log(`Video downloaded: ${(videoBuffer.byteLength / (1024 * 1024)).toFixed(1)} MB`);

  const key = `vertical-reframe/input/${itemDetails.id}/${Date.now()}.mp4`;
  await s3Client.send(new PutObjectCommand({
    Bucket: STAGING_BUCKET,
    Key: key,
    Body: videoBuffer,
    ContentType: 'video/mp4'
  }));
  console.log(`Video staged to s3://${STAGING_BUCKET}/${key} (source: ${source})`);

  return { bucket: STAGING_BUCKET, key, source };
}

/**
 * Derives a clean base filename from a Mimir originalFileName.
 * e.g. 'IMG_0683.MOV' → 'IMG_0683'
 *      'breaking-news.mp4' → 'breaking-news'
 */
function baseFilename(originalFileName) {
  if (!originalFileName) return 'video';
  return originalFileName.replace(/\.[^/.]+$/, '');
}

/**
 * Creates a MediaConvert smart-crop job (pass 1 of 2).
 * Output key: {itemId}/smart-crop/{basename}_{aspect}.mp4
 */
/**
 * Output size for an aspect ratio. An aspect ratio the map does not list is
 * refused with UnsupportedAspectRatio instead of silently rendering at 9:16
 * size; the state machine's catch then fails that item by name.
 */
// Every aspect ratio both size maps below list (keys only).
const SUPPORTED_ASPECT_RATIOS = { '9:16': true, '1:1': true, '4:5': true, '16:9': true };

function dimensionsFor(aspectRatioMap, aspectRatio) {
  if (!Object.prototype.hasOwnProperty.call(aspectRatioMap, aspectRatio)) {
    const err = new Error(`Aspect ratio ${JSON.stringify(aspectRatio)} is not supported. Supported: ${Object.keys(aspectRatioMap).join(', ')}`);
    err.name = 'UnsupportedAspectRatio';
    throw err;
  }
  return aspectRatioMap[aspectRatio];
}

async function createSmartCropJob(inputBucket, inputKey, outputBucket, itemId, originalFileName, aspectRatio = '9:16', fullCanvas = false, tags = {}) {
  const inputS3Uri = `s3://${inputBucket}/${inputKey}`;
  const aspectSuffix = aspectRatio.replace(':', '-');
  const base = baseFilename(originalFileName);

  // MediaConvert output path strategy:
  // Destination is treated as a KEY PREFIX — MediaConvert always appends the container
  // extension (.mp4). So pass the stem without extension as Destination,
  // and compute the actual output URI by appending .mp4 ourselves.
  const outputStem = `s3://${outputBucket}/${itemId}/smart-crop/${base}_${aspectSuffix}`;
  const outputS3Uri = `${outputStem}.mp4`;

  // Two sizing modes:
  //
  // Native (default) — for the standalone Vertical Reframe action: output at the
  // source's native height so smart-crop crops horizontally WITHOUT upscaling.
  // For a 1920x1080 source, 9:16 = 608x1080. Cropping to native height preserves
  // true sharpness (these deliverables intentionally do not upscale).
  //
  // Full canvas — for the Reframe + Graphics action: output at the full social
  // canvas (9:16 = 1080x1920) so the video fills the frame and the full-size
  // motion-graphics overlay composited in pass 2 fits the input. This upscales
  // the crop, which is the expected behavior for social posts (platforms expect
  // 1080x1920 and upscale sub-spec frames on playback anyway).
  const nativeMap = {
    '9:16': { width: 608,  height: 1080 },
    '1:1':  { width: 1080, height: 1080 },
    '4:5':  { width: 864,  height: 1080 },
    '16:9': { width: 1920, height: 1080 },
  };
  const fullCanvasMap = {
    '9:16': { width: 1080, height: 1920 },
    '1:1':  { width: 1080, height: 1080 },
    '4:5':  { width: 1080, height: 1350 },
    '16:9': { width: 1920, height: 1080 },
  };
  const aspectRatioMap = fullCanvas ? fullCanvasMap : nativeMap;
  const dimensions = dimensionsFor(aspectRatioMap, aspectRatio);
  console.log(`Smart crop ${aspectRatio} (${fullCanvas ? 'full-canvas' : 'native'}): ${dimensions.width}x${dimensions.height} -> ${outputS3Uri}`);

  const jobSettings = {
    Role: MEDIACONVERT_ROLE_ARN,
    Settings: {
      TimecodeConfig: { Source: 'ZEROBASED' },
      Inputs: [{
        FileInput: inputS3Uri,
        TimecodeSource: 'ZEROBASED',
        AudioSelectors: { 'Audio Selector 1': { DefaultSelection: 'DEFAULT' } },
        VideoSelector: {},
      }],
      OutputGroups: [{
        Name: 'File Group',
        OutputGroupSettings: {
          Type: 'FILE_GROUP_SETTINGS',
          FileGroupSettings: { Destination: outputStem },
        },
        Outputs: [{
          ContainerSettings: { Container: 'MP4', Mp4Settings: {} },
          VideoDescription: {
            Width: dimensions.width,
            Height: dimensions.height,
            CodecSettings: {
              Codec: 'H_264',
              H264Settings: {
                RateControlMode: 'QVBR',
                QvbrSettings: { QvbrQualityLevel: 7 },
                MaxBitrate: 8000000,
                FramerateControl: 'INITIALIZE_FROM_SOURCE',
              },
            },
            ScalingBehavior: 'SMART_CROP',
          },
          AudioDescriptions: [{
            CodecSettings: {
              Codec: 'AAC',
              AacSettings: { Bitrate: 128000, CodingMode: 'CODING_MODE_2_0', SampleRate: 48000 },
            },
          }],
        }],
      }],
    },
    UserMetadata: { itemId, workflow: 'smart-crop', aspectRatio },
  };

  if (MEDIACONVERT_QUEUE_ARN) jobSettings.Queue = MEDIACONVERT_QUEUE_ARN;
  // Cost allocation tags (deployment tags + workflow tag); none when unset.
  if (Object.keys(tags).length) jobSettings.Tags = tags;

  console.log('Creating MediaConvert smart-crop job...');
  const response = await mediaConvertClient.send(new CreateJobCommand(jobSettings));
  console.log(`Smart-crop job created: ${response.Job.Id}`);

  return {
    jobId: response.Job.Id,
    status: response.Job.Status,
    outputUri: outputS3Uri,
  };
}

/**
 * Checks the status of a MediaConvert job.
 */
async function checkJobStatus(jobId, itemId, title, outputUri, aspectRatio) {
  const response = await mediaConvertClient.send(new GetJobCommand({ Id: jobId }));
  return {
    jobId: response.Job.Id,
    status: response.Job.Status,
    errorMessage: response.Job.ErrorMessage || null,
    id: itemId,
    title: title,
    outputUri: outputUri,
    aspectRatio: aspectRatio
  };
}

/**
 * Creates a MediaConvert compositing job (pass 2 of 2).
 * Applies a MOV overlay (qtrle+argb) to an already smart-cropped video.
 * Output key: {itemId}/composited/{basename}_{aspect}.mp4
 */
/**
 * Stage a VTT file from a pre-signed URL to S3 so MediaConvert can read it.
 * Returns the S3 URI of the staged VTT, or null if staging fails.
 */
async function stageVttToS3(vttUrl, outputBucket, itemId) {
  if (!vttUrl) return null;
  try {
    const response = await fetch(vttUrl);
    if (!response.ok) {
      console.log(`VTT fetch failed: ${response.status}`);
      return null;
    }
    const vttContent = await response.text();
    if (!vttContent || vttContent.trim().length < 10) {
      console.log('VTT content empty, skipping captions');
      return null;
    }
    const s3Key = `${itemId}/captions/transcript.vtt`;
    await s3Client.send(new PutObjectCommand({
      Bucket: outputBucket,
      Key: s3Key,
      Body: vttContent,
      ContentType: 'text/vtt',
    }));
    const s3Uri = `s3://${outputBucket}/${s3Key}`;
    console.log(`Staged VTT to ${s3Uri} (${vttContent.length} bytes)`);
    return s3Uri;
  } catch (err) {
    console.log(`Failed to stage VTT: ${err.message}`);
    return null;
  }
}

async function createCompositedJob(croppedVideoUri, overlayS3Uri, outputBucket, itemId, originalFileName, aspectRatio, vttS3Uri = null, tags = {}) {
  const aspectSuffix = aspectRatio.replace(':', '-');
  const base = baseFilename(originalFileName);
  // Full output path — Destination is a key prefix, MediaConvert appends .mp4
  const outputStem = `s3://${outputBucket}/${itemId}/composited/${base}_${aspectSuffix}`;
  const outputS3Uri = `${outputStem}.mp4`;

  const aspectRatioMap = {
    '9:16': { width: 1080, height: 1920 },
    '1:1':  { width: 1080, height: 1080 },
    '4:5':  { width: 1080, height: 1350 },
    '16:9': { width: 1920, height: 1080 },
  };
  const dimensions = dimensionsFor(aspectRatioMap, aspectRatio);
  console.log(`Compositing ${aspectRatio}: overlay=${overlayS3Uri} → ${outputS3Uri}`);

  const jobSettings = {
    Role: MEDIACONVERT_ROLE_ARN,
    Settings: {
      TimecodeConfig: { Source: 'ZEROBASED' },
      MotionImageInserter: {
        Input: overlayS3Uri,
        InsertionMode: 'MOV',
        Offset: { ImageX: 0, ImageY: 0 },
        // ONCE: play the overlay a single time at the start of the clip then
        // leave the composite caption-free. The overlay MOV is authored with
        // an FFmpeg alpha fade in its final seconds (see render_lottie.js) so
        // the graphic dissolves off rather than hard-cutting. REPEAT would
        // retrigger the intro animation every ~8s on longer clips, which the
        // producer tooling intentionally avoids.
        Playback: 'ONCE',
      },
      Inputs: [{
        FileInput: croppedVideoUri,
        TimecodeSource: 'ZEROBASED',
        AudioSelectors: { 'Audio Selector 1': { DefaultSelection: 'DEFAULT' } },
        VideoSelector: {},
        // Add WebVTT captions selector if S3 URI provided
        ...(vttS3Uri ? {
          CaptionSelectors: {
            'Captions Selector 1': {
              SourceSettings: {
                SourceType: 'WEBVTT',
                FileSourceSettings: {
                  SourceFile: vttS3Uri,
                  TimeDelta: 0,
                },
              },
            },
          },
        } : {}),
      }],
      OutputGroups: [{
        Name: 'File Group',
        OutputGroupSettings: {
          Type: 'FILE_GROUP_SETTINGS',
          FileGroupSettings: { Destination: outputStem },
        },
        Outputs: [{
          ContainerSettings: { Container: 'MP4', Mp4Settings: {} },
          VideoDescription: {
            Width: dimensions.width,
            Height: dimensions.height,
            CodecSettings: {
              Codec: 'H_264',
              H264Settings: {
                RateControlMode: 'QVBR',
                QvbrSettings: { QvbrQualityLevel: 7 },
                MaxBitrate: 8000000,
                FramerateControl: 'INITIALIZE_FROM_SOURCE',
              },
            },
          },
          AudioDescriptions: [{
            CodecSettings: {
              Codec: 'AAC',
              AacSettings: { Bitrate: 128000, CodingMode: 'CODING_MODE_2_0', SampleRate: 48000 },
            },
          }],
          // Burn-in captions if VTT S3 URI provided
          ...(vttS3Uri ? {
            CaptionDescriptions: [{
              CaptionSelectorName: 'Captions Selector 1',
              DestinationSettings: {
                DestinationType: 'BURN_IN',
                BurninDestinationSettings: {
                  Alignment: 'CENTERED',
                  BackgroundColor: 'NONE',
                  BackgroundOpacity: 0,
                  FontColor: 'WHITE',
                  FontOpacity: 255,
                  FontResolution: 96,
                  FontSize: 28,
                  OutlineColor: 'BLACK',
                  OutlineSize: 3,
                  ShadowColor: 'BLACK',
                  ShadowOpacity: 160,
                  ShadowXOffset: 2,
                  ShadowYOffset: 2,
                  TeletextSpacing: 'AUTO',
                  // Deliberately no XPosition/YPosition. Both are measured in
                  // PIXELS from the top-left of the output frame, not percent.
                  // Omitting them makes MediaConvert place the captions at the
                  // bottom centre (per Alignment above), which is what we want
                  // and stays correct across every output size this function
                  // renders (1080x1920, 1080x1080, 1080x1350, 1920x1080).
                  // Setting YPosition: 85 here previously pinned the captions
                  // 85px from the TOP of the frame, over the location bug.
                  StylePassthrough: 'DISABLED',
                },
              },
            }],
          } : {}),
        }],
      }],
    },
    UserMetadata: { itemId, workflow: 'composited', aspectRatio },
  };

  if (MEDIACONVERT_QUEUE_ARN) jobSettings.Queue = MEDIACONVERT_QUEUE_ARN;
  // Cost allocation tags (deployment tags + workflow tag); none when unset.
  if (Object.keys(tags).length) jobSettings.Tags = tags;

  console.log('Creating MediaConvert compositing job...');
  const response = await mediaConvertClient.send(new CreateJobCommand(jobSettings));
  console.log(`Compositing job created: ${response.Job.Id}`);

  return {
    jobId: response.Job.Id,
    status: response.Job.Status,
    outputUri: outputS3Uri,
  };
}

// JSON.stringify replacer for log lines: drops the query string of every URL,
// where a pre-signed URL carries its signature (X-Amz-*). Same as
// stripUrlQueries in lambda/*/source-media.js.
function stripUrlQueries(_key, value) {
  return typeof value === 'string' ? value.replace(/(https?:\/\/[^\s"?#]*)\?[^\s"#]*/gi, '$1?<query omitted>') : value;
}

exports.handler = async (event) => {
  console.log('Vertical reframe handler received:', JSON.stringify(event, stripUrlQueries, 2));

  const action = event.action || 'start';

  try {
    if (action === 'start') {
      // Pass 1: Smart crop only — no overlay.
      // Input: full-res source video from Mimir.
      // Output: {itemId}/smart-crop/{basename}_{aspect}.mp4
      const { itemDetails, mimirDetails, aspectRatio } = event;

      if (itemDetails.itemType !== 'video') {
        return { id: itemDetails.id, status: 'skipped', reason: 'Not a video item' };
      }
      // Refuse an unknown aspect ratio before anything is staged.
      dimensionsFor(SUPPORTED_ASPECT_RATIOS, aspectRatio || '9:16');

      const enrichedItemDetails = {
        ...itemDetails,
        mimirDetails: mimirDetails || itemDetails.mimirDetails,
        highResUrl: (mimirDetails || itemDetails.mimirDetails)?.highRes || itemDetails.highResUrl,
        proxyUrl: (mimirDetails || itemDetails.mimirDetails)?.proxy || itemDetails.proxyUrl,
      };

      const videoLocation = await resolveVideoLocation(enrichedItemDetails, { forceStage: event.forceStage === true });
      const originalFileName = (mimirDetails || itemDetails.mimirDetails)?.originalFileName || itemDetails.id;

      const job = await createSmartCropJob(
        videoLocation.bucket,
        videoLocation.key,
        OUTPUT_BUCKET,
        itemDetails.id,
        originalFileName,
        aspectRatio || '9:16',
        event.fullCanvas === true,
        jobTags(costWorkflow(event)),
      );

      return {
        id: itemDetails.id,
        title: itemDetails.title || (mimirDetails || itemDetails.mimirDetails)?.title || 'Video',
        originalFileName,
        jobId: job.jobId,
        status: job.status,
        outputUri: job.outputUri,
        aspectRatio: aspectRatio || '9:16',
        videoSource: videoLocation.source,
        timestamp: new Date().toISOString(),
      };

    } else if (action === 'start-overlay-only') {
      // Pass 2: Composite MOV overlay onto smart-cropped video.
      // Input: croppedVideoUri (output of pass 1).
      // Overlay: overlayS3Uri — QuickTime MOV (qtrle + argb).
      // Captions: vttUrl (Mimir pre-signed URL) — staged to S3 for MediaConvert
      //           *only* when the producer opted in via the custom-action
      //           "Add Text on Scr" checkbox (burnCaptions === true).
      // Output: {itemId}/composited/{basename}_{aspect}.mp4
      const { croppedVideoUri, overlayS3Uri, aspectRatio, itemId, originalFileName, vttUrl, burnCaptions } = event;

      // Strict opt-in: anything other than the exact value `true` leaves the
      // composite caption-free, matching the Mimir custom-action default
      // (checkbox starts unchecked). This is a deliberate behaviour change
      // from the prior "burn-in whenever Mimir has a VTT" default.
      const captionsRequested = burnCaptions === true;
      const vttS3Uri = captionsRequested
        ? await stageVttToS3(vttUrl, OUTPUT_BUCKET, itemId)
        : null;
      if (!captionsRequested) {
        console.log(`Caption burn-in skipped — burnCaptions=${JSON.stringify(burnCaptions)}`);
      }

      const job = await createCompositedJob(
        croppedVideoUri,
        overlayS3Uri,
        OUTPUT_BUCKET,
        itemId,
        originalFileName || itemId,
        aspectRatio || '9:16',
        vttS3Uri,
        jobTags(costWorkflow(event)),
      );

      return {
        id: itemId,
        title: event.title || itemId,
        originalFileName: originalFileName || itemId,
        jobId: job.jobId,
        status: job.status,
        outputUri: job.outputUri,
        aspectRatio: aspectRatio || '9:16',
        timestamp: new Date().toISOString(),
      };

    } else if (action === 'poll') {
      const { jobId, id, title, outputUri, aspectRatio, originalFileName, videoSource } = event;
      const status = await checkJobStatus(jobId, id, title, outputUri, aspectRatio);
      // videoSource is echoed so the Vertical Reframe state machine can retry a
      // failed in-place read (direct-s3) once with the downloaded copy.
      return { ...status, originalFileName, ...(videoSource ? { videoSource } : {}) };

    } else if (action === 'upload') {
      // Upload composited video to Mimir as a new item.
      // - Creates a new video item
      // - Uploads the composited MP4 from S3
      // - Relates it to the original item
      // - Adds it to the same story folder as the original (if storyId provided)
      // - Copies metadata from the original
      const { itemId, storyId, outputUri, mimirApiKey, title } = event;
      const apiKey = mimirApiKey || await getMimirApiKey();
      const mimirBaseUrl = process.env.MIMIR_API_BASE || 'https://us.mjoll.no';
      const aspectLabel = event.aspectRatio || '9:16';

      const outputParsed = outputUri.replace('s3://', '').split('/');
      const outputBucket = outputParsed[0];
      const outputKey = outputParsed.slice(1).join('/');
      const outputFilename = outputKey.split('/').pop();

      console.log(`Uploading composited video to Mimir: s3://${outputBucket}/${outputKey}`);

      // Fetch the original item up front to get its authoritative metadata title.
      // We prefer the Mimir metadata title over any filename-derived value so the
      // reframed clip is named "<original title> - <aspect ratio>".
      // Steps after the upload that do not lose the new item are warnings, not
      // failures: they are returned in `warnings` (only when there are any).
      const warnings = [];
      let originalItem = null;
      try {
        const origResp = await fetch(`${mimirBaseUrl}/api/v1/items/${itemId}`, {
          headers: { 'Accept': 'application/json', 'x-mimir-cognito-id-token': `Bearer ${apiKey}` }
        });
        if (origResp.ok) originalItem = await origResp.json();
        else warnings.push(`original item fetch failed: ${origResp.status} ${origResp.statusText}`);
      } catch (e) {
        console.warn(`Could not fetch original item title (non-fatal): ${e.message}`);
        warnings.push(`original item fetch failed: ${e.message}`);
      }
      const originalTitle =
        originalItem?.metadata?.formData?.default_title ||
        originalItem?.title ||
        title ||
        'Video';
      const reframedTitle = `${originalTitle} - ${aspectLabel}`;
      console.log(`Reframed item title: "${reframedTitle}" (original: "${originalTitle}")`);

      // Put the reframed item where the original is: its folders, and its
      // station's upload location (upload-location.js). This runs before the
      // item is created, so an unresolvable station upload location fails the
      // step with no new Mimir item, and the staged output stays for a retry.
      // The list response carries storage access keys: never log it.
      const folderParents = folderParentsOf(originalItem);
      const sourceMediaBuckets = sourceMediaBucketPatterns();
      const originalSource = sourceOf(originalItem);
      if (originalSource?.key) console.log(`Original object key for the upload location rules: ${originalSource.key} (from ${originalSource.keySource})`);
      const list = originalSource
        ? await fetchUploadLocations(mimirBaseUrl, apiKey)
        : { locations: null };
      const placement = chooseUploadLocation(originalItem, list.locations, { sourceMediaBuckets, listStatus: list.status });
      const placementLine = `Upload location rule: ${placement.rule}${placement.uploadLocationId ? ` (${placement.uploadLocationId})` : ''}: ${placement.detail}; folders: ${folderParents.length}`;
      if (placement.uploadLocationId) console.log(placementLine);
      else console.warn(`${placementLine}; Mimir's default upload location is used`);

      // Step 1: Create new Mimir item
      const createResponse = await fetch(`${mimirBaseUrl}/api/v1/items`, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'x-mimir-cognito-id-token': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          title: reframedTitle,
          itemType: 'video',
          ...(folderParents.length ? { folderParents } : {}),
        })
      });
      if (!createResponse.ok) {
        throw new Error(`Mimir create item failed: ${createResponse.status} ${createResponse.statusText}`);
      }
      const newItem = await createResponse.json();
      console.log(`Created Mimir item: ${newItem.id}`);

      // Step 2: Get file size from S3
      const headResponse = await s3Client.send(new HeadObjectCommand({ Bucket: outputBucket, Key: outputKey }));
      const fileSize = headResponse.ContentLength;
      // Reframe outputs are MP4; keep a more specific video type if S3 has one.
      const contentType = /^video\//.test(headResponse.ContentType || '') ? headResponse.ContentType : 'video/mp4';

      // Step 3: Get upload lock
      const lockResponse = await fetch(`${mimirBaseUrl}/api/v1/items/${newItem.id}/upload`, {
        method: 'PUT',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'x-mimir-cognito-id-token': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          lockOwnerInstanceId: crypto.randomUUID(),
          fileSize,
          fileName: outputFilename,
          contentType,
          ...(placement.uploadLocationId ? { uploadLocationId: placement.uploadLocationId } : {}),
        })
      });
      if (!lockResponse.ok) {
        throw new Error(`Upload lock failed: ${lockResponse.status} ${lockResponse.statusText}`);
      }
      const { uploadSignedUrl } = await lockResponse.json();
      console.log('Got upload signed URL');

      // Step 4: Stream from S3 to Mimir signed URL
      const s3Response = await s3Client.send(new GetObjectCommand({ Bucket: outputBucket, Key: outputKey }));
      const uploadResponse = await fetch(uploadSignedUrl, {
        method: 'PUT',
        body: s3Response.Body,
        duplex: 'half',
        headers: { 'Content-Length': fileSize.toString() }
      });
      if (!uploadResponse.ok) {
        throw new Error(`Upload to Mimir failed: ${uploadResponse.status} ${uploadResponse.statusText}`);
      }
      console.log('Video uploaded to Mimir successfully');

      // Step 5: Relate new item to original
      const relationResponse = await fetch(`${mimirBaseUrl}/api/v1/items/${newItem.id}/relations/related`, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'x-mimir-cognito-id-token': `Bearer ${apiKey}`
        },
        body: JSON.stringify({ relatedItemId: itemId })
      });
      if (relationResponse.ok) {
        console.log(`Created relation: ${newItem.id} → ${itemId}`);
      } else {
        console.warn(`Failed to create relation: ${relationResponse.status} ${await relationResponse.text()}`);
        warnings.push(`relation to ${itemId} failed: ${relationResponse.status}`);
      }

      // Step 6: Add to the same story folder as the original (if storyId provided)
      if (storyId) {
        const storyResponse = await fetch(`${mimirBaseUrl}/api/v1/stories/${storyId}/items`, {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'x-mimir-cognito-id-token': `Bearer ${apiKey}`
          },
          body: JSON.stringify({ itemId: newItem.id })
        });
        if (storyResponse.ok) {
          console.log(`Added ${newItem.id} to story ${storyId}`);
        } else {
          console.warn(`Failed to add to story: ${storyResponse.status} ${await storyResponse.text()}`);
          warnings.push(`add to story ${storyId} failed: ${storyResponse.status}`);
        }
      }

      // Step 7: Write metadata on the new reframed item.
      // - Copies most of the original item's formData so the clip inherits
      //   the source's descriptive metadata (station, team, topics, etc.).
      // - Overrides default_title to "<original title> - <aspect ratio>" so
      //   it's distinguishable from the source in Mimir listings.
      // - OVERRIDES the content type field to the social-post enum value
      //   regardless of the source's content type. All reframe outputs
      //   (9:16, 1:1, 4:5) are social-aspect renders by definition, so they
      //   belong in the Social Post bucket in the MDF rather than inheriting
      //   the source's category.
      //
      // The content type field is a dropdown backed by an MDF enum. The VALUE
      // must match an allowed option exactly — the Mimir API accepts any
      // string on PATCH but the UI dropdown renders blank when the stored
      // value doesn't resolve to an allowed enum entry (find the values with
      // GET /api/v1/mdfs/default). Field IDs are unique per Mimir tenant, so
      // both come from the stack: MimirContentTypeFieldId (blank = no tag,
      // the source's value is kept) and MimirSocialPostContentTypeValue.
      const contentTypeFieldId = (process.env.MIMIR_CONTENT_TYPE_FIELD_ID || '').trim();
      const socialPostValue = (process.env.MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE || '').trim() || '02_social_post';
      try {
        const sourceFormData = originalItem?.metadata?.formData || {};
        const formId = originalItem?.metadata?.formId || 'default';
        const copiedFormData = { ...sourceFormData };
        if (copiedFormData.default_title !== undefined) {
          copiedFormData.default_title = reframedTitle;
        }
        if (contentTypeFieldId) {
          copiedFormData[contentTypeFieldId] = socialPostValue;
        } else {
          console.log('Skipping the social-post content type tag: MimirContentTypeFieldId not set');
        }
        const metaResponse = await fetch(`${mimirBaseUrl}/api/v1/itemMetadata/${newItem.id}`, {
          method: 'PATCH',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'x-mimir-cognito-id-token': `Bearer ${apiKey}`
          },
          body: JSON.stringify({ metadataDelta: { formId, formData: copiedFormData } })
        });
        if (!metaResponse.ok) {
          throw new Error(`${metaResponse.status} ${metaResponse.statusText}`);
        }
        console.log(`Wrote metadata to new item${contentTypeFieldId ? ` (content type=${socialPostValue})` : ''}`);
      } catch (metaErr) {
        console.warn(`Failed to write metadata (non-fatal): ${metaErr.message}`);
        warnings.push(`metadata write failed: ${metaErr.message}`);
      }

      return {
        itemId,
        newItemId: newItem.id,
        outputUri,
        uploadLocationRule: placement.rule,
        status: 'complete',
        ...(warnings.length ? { warnings } : {}),
        timestamp: new Date().toISOString()
      };
    }

    throw new Error(`Unknown action: ${action}`);

  } catch (error) {
    // Throw, so the state machine's catch marks this item or aspect ratio
    // failed. A returned {status: 'error'} looked like a finished item.
    console.error('Error in vertical reframe handler:', error);
    throw error;
  }
};
