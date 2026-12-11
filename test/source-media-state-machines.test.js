// Run with: node --test test/source-media-state-machines.test.js
//
// SourceMediaBucketArns in the Embed, Rough Cut, Summarize and Chapterize
// state machines (state-machines/*.asl.json, shared by CDK and Terraform):
//  - Embed and the Rough Cut TranscribeAssets Map ask video-to-s3-handler for
//    the video with their consumer's limits ('nova-embeddings',
//    'transcribe'), the Mimir proxy URL and the item's ingest source fields;
//    the handler returns the proxy in place (source 'proxy-in-place'), else
//    the original (source 'direct-s3'), or stages the proxy;
//  - the check-access steps (Rough Cut EnsureEmbeddings, Summarize/Chapterize
//    Transcribe fallback) get the Mimir proxy URL too and use the s3Uri that
//    check-access returns;
//  - a job that read a video in place (either source) and failed for a reason
//    other than throttling or quota is retried once with the staged Mimir
//    proxy: the retry is reached only while the source is 'proxy-in-place' or
//    'direct-s3', and the retry step stages (forceStage, or no ingest fields),
//    so it cannot loop and never tries the original after the proxy;
//  - the staged-copy caches (CheckExistingVideo, CheckStagedVideo,
//    CheckVideoFor*) still ask transcribe-handler check-video, which lists
//    only the staging bucket's videos/<itemId>/ prefix;
//  - no state machine writes, tags or deletes S3 objects itself.
// Reads the ASL files only: no synth, no AWS.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SM_DIR = path.join(__dirname, '..', 'state-machines');
const read = (f) => JSON.parse(fs.readFileSync(path.join(SM_DIR, f), 'utf-8'));
const mapStates = (d, name) => (d.States[name].ItemProcessor || d.States[name].Iterator).States;
const THROTTLE_BEDROCK = ['ThrottlingException', 'ServiceQuotaExceededException'];
const THROTTLE_TRANSCRIBE = ['LimitExceededException', 'ThrottlingException', 'ServiceQuotaExceededException'];
const IN_PLACE = "['proxy-in-place', 'direct-s3']";
const inPlaceOr = (variable) => ({ Or: [{ Variable: variable, StringEquals: 'proxy-in-place' }, { Variable: variable, StringEquals: 'direct-s3' }] });

describe('Embed Video Content', () => {
  for (const f of ['embed-video-content.asl.json', 'embed-video-content.embeddings-filter.asl.json']) {
    describe(f, () => {
      const S = read(f).States;

      it('reaches StageVideoToS3 only through UseEmbeddingLimits (consumer nova-embeddings), with the whole state as payload', () => {
        for (const n of ['CheckItemReadyInitial', 'CheckItemReady']) assert.equal(S[n].Choices[0].Next, 'UseEmbeddingLimits');
        assert.equal(S.UseEmbeddingLimits.Result, 'nova-embeddings');
        assert.equal(S.UseEmbeddingLimits.ResultPath, '$.consumer');
        assert.equal(S.StageVideoToS3.Parameters.FunctionName, '${VideoToS3HandlerArn}');
        assert.equal(S.StageVideoToS3.Parameters['Payload.$'], '$');
      });

      it('passes the video format and source to the embedding job', () => {
        const p = S.TriggerEmbedding.Parameters.Payload;
        assert.equal(p['s3Uri.$'], '$.stageResult.Payload.s3Uri');
        assert.equal(p['format.$'], '$.stageResult.Payload.format');
        assert.equal(p['source.$'], '$.stageResult.Payload.source');
      });

      it('retries a failed in-place read (proxy or original) once with the staged proxy, never on throttling', () => {
        assert.deepEqual(S.TriggerEmbedding.Catch[0].ErrorEquals, THROTTLE_BEDROCK);
        assert.equal(S.TriggerEmbedding.Catch[0].Next, 'EmbeddingFailed');
        assert.equal(S.TriggerEmbedding.Catch[1].Next, 'OriginalFailedChoice');
        assert.equal(S.EmbeddingStatusChoice.Choices.find((c) => c.StringEquals === 'Failed').Next, 'OriginalFailedChoice');
        assert.deepEqual(S.OriginalFailedChoice.Choices,
          [{ ...inPlaceOr('$.stageResult.Payload.source'), Next: 'ForceStageProxy' }]);
        assert.equal(S.OriginalFailedChoice.Default, 'EmbeddingFailed');
        assert.equal(S.ForceStageProxy.Result, true);
        assert.equal(S.ForceStageProxy.ResultPath, '$.forceStage');
        const r = S.StageProxyAfterOriginalFailed;
        assert.equal(r.Parameters.FunctionName, '${VideoToS3HandlerArn}');
        assert.equal(r.ResultPath, '$.stageResult');
        assert.equal(r.Next, 'TriggerEmbedding');
      });
    });
  }

  it('the two variants differ only by the embeddings filter states', () => {
    const a = read('embed-video-content.asl.json').States;
    const b = { ...read('embed-video-content.embeddings-filter.asl.json').States };
    for (const n of ['CheckEmbeddingsFilter', 'EmbeddingsFilterChoice', 'EmbeddingSkippedFilterMismatch']) delete b[n];
    b.CheckItemTypeForEmbedding = a.CheckItemTypeForEmbedding;
    assert.deepEqual(b, a);
  });
});

describe('Rough Cut (rough-cut-timeline.asl.json)', () => {
  const d = read('rough-cut-timeline.asl.json');

  describe('TranscribeAssets', () => {
    const T = mapStates(d, 'TranscribeAssets');

    it('the staged-copy cache is the staging bucket listing (check-video), tried before any HeadObject', () => {
      assert.equal(T.CheckExistingVideo.Arguments.Payload.action, 'check-video');
      assert.equal(T.VideoExistsChoice.Choices[0].Next, 'StartTranscribeJob');
      assert.match(T.CheckExistingVideo.Assign.videoSource, /'staged-cache'/);
    });

    it('DownloadVideo asks for the original with the Transcribe limits', () => {
      const p = T.DownloadVideo.Arguments.Payload;
      assert.equal(p.consumer, 'transcribe');
      assert.equal(p.ingestSourceS3Bucket, '{% $sourceBucket %}');
      assert.equal(p.ingestSourceFullPath, '{% $sourceKey %}');
      assert.equal(T.DownloadVideo.Assign.videoSource, '{% $states.result.Payload.source %}');
    });

    it('DownloadVideo passes the Mimir proxy URL, so video-to-s3 tries the proxy in place first', () => {
      assert.equal(T.DownloadVideo.Arguments.Payload.proxyUrl, '{% $proxyUrl %}');
      assert.equal(T.GetMimirDetailsForDownload.Assign.proxyUrl, '{% $states.result.Payload.proxyUrl %}');
    });

    it('retries a failed in-place read (proxy or original) once with the staged proxy, never on throttling', () => {
      assert.deepEqual(T.StartTranscribeJob.Catch[0].ErrorEquals, THROTTLE_TRANSCRIBE);
      assert.equal(T.StartTranscribeJob.Catch[0].Next, 'SkipFailedAsset');
      assert.equal(T.StartTranscribeJob.Catch[1].Next, 'OriginalFailedForTranscribe');
      assert.equal(T.OriginalFailedForTranscribe.Choices[0].Condition, `{% $videoSource in ${IN_PLACE} %}`);
      assert.equal(T.OriginalFailedForTranscribe.Default, 'SkipFailedAsset');
      const retry = T.TranscribeStatusChoice.Choices.find((c) => c.Next === 'StageProxyForTranscribe');
      assert.equal(retry.Condition, `{% $transcribeStatus = 'FAILED' and $videoSource in ${IN_PLACE} %}`);
      const r = T.StageProxyForTranscribe;
      assert.deepEqual(r.Arguments.Payload, { proxyUrl: '{% $proxyUrl %}', id: '{% $mimirItemId %}', forceStage: true });
      assert.equal(r.Assign.videoSource, '{% $states.result.Payload.source %}');
      assert.equal(r.Next, 'StartTranscribeJob');
    });

    it('records which video Transcribe used', () => {
      assert.equal(T.TranscribeComplete.Output.videoSource, '{% $videoSource %}');
      assert.equal(T.CheckExistingTranscript.Assign.videoSource, '');
    });
  });

  describe('EnsureEmbeddings', () => {
    const E = mapStates(d, 'EnsureEmbeddings');

    it('marks a video read in place only when check-access says so (SourceMediaBucketArns set)', () => {
      assert.equal(E.CheckSourceAccess.Arguments.Payload.action, 'check-access');
      assert.equal(E.CheckSourceAccess.Assign.embedSource, "{% $states.result.Payload.source ? $states.result.Payload.source : '' %}");
      assert.equal(E.CheckVideoInStaging.Assign.embedSource, '');
    });

    it('check-access gets the Mimir proxy only (never the highRes fallback) and its s3Uri is the one embedded', () => {
      assert.equal(E.CheckVideoInStaging.Assign.mimirProxyUrl, "{% $states.result.Payload.proxyUrl ? $states.result.Payload.proxyUrl : '' %}");
      assert.equal(E.CheckSourceAccess.Arguments.Payload.proxyUrl, '{% $mimirProxyUrl %}');
      assert.equal(E.CheckSourceAccess.Arguments.Payload.s3Uri, '{% $sourceS3Uri %}');
      assert.equal(E.CheckSourceAccess.Assign.sourceS3Uri, '{% $states.result.Payload.accessible = true ? $states.result.Payload.s3Uri : $sourceS3Uri %}');
      assert.equal(E.StartEmbedding.Arguments.Payload.s3Uri, '{% $sourceS3Uri %}');
    });

    it('the staged-copy cache is check-video, and a staged copy is never treated as the original', () => {
      assert.equal(E.CheckStagedVideo.Arguments.Payload.action, 'check-video');
      assert.match(E.CheckStagedVideo.Assign.embedSource, /'staged-cache'/);
    });

    it('DownloadVideoForEmbed always stages (no ingest fields)', () => {
      assert.deepEqual(Object.keys(E.DownloadVideoForEmbed.Arguments.Payload).sort(), ['id', 'proxyUrl']);
    });

    it('retries a failed in-place read (proxy or original) once with the staged proxy, never on throttling', () => {
      assert.deepEqual(E.StartEmbedding.Catch[0].ErrorEquals, THROTTLE_BEDROCK);
      assert.equal(E.StartEmbedding.Catch[0].Next, 'EmbedFailed');
      assert.equal(E.StartEmbedding.Catch[1].Next, 'OriginalFailedForEmbed');
      assert.equal(E.OriginalFailedForEmbed.Choices[0].Next, 'DownloadVideoForEmbed');
      assert.equal(E.OriginalFailedForEmbed.Choices[0].Condition, `{% $embedSource in ${IN_PLACE} %}`);
      const retry = E.EmbedStatusChoice.Choices.find((c) => c.Next === 'DownloadVideoForEmbed');
      assert.equal(retry.Condition, `{% $embedStatus = 'Failed' and $embedSource in ${IN_PLACE} %}`);
      assert.equal(E.StartEmbedding.Arguments.Payload.format, '{% $sourceFormat %}');
      assert.equal(E.StoreNewEmbeddings.Output.videoSource, '{% $embedSource %}');
    });
  });
});

describe('Summarize and Chapterize Transcribe fallback', () => {
  for (const [f, map, sfx, start, complete, failed, check, src, proxySrc] of [
    ['summarize-content.asl.json', 'ProcessItemsSummarizer', 'ForTranscript', 'StartTranscribeForSummary', 'TranscribeCompleteChoice', 'SummaryFailed', 'CheckVideoForTranscript', 'UseSourceVideoUri', 'UseProxyVideoUri'],
    ['chapterize-content.asl.json', 'ProcessItemsChapterize', 'ForChapters', 'StartTranscribeForChapters', 'TranscribeCompleteChoiceChapters', 'ChapterizeFailed', 'CheckVideoForChapters', 'UseSourceVideoUriChapters', 'UseProxyVideoUriChapters'],
  ]) {
    it(`${f}: check-access gets the proxy URL ('' when none), and a proxy in place uses the s3Uri it returns`, () => {
      const P = mapStates(read(f), map);
      const build = P[`BuildSourceUri${sfx}`];
      assert.equal(build.QueryLanguage, 'JSONata');
      assert.match(build.Output, /'proxyUrl': \$states\.input\.proxyUrl \? \$states\.input\.proxyUrl : ''/);
      assert.equal(P[build.Next].Parameters['proxyUrl.$'], '$.transcribeSource.proxyUrl');
      assert.equal(P[build.Next].Parameters['s3Uri.$'], '$.transcribeSource.value');
      const choice = P[P[build.Next].Next];
      assert.deepEqual(choice.Choices[0], { And: [
        { Variable: '$.sourceAccess.accessible', BooleanEquals: true },
        { Variable: '$.sourceAccess.source', IsPresent: true },
        { Variable: '$.sourceAccess.source', StringEquals: 'proxy-in-place' },
      ], Next: proxySrc });
      assert.equal(choice.Choices[1].Next, src, 'a blank-setting result (no source) still takes the original path');
      assert.deepEqual(P[proxySrc].Parameters, { 'value.$': '$.sourceAccess.s3Uri', source: 'proxy-in-place' });
      assert.equal(P[proxySrc].Next, start);
      assert.equal(P[src].Next, start);
    });

    it(`${f}: a video in place Transcribe could not use is retried once through the staged copy or proxy`, () => {
      const P = mapStates(read(f), map);
      assert.equal(P[src].Parameters.source, 'direct-s3');
      assert.deepEqual(P[start].Catch[0].ErrorEquals, THROTTLE_TRANSCRIBE);
      assert.equal(P[start].Catch[0].Next, failed);
      assert.equal(P[start].Catch[1].Next, `OriginalFailed${sfx}`);
      assert.deepEqual(P[`OriginalFailed${sfx}`].Choices, [{ ...inPlaceOr('$.transcribeVideo.source'), Next: check }]);
      assert.equal(P[`OriginalFailed${sfx}`].Default, failed);
      const retry = P[complete].Choices.find((c) => c.Next === check);
      assert.deepEqual(retry.And, [
        { Variable: '$.transcribeStatus.status', StringEquals: 'FAILED' },
        inPlaceOr('$.transcribeVideo.source'),
      ]);
      // Every other way into StartTranscribe sets a staged source, so the retry runs once.
      const sources = Object.values(P).filter((s) => s.Type === 'Pass' && s.ResultPath === '$.transcribeVideo').map((s) => s.Parameters.source);
      assert.deepEqual(sources.sort(), ['direct-s3', 'proxy-in-place', 'staged-cache', 'staged-from-proxy']);
      // The retry target lists the staging bucket, then downloads the proxy: it never checks the original again.
      assert.equal(P[check].Parameters.action, 'check-video');
    });
  }
});

describe('no state machine touches S3 objects itself', () => {
  for (const f of fs.readdirSync(SM_DIR).filter((x) => x.endsWith('.asl.json'))) {
    it(f, () => {
      assert.doesNotMatch(fs.readFileSync(path.join(SM_DIR, f), 'utf-8'), /aws-sdk:s3:(put|delete|copy)Object/i);
    });
  }
});
