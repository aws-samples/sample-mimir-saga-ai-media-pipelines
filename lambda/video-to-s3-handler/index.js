const { S3Client, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const { sourceMediaBucketPatterns, checkInPlace } = require('./source-media');

const s3Client = new S3Client();

/**
 * Returns the S3 URI of the video for `consumer` to read.
 *
 * With `consumer` ('transcribe' or 'nova-embeddings') and the item's ingest
 * source fields, the original is returned as is (source 'direct-s3') when its
 * bucket matches SOURCE_MEDIA_BUCKETS, this role's HeadObject succeeds and it
 * is within the consumer's limits (source-media.js). Nothing is written then.
 * Otherwise, or with `forceStage` (the retry after the consumer could not read
 * the original), the Mimir proxy is streamed into the staging bucket (source
 * 'staged-from-proxy'). A blank SOURCE_MEDIA_BUCKETS always stages, with no
 * HeadObject.
 */
exports.handler = async (event) => {
  const { proxyUrl, id: itemId, ingestSourceS3Bucket, ingestSourceFullPath, consumer, forceStage } = event;
  const bucket = process.env.VIDEO_STAGING_BUCKET;

  if (!bucket) {
    throw new Error('VIDEO_STAGING_BUCKET environment variable is not set');
  }
  if (!itemId) {
    throw new Error('itemId (id) is required');
  }

  // The original first: a readable original needs no proxy, so this runs
  // before the no-proxy check and an item Mimir is still processing does not
  // fail here.
  if (consumer && !forceStage) {
    const check = await checkInPlace({
      bucket: ingestSourceS3Bucket,
      key: ingestSourceFullPath,
      consumer,
      patterns: sourceMediaBucketPatterns(),
      head: (Bucket, Key) => s3Client.send(new HeadObjectCommand({ Bucket, Key })),
    });
    if (check.inPlace) {
      const s3Uri = `s3://${ingestSourceS3Bucket}/${ingestSourceFullPath}`;
      console.log(`Using the original in place for ${consumer}: ${s3Uri} (source: direct-s3)`);
      return { s3Uri, bucket: ingestSourceS3Bucket, key: ingestSourceFullPath, source: 'direct-s3', format: check.format };
    }
    console.log(`Not reading the original in place for ${consumer}: ${check.reason}; staging the Mimir proxy`);
  } else if (forceStage) {
    console.log(`Staging the Mimir proxy for item ${itemId}: the original could not be used`);
  }

  if (!proxyUrl) {
    // Mimir makes the proxy after ingest, so a new item can have none yet.
    throw new Error(`Mimir item ${itemId} is still processing (no proxy yet); retry when it is ready`);
  }

  console.log(`Streaming video for item ${itemId} from proxy URL to S3`);

  // Fetch the video stream from the proxy URL
  let response;
  try {
    response = await fetch(proxyUrl);
  } catch (err) {
    throw new Error(`Failed to fetch video: ${err.message}`);
  }

  if (!response.ok) {
    throw new Error(`Video download failed: HTTP ${response.status} ${response.statusText}`);
  }

  // Generate S3 key with timestamp
  const timestamp = Date.now();
  const key = `videos/${itemId}/${timestamp}.mp4`;

  // Stream the response body directly to S3 via multipart upload
  try {
    const upload = new Upload({
      client: s3Client,
      params: {
        Bucket: bucket,
        Key: key,
        Body: response.body,
        ContentType: 'video/mp4',
      },
    });

    await upload.done();
  } catch (err) {
    throw new Error(`S3 upload failed: ${err.name} - ${err.message}`);
  }

  const s3Uri = `s3://${bucket}/${key}`;
  console.log(`Video staged to ${s3Uri} (source: staged-from-proxy)`);

  return { s3Uri, bucket, key, source: 'staged-from-proxy', format: 'mp4' };
};
