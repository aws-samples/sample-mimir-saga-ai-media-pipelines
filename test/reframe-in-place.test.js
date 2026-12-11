// Run with: node --test test/reframe-in-place.test.js
//
// Reframe, Reframe + Graphics and Reframe Custom read the Mimir rendition they
// render from in place when SourceMediaBucketArns lists its bucket (the
// handlers decide; see their unit tests). The state machines must:
//  - pass the handlers what they need to decide (sourceRendition, the in-place
//    URI, videoSource) without changing what Rekognition, the CMAF, scene
//    analysis and tile steps read: the staged copy;
//  - retry a MediaConvert job that read the original in place (videoSource
//    direct-s3) and ended ERROR exactly once, with the downloaded or staged
//    copy, and fail the item, aspect ratio or scene on a second ERROR. The
//    retry sends forceStage (or no in-place URI), so its videoSource is never
//    direct-s3 and the retry cannot loop;
//  - leave CANCELED a plain failure.
// Reads state-machines/*.asl.json, so it needs no synth and no AWS.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (k) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'state-machines', `${k}.asl.json`), 'utf8'));

// The JSONPath Choice rules these machines use: Variable with StringEquals or
// IsPresent, combined with And / Or. A missing path is not present and equals
// nothing.
function get(data, p) {
  return p.replace(/^\$\.?/, '').split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), data);
}
function matches(rule, data) {
  if (rule.And) return rule.And.every((r) => matches(r, data));
  if (rule.Or) return rule.Or.some((r) => matches(r, data));
  const v = get(data, rule.Variable);
  if ('IsPresent' in rule) return (v !== undefined) === rule.IsPresent;
  if ('StringEquals' in rule) return v === rule.StringEquals;
  throw new Error(`rule not modelled: ${JSON.stringify(rule)}`);
}
function choose(choice, data) {
  const hit = choice.Choices.find((c) => matches(c, data));
  return hit ? hit.Next : choice.Default;
}

describe('Vertical Reframe: one retry with the downloaded copy', () => {
  const st = read('vertical-reframe').States.ProcessItemsReframe.ItemProcessor.States;

  it('keeps the item details in a variable before the first start', () => {
    assert.equal(st.GetMimirDetailsReframe.Next, 'RememberReframeItem');
    const keep = st.RememberReframeItem;
    assert.equal(keep.Type, 'Pass');
    assert.equal(keep.QueryLanguage, 'JSONata');
    assert.deepEqual(keep.Assign, { reframeItem: '{% $states.input %}' });
    assert.equal(keep.Output, undefined, 'the Pass output is its input');
    assert.equal(keep.Next, 'StartVerticalReframe');
  });

  it('the first start may read in place; the retry is the same call with forceStage', () => {
    const first = st.StartVerticalReframe.Parameters.Payload;
    assert.equal(first.forceStage, undefined);
    const retry = st.RetryReframeStaged;
    assert.deepEqual(retry.Parameters.Payload, { ...first, 'itemDetails.$': '$reframeItem', forceStage: true });
    assert.equal(retry.Parameters.FunctionName, st.StartVerticalReframe.Parameters.FunctionName);
    assert.equal(retry.OutputPath, '$.Payload');
    assert.equal(retry.Next, 'CheckStartResult');
    assert.deepEqual(retry.Catch, st.StartVerticalReframe.Catch);
  });

  it('the poll carries videoSource, so the error check can read it', () => {
    assert.equal(st.PollVerticalReframe.Parameters.Payload['videoSource.$'], '$.videoSource');
  });

  it('ERROR on direct-s3 retries once; ERROR on the retry, other sources and CANCELED fail', () => {
    const afterStatus = (status, videoSource) => {
      const data = { status, ...(videoSource ? { videoSource } : {}) };
      const next = choose(st.CheckReframeStatus, data);
      return next === 'ReframeErrorChoice' ? choose(st.ReframeErrorChoice, data) : next;
    };
    assert.equal(afterStatus('ERROR', 'direct-s3'), 'RetryReframeStaged');
    for (const s of ['staged-from-highres', 'staged-from-proxy', undefined]) assert.equal(afterStatus('ERROR', s), 'ReframeFailed', String(s));
    assert.equal(afterStatus('CANCELED', 'direct-s3'), 'ReframeFailed');
    assert.equal(afterStatus('COMPLETE', 'direct-s3'), 'UploadReframeResult');
  });

  it('only ReframeErrorChoice leads to the retry', () => {
    const into = Object.entries(st).filter(([, s]) => s.Next === 'RetryReframeStaged'
      || (s.Choices || []).some((c) => c.Next === 'RetryReframeStaged'));
    assert.deepEqual(into.map(([n]) => n), ['ReframeErrorChoice']);
  });
});

describe('Reframe + Graphics: one smart-crop retry with the downloaded copy', () => {
  const st = read('reframe-with-graphics').States.ProcessAspectRatios.ItemProcessor.States;

  it('the retry is StartSmartCrop with forceStage, replacing smartCropResult', () => {
    const { forceStage, ...rest } = st.RetrySmartCropStaged.Parameters.Payload;
    assert.equal(forceStage, true);
    assert.deepEqual(rest, st.StartSmartCrop.Parameters.Payload);
    assert.equal(st.StartSmartCrop.Parameters.Payload.forceStage, undefined);
    assert.equal(st.RetrySmartCropStaged.ResultPath, '$.smartCropResult');
    assert.equal(st.RetrySmartCropStaged.Next, 'CheckSmartCropStarted');
    assert.deepEqual(st.RetrySmartCropStaged.Catch, st.StartSmartCrop.Catch);
  });

  it('ERROR on direct-s3 retries once; ERROR on the retry and CANCELED fail', () => {
    const afterStatus = (status, videoSource) => {
      const data = { smartCropPoll: { Payload: { status } }, smartCropResult: { Payload: videoSource ? { videoSource } : {} } };
      const next = choose(st.CheckSmartCropStatus, data);
      return next === 'SmartCropErrorChoice' ? choose(st.SmartCropErrorChoice, data) : next;
    };
    assert.equal(afterStatus('ERROR', 'direct-s3'), 'RetrySmartCropStaged');
    for (const s of ['staged-from-highres', 'staged-from-proxy', undefined]) assert.equal(afterStatus('ERROR', s), 'SmartCropFailed', String(s));
    assert.equal(afterStatus('CANCELED', 'direct-s3'), 'SmartCropFailed');
  });

  it('the overlay render and the composite pass read only our buckets', () => {
    const render = st.RenderOverlay.Parameters.Payload;
    assert.ok(!Object.keys(render).some((k) => /video|uri|url/i.test(k) && !/^videoDurationMs/.test(k)), 'RenderOverlay gets no source video');
    assert.equal(st.StartOverlayJob.Parameters.Payload['croppedVideoUri.$'], '$.smartCropPoll.Payload.outputUri');
  });
});

describe('Reframe Custom: scene encodes read the original in place, the rest the staged copy', () => {
  const S = read('reframe-custom').States;
  const enc = S.RCEncodeScenes.ItemProcessor.States;

  it('passes the rendition from Mimir details to start-rekognition', () => {
    assert.equal(S.RCGetMimirDetails.ResultSelector['sourceRendition.$'], '$.Payload.sourceRendition');
    assert.equal(S.RCStartRekognition.Parameters.Payload['sourceRendition.$'], '$.sourceRendition');
  });

  it('Rekognition, CMAF, scene analysis and tiles keep the staged copy', () => {
    const staged = '$.rekognitionStart.Payload.stagedVideoUri';
    assert.equal(S.RCPrepareScenes.Parameters.Payload['sourceVideoUri.$'], staged);
    assert.equal(S.RCExtractScenes.Parameters['sourceVideoUri.$'], staged);
    assert.equal(S.RCUseSingleScene.Parameters['sourceVideoUri.$'], staged);
    const cmaf = S.RCParallelCmafAndOverlay.Branches[0].States.RCConvertToCmaf;
    assert.equal(cmaf.Parameters.Payload['sourceVideoUri.$'], staged);
    assert.equal(S.RCAnalyseScenes.ItemSelector['sourceVideoUri.$'], '$.sourceVideoUri');
    assert.equal(enc.RCStartTileEncode.Parameters.Payload.inPlaceVideoUri, undefined);
    assert.equal(enc.RCStartTileEncode.Parameters.Payload['inPlaceVideoUri.$'], undefined);
  });

  it('the single-scene path keeps rekognitionStart, which RCConvertToCmaf reads', () => {
    assert.equal(S.RCUseSingleScene.Parameters['rekognitionStart.$'], '$.rekognitionStart');
  });

  it('the scene encode gets the in-place URI; the retry is the same call without it', () => {
    assert.equal(S.RCEncodeScenes.ItemSelector['inPlaceVideoUri.$'], '$.rekognitionStart.Payload.inPlaceVideoUri');
    const first = enc.RCStartSceneEncode.Parameters.Payload;
    assert.equal(first['inPlaceVideoUri.$'], '$.inPlaceVideoUri');
    const { 'inPlaceVideoUri.$': _ignored, ...rest } = first;
    assert.deepEqual(enc.RCRetrySceneEncodeStaged.Parameters.Payload, rest);
    assert.equal(enc.RCRetrySceneEncodeStaged.ResultPath, '$.encodeJob');
    assert.equal(enc.RCRetrySceneEncodeStaged.Next, 'RCWaitForSceneEncode');
  });

  it('ERROR on direct-s3 retries once; ERROR on the staged copy and CANCELED fail the scene', () => {
    const afterStatus = (status, videoSource) => {
      const data = { encodePoll: { Payload: { status } }, encodeJob: { Payload: videoSource ? { videoSource } : {} } };
      const next = choose(enc.RCCheckSceneEncodeStatus, data);
      return next === 'RCSceneEncodeErrorChoice' ? choose(enc.RCSceneEncodeErrorChoice, data) : next;
    };
    assert.equal(afterStatus('ERROR', 'direct-s3'), 'RCRetrySceneEncodeStaged');
    for (const s of ['staged-copy', undefined]) assert.equal(afterStatus('ERROR', s), 'RCSceneEncodeFailed', String(s));
    assert.equal(afterStatus('CANCELED', 'direct-s3'), 'RCSceneEncodeFailed');
    assert.equal(afterStatus('COMPLETE', 'direct-s3'), 'RCSceneEncodeComplete');
  });

  it('Elemental Inference gets only our CMAF segments', () => {
    const p = S.RCEiFeedManagement.Parameters.Payload;
    assert.ok(!Object.keys(p).some((k) => /videoUri|url/i.test(k)), Object.keys(p).join(','));
  });
});
