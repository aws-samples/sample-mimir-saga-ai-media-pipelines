// SourceMediaBucketArns: customer media buckets the Summarize, Chapterize, Embed
// and Rough Cut Lambdas may read the Mimir proxy (first) or the original from in
// place (s3:GetObject on <arn>/* only). Comma-separated S3 bucket ARNs; the IAM
// wildcards '*' and '?' are allowed in the bucket name, e.g.
// arn:aws:s3:::example-upload-*. Blank = no grant: the Lambdas stage the Mimir
// proxy unless the original is readable another way.

// A bucket ARN with no key part: lowercase letters, digits, '.', '-', and the
// IAM wildcards in the name.
// Same pattern as SourceMediaBucketArns in scripts/deploy-pipeline.yaml and
// source_media_bucket_arns in the Terraform module.
const BUCKET_ARN = /^arn:aws[a-z-]*:s3:::[a-z0-9.*?-]{1,63}$/;

export function resolveSourceMediaBucketArns(raw: unknown): string[] {
  const arns = [...new Set(String(raw ?? '').split(',').map((v) => v.trim()).filter((v) => v !== ''))];
  for (const arn of arns) {
    if (!BUCKET_ARN.test(arn)) {
      throw new Error(
        `SourceMediaBucketArns entry ${JSON.stringify(arn)} is not an S3 bucket ARN. ` +
        'Use comma-separated bucket ARNs with no key part, e.g. ' +
        '"arn:aws:s3:::example-upload-*,arn:aws:s3:::media-archive"; "*" and "?" are allowed in the bucket name.');
    }
  }
  return arns;
}

// Bucket name patterns for the Lambdas (SOURCE_MEDIA_BUCKETS), so they skip
// the HeadObject for a bucket the role cannot read.
export function sourceMediaBucketPatterns(arns: string[]): string[] {
  return arns.map((arn) => arn.slice(arn.indexOf(':::') + 3));
}
