// VideoModelId: the Bedrock model the video and image understanding calls use
// (Summarize, Chapterize and the Reframe Custom scene analysis). The text-only
// calls (story research, graphics classification) and the agents keep their
// own models.
//
// Same two values as VideoModelId in scripts/deploy-pipeline.yaml and
// video_model_id in the Terraform module. cost-allocation/workflows.json has a
// profile entry per value (videoConsumers).
export const VIDEO_MODEL_IDS = ['us.amazon.nova-pro-v1:0', 'us.amazon.nova-2-lite-v1:0'] as const;
export const DEFAULT_VIDEO_MODEL_ID = VIDEO_MODEL_IDS[0];

export function resolveVideoModelId(raw: unknown): string {
  const id = String(raw ?? '').trim();
  if (id === '') return DEFAULT_VIDEO_MODEL_ID;
  if (!(VIDEO_MODEL_IDS as readonly string[]).includes(id)) {
    throw new Error(`VideoModelId ${JSON.stringify(id)} must be one of ${VIDEO_MODEL_IDS.join(', ')}`);
  }
  return id;
}
