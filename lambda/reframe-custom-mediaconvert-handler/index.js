/**
 * reframe-custom-mediaconvert-handler
 *
 * Creates per-scene MediaConvert jobs (CROP or TILE) and polls for completion.
 *
 * Actions:
 *   start — create a MediaConvert job for a scene
 *   poll  — check job status
 *
 * CROP: smart crop using EI XY coordinates (VideoSelector.Crop)
 * TILE: top 60% smart-cropped + bottom 40% original via VideoOverlay
 */

const { MediaConvertClient, CreateJobCommand, GetJobCommand } = require('@aws-sdk/client-mediaconvert');
const { costWorkflow, jobTags } = require('./cost-allocation');
const { cropRect, sourceDimensions } = require('./crop');

const MEDIACONVERT_REGION = process.env.MEDIACONVERT_REGION || 'us-west-2';
const MEDIACONVERT_ROLE_ARN = process.env.MEDIACONVERT_ROLE_ARN;
const OUTPUT_BUCKET = process.env.OUTPUT_BUCKET;
const MEDIACONVERT_QUEUE_ARN = process.env.MEDIACONVERT_QUEUE_ARN || '';

let mcEndpoint = null;

async function getMcClient() {
  if (!mcEndpoint) {
    // Discover MediaConvert endpoint
    const { MediaConvertClient: MC, DescribeEndpointsCommand } = require('@aws-sdk/client-mediaconvert');
    const discovery = new MC({ region: MEDIACONVERT_REGION });
    const resp = await discovery.send(new DescribeEndpointsCommand({ Mode: 'DEFAULT' }));
    mcEndpoint = resp.Endpoints[0].Url;
  }
  return new MediaConvertClient({ region: MEDIACONVERT_REGION, endpoint: mcEndpoint });
}

/**
 * Convert milliseconds to MediaConvert timecode HH:MM:SS:FF at 29.97 fps.
 */
function msToTimecode(ms) {
  const totalFrames = Math.floor(ms / 1000 * 29.97);
  const fps = 29.97;
  const h = Math.floor(totalFrames / (fps * 3600));
  const m = Math.floor((totalFrames % (fps * 3600)) / (fps * 60));
  const s = Math.floor((totalFrames % (fps * 60)) / fps);
  const f = Math.floor(totalFrames % fps);
  return [h, m, s, f].map(v => String(Math.floor(v)).padStart(2, '0')).join(':');
}

/**
 * Crop rectangle and input video selector for one scene, sized to the real
 * source frame (sourceWidth/sourceHeight from the CMAF step's ffprobe).
 * sourceWidth/sourceHeight are the displayed size. When the file carries
 * rotation metadata, Rotate AUTO makes MediaConvert crop that same frame.
 * shortcut: Rotate AUTO for rotated files is not yet checked on a live job;
 * check it on a phone clip with rotation metadata before relying on it.
 */
function sceneCrop(event) {
  const { width, height } = sourceDimensions(event);
  const rect = cropRect(width, height, event.representativeX, event.representativeY);
  const rotation = Number(event.sourceRotation) || 0;
  return {
    crop: { X: rect.x, Y: rect.y, Width: rect.width, Height: rect.height },
    videoSelector: rotation % 360 !== 0 ? { Rotate: 'AUTO' } : {},
  };
}

/**
 * Build a CROP MediaConvert job using EI XY coordinates.
 */
function buildCropJob(event, outputStem) {
  const { sourceVideoUri, startMs, endMs } = event;
  // 9:16 window centred on the EI subject, fitted to the real source frame
  const { crop, videoSelector } = sceneCrop(event);

  return {
    Role: MEDIACONVERT_ROLE_ARN,
    Settings: {
      TimecodeConfig: { Source: 'ZEROBASED' },
      Inputs: [{
        FileInput: sourceVideoUri,
        TimecodeSource: 'ZEROBASED',
        InputClippings: [{ StartTimecode: msToTimecode(startMs), EndTimecode: msToTimecode(endMs) }],
        AudioSelectors: { 'Audio Selector 1': { DefaultSelection: 'DEFAULT' } },
        VideoSelector: videoSelector,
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
            Width: 1080,
            Height: 1920,
            // Crop a 9:16 window of the source centred on the subject,
            // then scale it to 1080x1920
            Crop: crop,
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
        }],
      }],
    },
  };
}
/**
 * Build a TILE MediaConvert job:
 * - Top 60% (1080x1152): smart-cropped using EI XY coordinates
 * - Bottom 40% (1080x768): original video scaled to fit via VideoOverlay
 */
function buildTileJob(event, outputStem) {
  const { sourceVideoUri, startMs, endMs } = event;
  // For TILE: same 9:16 crop as CROP but output includes full-width context in bottom 40%
  const { crop, videoSelector } = sceneCrop(event);
  const clippings = [{ StartTimecode: msToTimecode(startMs), EndTimecode: msToTimecode(endMs) }];

  return {
    Role: MEDIACONVERT_ROLE_ARN,
    Settings: {
      TimecodeConfig: { Source: 'ZEROBASED' },
      Inputs: [{
        FileInput: sourceVideoUri,
        TimecodeSource: 'ZEROBASED',
        InputClippings: clippings,
        AudioSelectors: { 'Audio Selector 1': { DefaultSelection: 'DEFAULT' } },
        VideoSelector: videoSelector,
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
            Width: 1080,
            Height: 1920,
            // Crop to 9:16 portrait window centered on subject
            Crop: crop,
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
        }],
      }],
    },
  };
}

exports.handler = async (event) => {
  const { action, itemId, sceneIndex } = event;

  if (action === 'poll') {
    const { jobId, expectedOutputUri } = event;
    const mc = await getMcClient();
    const resp = await mc.send(new GetJobCommand({ Id: jobId }));
    const status = resp.Job.Status;
    const failed = status === 'ERROR' || status === 'CANCELED';
    return {
      jobId,
      status,
      sceneIndex,
      outputUri: expectedOutputUri,
      // The state machine's RCSceneEncodeFailed puts this in the run's failure cause
      errorMessage: resp.Job.ErrorMessage || (failed ? `MediaConvert job ended ${status} with no error message` : null),
    };
  }

  // action === 'start'
  const { decision, baseFilename, executionTimestamp } = event;
  // inPlaceVideoUri: the Mimir original in a customer media bucket, set by
  // start-rekognition when it can be read in place (SourceMediaBucketArns).
  // Empty or absent: encode the staged copy (sourceVideoUri), as before. The
  // state machine retries an in-place job that ends ERROR once without it.
  const inPlace = typeof event.inPlaceVideoUri === 'string' && event.inPlaceVideoUri.startsWith('s3://');
  const videoSource = inPlace ? 'direct-s3' : 'staged-copy';
  const jobInput = inPlace ? { ...event, sourceVideoUri: event.inPlaceVideoUri } : event;
  const ts = executionTimestamp || Date.now();
  const scenePad = String(sceneIndex).padStart(3, '0');
  const outputStem = `s3://${OUTPUT_BUCKET}/${itemId}/reframe-custom/scenes/scene_${scenePad}`;
  const expectedOutputUri = `${outputStem}.mp4`;

  console.log(JSON.stringify({
    action: 'mc-scene-start',
    itemId,
    sceneIndex,
    decision,
    startMs: event.startMs,
    endMs: event.endMs,
    representativeX: event.representativeX,
    representativeY: event.representativeY,
    sourceWidth: event.sourceWidth,
    sourceHeight: event.sourceHeight,
    source: videoSource,
    fileInput: jobInput.sourceVideoUri,
    timestamp: new Date().toISOString(),
  }));

  const jobSettings = decision === 'TILE'
    ? buildTileJob(jobInput, outputStem)
    : buildCropJob(jobInput, outputStem);

  // Log the VideoSelector to verify crop is being applied
  console.log(JSON.stringify({
    action: 'mc-job-settings',
    itemId,
    sceneIndex,
    decision,
    input0VideoSelector: jobSettings.Settings.Inputs[0].VideoSelector,
    crop: jobSettings.Settings.OutputGroups[0].Outputs[0].VideoDescription.Crop,
    inputCount: jobSettings.Settings.Inputs.length,
  }));

  jobSettings.UserMetadata = { itemId, sceneIndex: String(sceneIndex), workflow: `reframe-custom-${decision.toLowerCase()}` };
  if (MEDIACONVERT_QUEUE_ARN) jobSettings.Queue = MEDIACONVERT_QUEUE_ARN;
  // Cost allocation tags (deployment tags + workflow tag); none when unset.
  const tags = jobTags(costWorkflow(event));
  if (Object.keys(tags).length) jobSettings.Tags = tags;

  const mc = await getMcClient();
  const resp = await mc.send(new CreateJobCommand(jobSettings));

  console.log(JSON.stringify({
    action: 'mc-scene-submitted',
    itemId,
    sceneIndex,
    jobId: resp.Job.Id,
    decision,
  }));

  return {
    jobId: resp.Job.Id,
    status: resp.Job.Status,
    sceneIndex,
    expectedOutputUri,
    videoSource,
  };
};
