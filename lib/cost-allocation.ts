import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import { Construct, IConstruct } from 'constructs';
import { resolveVideoModelId } from './video-model';
import { resolveHeadlineModelId } from './headline-model';
import { agentModelProfileSuffix } from './agent-model';

// Cost allocation tags. Two kinds:
//
// - Deployment tags (context costAllocationTags, parameters.json
//   CostAllocationTags): the customer's own key/value pairs, put on every
//   taggable resource with Tags.of(app). Empty by default, which leaves the
//   templates as they were.
// - The workflow tag (context workflowTagKey, default MimirSagaWorkflow; ''
//   turns it off): one value per resource naming the workflow that owns it,
//   read from cost-allocation/workflows.json, the same file the Terraform
//   module reads.
//
// Bedrock model spend has no resource of its own, so each workflow calls its
// models through a tagged application inference profile
// (createInferenceProfiles below); MediaConvert and Transcribe jobs get the
// tags at CreateJob / StartTranscriptionJob from the env vars jobTagEnvironment
// returns.

export const DEFAULT_WORKFLOW_TAG_KEY = 'MimirSagaWorkflow';

// At most 50 user tags per resource. One is the workflow tag and CDK puts one
// of its own on some resources (aws-cdk:auto-delete-objects on buckets), so a
// deployment can bring 48.
export const MAX_DEPLOYMENT_TAGS = 48;

// Priority above the default 100 of Tags.of(...).add, so a deployment tag that
// happens to use the workflow key cannot overwrite the workflow value.
const WORKFLOW_TAG_PRIORITY = 300;

export interface WorkflowMap {
  workflows: string[];
  default: string;
  stacks: Record<string, string>;
  agents: Record<string, string>;
  resources: Record<string, Record<string, string>>;
  bedrockProfiles: { profiles: Record<string, { workflow: string; model: string; consumers: string[]; videoConsumers?: string[]; headlineConsumers?: string[] }> };
}

let cachedMap: WorkflowMap | undefined;
export function loadWorkflowMap(): WorkflowMap {
  if (!cachedMap) {
    cachedMap = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cost-allocation', 'workflows.json'), 'utf8')) as WorkflowMap;
  }
  return cachedMap;
}

// Tag rules of the AWS tagging API: key 1-128 and value 0-256 characters of
// letters, digits, spaces and _ . : / = + - @, keys not starting with aws:.
const TAG_CHARS = /^[\p{L}\p{N}\s_.:/=+\-@]*$/u;

export function validateTag(key: string, value: string, what = 'cost allocation tag'): void {
  if (key.length < 1 || key.length > 128) throw new Error(`${what} key ${JSON.stringify(key)} must be 1-128 characters`);
  if (value.length > 256) throw new Error(`${what} ${JSON.stringify(key)}: value must be at most 256 characters`);
  if (!TAG_CHARS.test(key) || !TAG_CHARS.test(value)) {
    throw new Error(`${what} ${JSON.stringify(key)}: keys and values may contain only letters, digits, spaces and _ . : / = + - @`);
  }
  if (key.toLowerCase().startsWith('aws:')) throw new Error(`${what} key ${JSON.stringify(key)}: the aws: prefix is reserved by AWS`);
}

// costAllocationTags accepts a JSON object ({"CostCenter":"1234"}), its JSON
// string, or "k=v,k2=v2". Blank means no deployment tags.
export function parseCostAllocationTags(raw: unknown): Record<string, string> {
  if (raw == null) return {};
  let obj: Record<string, unknown>;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else if (typeof raw === 'string') {
    const s = raw.trim();
    if (s === '') return {};
    if (s.startsWith('{')) {
      try {
        obj = JSON.parse(s);
      } catch (e) {
        throw new Error(`costAllocationTags is not valid JSON: ${(e as Error).message}`);
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('costAllocationTags JSON must be an object of key/value strings');
    } else {
      obj = {};
      for (const part of s.split(',')) {
        if (part.trim() === '') continue;
        const i = part.indexOf('=');
        if (i < 0) throw new Error(`costAllocationTags entry ${JSON.stringify(part.trim())} is not key=value`);
        const k = part.slice(0, i).trim();
        if (k in obj) throw new Error(`costAllocationTags names ${JSON.stringify(k)} twice`);
        obj[k] = part.slice(i + 1).trim();
      }
    }
  } else {
    throw new Error('costAllocationTags must be a JSON object or "key=value,key2=value2"');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      throw new Error(`costAllocationTags ${JSON.stringify(k)}: value must be a string`);
    }
    validateTag(k, String(v));
    out[k] = String(v);
  }
  if (Object.keys(out).length > MAX_DEPLOYMENT_TAGS) {
    throw new Error(`costAllocationTags has ${Object.keys(out).length} tags; at most ${MAX_DEPLOYMENT_TAGS} fit with the workflow tag under the 50-tag limit`);
  }
  return out;
}

// '' (or 'none') turns the workflow tag off.
export function resolveWorkflowTagKey(raw: unknown): string {
  if (raw == null) return DEFAULT_WORKFLOW_TAG_KEY;
  const s = String(raw).trim();
  if (s === '' || s.toLowerCase() === 'none') return '';
  validateTag(s, 'shared', 'workflowTagKey');
  return s;
}

export interface CostAllocationSettings {
  deploymentTags: Record<string, string>;
  workflowTagKey: string;
  inferenceProfiles: boolean;
}

// The settings from app context (cdk.json, -c, or parameters.json, which
// bin/app.ts merges into context): CostAllocationTags, WorkflowTagKey and
// EnableBedrockInferenceProfiles.
export function costAllocationSettings(scope: IConstruct): CostAllocationSettings {
  const ctx = (k: string) => scope.node.tryGetContext(k);
  return {
    deploymentTags: parseCostAllocationTags(ctx('costAllocationTags')),
    workflowTagKey: resolveWorkflowTagKey(ctx('workflowTagKey')),
    inferenceProfiles: String(ctx('enableBedrockInferenceProfiles') ?? 'true') !== 'false',
  };
}

const stripPrefix = (name: string, prefix: string) => (name.startsWith(`${prefix}-`) ? name.slice(prefix.length + 1) : name);
// "msai-reframed-videos-${Token[AWS.AccountId.6]}-${Token[...]}" -> "reframed-videos"
const stripTokens = (name: string) => name.replace(/-?\$\{Token\[[^\]]*\]\}.*$/, '');
const kebab = (s: string) => s.replace(/_/g, '-');

// The workflows.json key of a resource, in the key space scripts/tf-parity.js
// uses, or undefined for a resource matched by stack or agent only.
function resourceKey(res: cdk.CfnResource, prefix: string): [string, string] | undefined {
  const props = (res as unknown as { _cfnProperties: Record<string, unknown> })._cfnProperties || {};
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const p = res as unknown as Record<string, unknown>;
  switch (res.cfnResourceType) {
    case 'AWS::Lambda::Function': {
      const n = str(p.functionName);
      return n ? ['lambda', stripPrefix(n, prefix)] : undefined;
    }
    case 'AWS::StepFunctions::StateMachine': {
      const n = str(p.stateMachineName);
      return n ? ['sfn', stripPrefix(n, prefix)] : undefined;
    }
    case 'AWS::S3::Bucket': {
      const n = str(p.bucketName);
      return n ? ['s3', stripTokens(stripPrefix(n, prefix))] : undefined;
    }
    case 'AWS::S3Vectors::VectorBucket': {
      const n = str(p.vectorBucketName);
      return n ? ['s3vectors', `bucket:${stripTokens(stripPrefix(n, prefix))}`] : undefined;
    }
    case 'AWS::S3Vectors::Index': {
      const n = str(p.indexName);
      return n ? ['s3vectors', `index:${n}`] : undefined;
    }
    case 'AWS::DynamoDB::Table': {
      const n = str(p.tableName);
      return n ? ['dynamodb', stripPrefix(n, prefix)] : undefined;
    }
    case 'AWS::BedrockAgentCore::Runtime': {
      const n = str(props.AgentRuntimeName);
      return n ? ['agentcore', stripPrefix(kebab(n), prefix)] : undefined;
    }
    case 'AWS::CloudWatch::Alarm': {
      // State machine failure alarms: <prefix>-<state machine key>-executions-failed.
      const n = str(p.alarmName);
      const m = n && /^(.*)-executions-failed$/.exec(stripPrefix(n, prefix));
      return m ? ['sfn', m[1]] : undefined;
    }
    case 'AWS::Bedrock::ApplicationInferenceProfile': {
      const n = str(p.inferenceProfileName);
      return n ? ['bedrock_profile', stripPrefix(n, prefix)] : undefined;
    }
    default:
      return undefined;
  }
}

// The workflow a construct belongs to: its own resource key first, then the
// AgentCore agent construct it sits in, then its stack, else the default.
export function workflowOf(node: IConstruct, prefix: string, map: WorkflowMap = loadWorkflowMap()): string {
  if (cdk.CfnResource.isCfnResource(node)) {
    const key = resourceKey(node, prefix);
    if (key) {
      const [cat, k] = key;
      const wf = cat === 'bedrock_profile' ? map.bedrockProfiles.profiles[k]?.workflow : map.resources[cat]?.[k];
      if (wf) return wf;
    }
  }
  const scopes = node.node.scopes.slice().reverse();
  // A role, policy or log group CDK creates inside a function or state
  // machine construct belongs to that function's or state machine's workflow,
  // so the role's tags can split Bedrock IAM-principal cost too.
  for (const scope of scopes.slice(1)) {
    const owner = scope.node.defaultChild;
    if (owner && owner !== node && cdk.CfnResource.isCfnResource(owner)) {
      const key = resourceKey(owner, prefix);
      const wf = key && map.resources[key[0]]?.[key[1]];
      if (wf) return wf;
    }
  }
  for (const scope of scopes) {
    const agentName = (scope as { agentName?: unknown }).agentName;
    if (typeof agentName === 'string' && map.agents[agentName]) return map.agents[agentName];
    if (cdk.Stack.isStack(scope)) {
      const suffix = scope.node.id.replace(/^[A-Za-z0-9]+-/, '');
      if (map.stacks[suffix]) return map.stacks[suffix];
    }
  }
  return map.default;
}

// AgentCore runtime, memory and gateway are declared as plain CfnResource
// (lib/constructs/agentcore.ts, multi-agent-core.ts, mcp-gateway-stack.ts),
// which Tags.of cannot reach. Their Tags property is a key -> value map.
const MAP_TAGGED_RAW_TYPES = new Set([
  'AWS::BedrockAgentCore::Runtime',
  'AWS::BedrockAgentCore::Memory',
  'AWS::BedrockAgentCore::Gateway',
]);

function setWorkflowTag(node: cdk.CfnResource, key: string, value: string): void {
  const tm = cdk.TagManager.isTaggable(node) ? node.tags : (node as unknown as cdk.ITaggableV2).cdkTagManager;
  tm.setTag(key, value, WORKFLOW_TAG_PRIORITY);
}

function stateMachineLogGroup(sm: cdk.CfnResource): cdk.CfnResource | undefined {
  const stack = cdk.Stack.of(sm);
  const logging = stack.resolve((sm as unknown as { loggingConfiguration?: unknown }).loggingConfiguration);
  const arn = logging?.destinations?.[0]?.cloudWatchLogsLogGroup?.logGroupArn
    ?? logging?.Destinations?.[0]?.CloudWatchLogsLogGroup?.LogGroupArn;
  const id = arn?.['Fn::GetAtt']?.[0];
  if (!id) return undefined;
  return stack.node.findAll().find(
    (c): c is cdk.CfnResource => cdk.CfnResource.isCfnResource(c) && c.cfnResourceType === 'AWS::Logs::LogGroup' && stack.getLogicalId(c) === id,
  );
}

class WorkflowTagAspect implements cdk.IAspect {
  constructor(private readonly settings: CostAllocationSettings, private readonly prefix: string) {}

  visit(node: IConstruct): void {
    if (!cdk.CfnResource.isCfnResource(node)) return;
    const { workflowTagKey, deploymentTags } = this.settings;
    const wf = workflowTagKey ? workflowOf(node, this.prefix) : undefined;
    if (cdk.TagManager.isTaggable(node) || cdk.TagManager.isTaggableV2(node)) {
      if (workflowTagKey && wf) {
        setWorkflowTag(node, workflowTagKey, wf);
        // A state machine's log group is its sibling, not its child: tag it
        // with the state machine's workflow (Terraform keys it the same way).
        if (node.cfnResourceType === 'AWS::StepFunctions::StateMachine') {
          const logGroup = stateMachineLogGroup(node);
          if (logGroup) setWorkflowTag(logGroup, workflowTagKey, wf);
        }
      }
      return;
    }
    if (MAP_TAGGED_RAW_TYPES.has(node.cfnResourceType)) {
      const tags: Record<string, string> = { ...deploymentTags };
      if (workflowTagKey && wf) tags[workflowTagKey] = wf;
      if (Object.keys(tags).length) node.addPropertyOverride('Tags', tags);
    }
  }
}

// Called once from bin/app.ts, after every stack is created.
export function applyCostAllocationTags(app: cdk.App, prefix: string): CostAllocationSettings {
  const settings = costAllocationSettings(app);
  for (const [k, v] of Object.entries(settings.deploymentTags)) cdk.Tags.of(app).add(k, v);
  cdk.Aspects.of(app).add(new WorkflowTagAspect(settings, prefix));
  return settings;
}

// ---------------------------------------------------------------- Bedrock

// A system inference profile id starts with a geography prefix
// (us.amazon.nova-pro-v1:0, global.anthropic...). Anything else is a
// foundation model id.
const SYSTEM_PROFILE_PREFIX = /^(us|eu|apac|jp|au|ca|us-gov|global)\./;

export function modelSourceArn(stack: cdk.Stack, modelId: string): string {
  return SYSTEM_PROFILE_PREFIX.test(modelId)
    ? `arn:${stack.partition}:bedrock:${stack.region}:${stack.account}:inference-profile/${modelId}`
    : `arn:${stack.partition}:bedrock:${stack.region}::foundation-model/${modelId}`;
}

export interface InferenceProfiles {
  // Consumer ("lambda:<key>" / "agentcore:<key>") -> BEDROCK_INFERENCE_PROFILES
  // value: {"<workflow>": {"<model id>": "<profile ARN>"}}.
  envFor(consumer: string): Record<string, string>;
}

// A profile entry's consumers in a deployment whose video model (context
// videoModelId) is `videoModelId` and whose headline model (context
// headlineModelId) is `headlineModelId`: its consumers, plus its
// videoConsumers / headlineConsumers when the entry is for that model.
export function profileConsumers(def: WorkflowMap['bedrockProfiles']['profiles'][string], videoModelId: string, headlineModelId: string): string[] {
  return [
    ...def.consumers,
    ...(def.model === videoModelId ? def.videoConsumers ?? [] : []),
    ...(def.model === headlineModelId ? def.headlineConsumers ?? [] : []),
  ];
}

// Creates the application inference profiles whose consumers match
// `consumerKind` ("lambda" or "agentcore") in this stack. Returns no env vars
// when profiles are turned off, so callers keep calling today's model ids.
export function createInferenceProfiles(
  scope: Construct,
  prefix: string,
  consumerKind: 'lambda' | 'agentcore',
  agentModelId: string,
  // false for a consumer this deployment does not create (e.g. the
  // xml-processor agent with enableSagaFeeds=false): no profile is made for it.
  deployed: (consumer: string) => boolean = () => true,
): InferenceProfiles {
  const stack = cdk.Stack.of(scope);
  const settings = costAllocationSettings(scope);
  const videoModelId = resolveVideoModelId(scope.node.tryGetContext('videoModelId'));
  const headlineModelId = resolveHeadlineModelId(scope.node.tryGetContext('headlineModelId'));
  const byConsumer: Record<string, Record<string, Record<string, string>>> = {};
  if (settings.inferenceProfiles) {
    for (const [key, def] of Object.entries(loadWorkflowMap().bedrockProfiles.profiles)) {
      const consumers = profileConsumers(def, videoModelId, headlineModelId).filter((c) => c.startsWith(`${consumerKind}:`) && deployed(c));
      if (!consumers.length) continue;
      const modelId = def.model === 'agent-model' ? agentModelId : def.model;
      const profile = new bedrock.CfnApplicationInferenceProfile(scope, `InferenceProfile-${key}`, {
        // The agent-model profile is named after the model unless it is the
        // default (lib/agent-model.ts agentModelProfileSuffix).
        inferenceProfileName: `${prefix}-${key}${def.model === 'agent-model' ? agentModelProfileSuffix(modelId) : ''}`,
        // Description allows only ^([0-9a-zA-Z:.][ _-]?)+$ (no parentheses or commas).
        description: `Cost allocation for the ${def.workflow} workflow calling ${modelId}`,
        modelSource: { copyFrom: modelSourceArn(stack, modelId) },
      });
      for (const c of consumers) {
        ((byConsumer[c] = byConsumer[c] || {})[def.workflow] = byConsumer[c][def.workflow] || {})[modelId] =
          profile.attrInferenceProfileArn;
      }
    }
  }
  const map = loadWorkflowMap();
  return {
    envFor(consumer: string): Record<string, string> {
      const m = byConsumer[consumer];
      if (!m) return {};
      const [kind, key] = consumer.split(':');
      return {
        BEDROCK_INFERENCE_PROFILES: stack.toJsonString(m),
        // The workflow whose profile a call uses when its event names none.
        COST_WORKFLOW: map.resources[kind]?.[key] ?? map.default,
      };
    },
  };
}

// Env vars for code that tags jobs it starts (MediaConvert CreateJob,
// Transcribe StartTranscriptionJob): the deployment tags, the workflow tag key
// and the caller's own workflow (an event's costWorkflow overrides it).
export function jobTagEnvironment(scope: IConstruct, workflow: string): Record<string, string> {
  const s = costAllocationSettings(scope);
  return {
    COST_ALLOCATION_TAGS: JSON.stringify(s.deploymentTags),
    WORKFLOW_TAG_KEY: s.workflowTagKey,
    COST_WORKFLOW: workflow,
  };
}
