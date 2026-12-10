#!/usr/bin/env node
// CDK vs Terraform parity check.
//
//   node scripts/tf-parity.js --cdk-out cdk.out --tf-json plan.json \
//     [--tf-prefix msaitf] [--cdk-prefix msai] [--tf-ssm-prefix /msaitf] \
//     [--cdk-ssm-prefix ""] [--allowlist terraform/tests/parity-allowlist.json] \
//     [--mocked-plan] [--json]
//
//   --fail-on-unknown  also exit 1 when the plan leaves a compared value unknown,
//               so an unknown can never pass a difference silently.
//   --mocked-plan  the plan came from `terraform test` with mock_provider "aws"
//               (scripts/tf-drift-check.sh, CI). Mock ids and ARNs are shared by
//               every resource of a type, so API methods are placed by their
//               for_each key and mock Lambda/secret ARNs in state machine
//               definitions match any ARN of that kind (see mockMatches).
//
// Inputs:
//   --cdk-out   directory with the synthesized *.template.json files (credential-free
//               `npx cdk synth --quiet`, see .github/workflows/ci.yml)
//   --tf-json   `terraform show -json <planfile>` (plan) or `terraform show -json`
//               (state, after apply). A plan leaves values that depend on resources
//               not yet created unknown; those items are reported as "unknown", not
//               as mismatches. Run against state for full IAM and API coverage.
//
// Matching follows the naming rule in the Terraform contract: every physical name
// `<prefix>-<suffix>` is matched by `<suffix>`; resources CDK leaves unnamed are
// matched by the kebab-case construct id. Compared per category: Lambda functions
// (runtime, architecture, memory, timeout, environment variable keys, layer count),
// IAM actions per role, SSM parameter names, Step Functions definitions (normalized),
// S3 buckets, S3 Vectors buckets/indexes, DynamoDB tables, secrets, API Gateway
// methods (APIs keyed by kebab-case Name) and AgentCore runtimes ("-" and "_"
// are equivalent: AgentCore names allow only "_"), and the MCP gateway target
// name (verbatim, not prefix-matched: it prefixes every MCP tool name). CDK plumbing Lambdas
// (custom-resource providers, no FunctionName) are not compared, and neither are
// resource types outside these categories (alarms, log deliveries, Cognito).
//
// Allowlist file (JSON, all keys optional):
//   { "aliases":  { "<category>": { "<tf key>": "<cdk key>" } },
//     "ignore":   [ "<category>:<key>[:<field>]", "<category>:*" ],
//     "notes":    { "<category>:<key>": "why" } }
// A mismatch whose id ("category:key:field", "category:key" or "category:*")
// matches an ignore entry is printed as "allowed" and does not fail the run.
//
// Exit code: 0 when every mismatch is allowed, 1 on any other mismatch, 2 on bad input.
// No dependencies beyond Node.js built-ins; reads files only, no network, no AWS.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ACCOUNT = 'ACCOUNT';
const REGION = 'REGION';
const PARTITION = 'PARTITION';
const PFX = 'PFX';

// ---------------------------------------------------------------- helpers

const kebab = (s) =>
  String(s)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[_\s/.]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const stripPrefix = (name, prefix) => {
  if (typeof name !== 'string') return name;
  for (const p of [PFX, prefix].filter(Boolean)) {
    const re = new RegExp(`^${escapeRe(p)}[-_/]`);
    if (re.test(name)) return name.replace(re, '');
  }
  return name;
};

// Replace account ids, regions, partitions and the deployment prefix with fixed
// tokens, and collapse ARNs whose physical id differs by design (secret suffix).
function normalizeString(s, prefix) {
  let out = String(s);
  out = out.replace(/arn:aws(-[a-z]+)*:/g, `arn:${PARTITION}:`);
  out = out.replace(/\b(?:us|eu|ap|sa|ca|me|af|il|mx)-(?:gov-)?[a-z]+-\d\b/g, REGION);
  out = out.replace(/(?<![0-9])\d{12}(?![0-9])/g, ACCOUNT);
  if (prefix) out = out.replace(new RegExp(`(^|[^A-Za-z0-9])${escapeRe(prefix)}(?=[-_])`, 'g'), `$1${PFX}`);
  // The ARN may end a JSON string or sit in a JSONata expression ('...').
  out = out.replace(
    /arn:PARTITION:secretsmanager:REGION:ACCOUNT:secret:([A-Za-z0-9/_+=.@-]+?)(?:-[A-Za-z0-9]{6})?(?=["'\s,})\]]|$)/g,
    (_, name) => `<<secret:${kebab(stripPrefix(name, prefix))}>>`,
  );
  return out;
}

// Deterministic JSON: sorted object keys, so key order never counts as a difference.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function actionsFromPolicy(doc) {
  if (doc == null) return null;
  const d = typeof doc === 'string' ? JSON.parse(doc) : doc;
  const stmts = Array.isArray(d.Statement) ? d.Statement : [d.Statement];
  const out = [];
  for (const st of stmts.filter(Boolean)) {
    const deny = st.Effect === 'Deny' ? 'deny:' : '';
    for (const [field, tag] of [['Action', ''], ['NotAction', 'not:']]) {
      const a = st[field];
      if (a == null) continue;
      for (const x of Array.isArray(a) ? a : [a]) out.push(`${deny}${tag}${String(x).toLowerCase()}`);
    }
  }
  return out;
}

const uniqSorted = (a) => [...new Set(a)].sort();

// Value of tag `key` in a CloudFormation Tags list ([{Key, Value}]) or map, or
// a Terraform tags map; undefined when absent.
function tagValue(tags, key) {
  if (!tags || !key) return undefined;
  if (Array.isArray(tags)) {
    const t = tags.find((x) => x && x.Key === key);
    return t ? t.Value : undefined;
  }
  return typeof tags === 'object' ? tags[key] : undefined;
}
const DEFAULT_WORKFLOW_TAG_KEY = 'MimirSagaWorkflow';

const bucketKey = (name, prefix) =>
  stripPrefix(normalizeString(name, prefix), prefix).replace(/-ACCOUNT(-REGION)?$/, '');

// ---------------------------------------------------------------- CDK side

function loadCdkTemplates(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.template.json'));
  if (!files.length) throw new Error(`no *.template.json in ${dir}`);
  return Object.fromEntries(files.map((f) => [f.replace(/\.template\.json$/, ''), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'))]));
}

// Construct id used as key for resources CDK leaves unnamed: the last path segment
// that is not "Resource"/"Default", kebab-cased.
function constructKey(meta, logicalId) {
  const p = meta && meta['aws:cdk:path'];
  if (!p) return kebab(logicalId.replace(/[0-9A-F]{8}$/, ''));
  const segs = p.split('/').slice(1).filter((s) => s !== 'Resource' && s !== 'Default');
  return kebab(segs[segs.length - 1] || logicalId);
}

function extractCdk(templates, opts = {}) {
  const prefix = opts.cdkPrefix || 'msai';
  const wfKey = opts.workflowTagKey === undefined ? DEFAULT_WORKFLOW_TAG_KEY : opts.workflowTagKey;
  const wf = (p) => tagValue(p.Tags, wfKey) ?? null;
  const ssmPrefix = opts.cdkSsmPrefix || '';
  const model = emptyModel();
  const gaps = [];

  // Pass 1: every resource, by logical id, with stack.
  const all = {};
  for (const [stack, tpl] of Object.entries(templates)) {
    for (const [id, r] of Object.entries(tpl.Resources || {})) all[`${stack}::${id}`] = { ...r, stack, id };
  }

  let cur = null;
  const L = (id) => `${cur}::${id}`;
  const resolveName = (v) => resolve(v);
  const physical = {};
  // Pass 2: physical names and ARNs for intrinsic resolution.
  for (const [sid, r] of Object.entries(all)) {
    cur = r.stack;
    const id = r.id;
    const p = r.Properties || {};
    switch (r.Type) {
      case 'AWS::Lambda::Function':
        if (p.FunctionName) {
          const n = resolveName(p.FunctionName);
          physical[sid] = { ref: n, Arn: `arn:${PARTITION}:lambda:${REGION}:${ACCOUNT}:function:${n}` };
        }
        break;
      case 'AWS::StepFunctions::StateMachine': {
        const n = p.StateMachineName ? resolveName(p.StateMachineName) : `${prefix}-${constructKey(r.Metadata, id)}`;
        const arn = `arn:${PARTITION}:states:${REGION}:${ACCOUNT}:stateMachine:${n}`;
        physical[sid] = { ref: arn, Arn: arn, Name: n };
        break;
      }
      case 'AWS::S3::Bucket':
        if (p.BucketName) {
          const n = resolveName(p.BucketName);
          physical[sid] = { ref: n, Arn: `arn:${PARTITION}:s3:::${n}` };
        }
        break;
      case 'AWS::DynamoDB::Table':
        if (p.TableName) {
          const n = resolveName(p.TableName);
          physical[sid] = { ref: n, Arn: `arn:${PARTITION}:dynamodb:${REGION}:${ACCOUNT}:table/${n}` };
        }
        break;
      case 'AWS::SecretsManager::Secret': {
        const n = p.Name ? resolveName(p.Name) : constructKey(r.Metadata, id);
        const arn = `arn:${PARTITION}:secretsmanager:${REGION}:${ACCOUNT}:secret:${n}`;
        physical[sid] = { ref: arn, Arn: arn };
        break;
      }
      case 'AWS::SSM::Parameter':
        if (p.Name) physical[sid] = { ref: resolveName(p.Name) };
        break;
      default:
    }
  }

  function resolve(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(resolve);
    if (v.Ref) {
      const pseudo = { 'AWS::AccountId': ACCOUNT, 'AWS::Region': REGION, 'AWS::Partition': 'aws', 'AWS::URLSuffix': 'amazonaws.com' };
      if (pseudo[v.Ref]) return pseudo[v.Ref];
      if (physical[L(v.Ref)]) return physical[L(v.Ref)].ref;
      return `<<ref:${constructKey(all[L(v.Ref)] && all[L(v.Ref)].Metadata, v.Ref)}>>`;
    }
    if (v['Fn::GetAtt']) {
      const [id, attr] = Array.isArray(v['Fn::GetAtt']) ? v['Fn::GetAtt'] : v['Fn::GetAtt'].split('.');
      if (physical[L(id)] && physical[L(id)][attr]) return physical[L(id)][attr];
      return `<<getatt:${constructKey(all[L(id)] && all[L(id)].Metadata, id)}.${attr}>>`;
    }
    if (v['Fn::Join']) {
      const [sep, parts] = v['Fn::Join'];
      return resolve(parts).join(sep);
    }
    if (v['Fn::Sub']) {
      const [str, vars] = Array.isArray(v['Fn::Sub']) ? v['Fn::Sub'] : [v['Fn::Sub'], {}];
      return str.replace(/\$\{([^}]+)\}/g, (_, name) => {
        if (vars && vars[name] !== undefined) return resolve(vars[name]);
        if (name.includes('.') && !name.startsWith('AWS::')) {
          const [id, attr] = name.split('.');
          return resolve({ 'Fn::GetAtt': [id, attr] });
        }
        return resolve({ Ref: name });
      });
    }
    if (v['Fn::Select']) {
      const [i, list] = v['Fn::Select'];
      const l = resolve(list);
      return Array.isArray(l) ? l[i] : `<<fn>>`;
    }
    if (v['Fn::Split']) {
      const [sep, s] = v['Fn::Split'];
      const r = resolve(s);
      return typeof r === 'string' ? r.split(sep) : `<<fn>>`;
    }
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0].startsWith('Fn::')) return '<<fn>>';
    return Object.fromEntries(keys.map((k) => [k, resolve(v[k])]));
  }

  // Role owners: a Lambda's role is keyed lambda:<key>, a state machine's sfn:<key>.
  const roleOwner = {};
  const lambdaKeyOf = {};
  for (const [sid, r] of Object.entries(all)) {
    cur = r.stack;
    const id = r.id;
    const p = r.Properties || {};
    if (r.Type === 'AWS::Lambda::Function' && p.FunctionName) {
      const key = stripPrefix(normalizeString(resolve(p.FunctionName), prefix), prefix);
      lambdaKeyOf[sid] = key;
      const roleId = p.Role && p.Role['Fn::GetAtt'] && L(p.Role['Fn::GetAtt'][0]);
      if (roleId && !roleOwner[roleId]) roleOwner[roleId] = `lambda:${key}`;
      const env = (p.Environment && p.Environment.Variables) || {};
      model.lambda[key] = {
        runtime: p.PackageType === 'Image' ? 'image' : p.Runtime || 'unknown',
        architecture: (p.Architectures && p.Architectures[0]) || 'x86_64',
        memory: p.MemorySize || 128,
        timeout: p.Timeout || 3,
        env_keys: Object.keys(env).sort(),
        layers: (p.Layers || []).length,
        workflow: wf(p),
      };
    }
    if (r.Type === 'AWS::StepFunctions::StateMachine') {
      const key = stripPrefix(normalizeString(physical[sid].Name, prefix), prefix);
      const roleId = p.RoleArn && p.RoleArn['Fn::GetAtt'] && L(p.RoleArn['Fn::GetAtt'][0]);
      if (roleId && !roleOwner[roleId]) roleOwner[roleId] = `sfn:${key}`;
      let def = p.DefinitionString != null ? resolve(p.DefinitionString) : p.Definition;
      if (def && typeof def === 'object') def = JSON.stringify(def);
      if (p.DefinitionSubstitutions) {
        const subs = resolve(p.DefinitionSubstitutions);
        def = def.replace(/\$\{([A-Za-z0-9_]+)\}/g, (m, k) => (subs[k] !== undefined ? String(subs[k]) : m));
      }
      model.sfn[key] = { type: p.StateMachineType || 'STANDARD', definition: canonicalDefinition(def, prefix), workflow: wf(p) };
    }
  }

  const roleActions = {};
  const addActions = (roleId, acts) => {
    const owner = roleOwner[roleId] || `role:${constructKey(all[roleId] && all[roleId].Metadata, all[roleId] ? all[roleId].id : roleId)}`;
    roleActions[owner] = (roleActions[owner] || []).concat(acts);
  };
  for (const [sid, r] of Object.entries(all)) {
    cur = r.stack;
    const id = r.id;
    const p = r.Properties || {};
    if (r.Type === 'AWS::IAM::Role') {
      addActions(sid, []);
      for (const pol of p.Policies || []) addActions(sid, actionsFromPolicy(pol.PolicyDocument));
      for (const m of p.ManagedPolicyArns || []) {
        const arn = String(resolve(m));
        addActions(sid, [`managed:${arn.split('/').pop()}`]);
      }
    }
    if (r.Type === 'AWS::IAM::Policy' || r.Type === 'AWS::IAM::ManagedPolicy') {
      for (const ref of p.Roles || []) if (ref && ref.Ref) addActions(L(ref.Ref), actionsFromPolicy(p.PolicyDocument));
    }
  }
  // Roles that belong to CDK plumbing Lambdas (no FunctionName) are not compared.
  for (const [sid, r] of Object.entries(all)) {
    cur = r.stack;
    const id = r.id;
    if (r.Type !== 'AWS::Lambda::Function' || (r.Properties || {}).FunctionName) continue;
    const roleId = r.Properties.Role && r.Properties.Role['Fn::GetAtt'] && L(r.Properties.Role['Fn::GetAtt'][0]);
    const owner = roleId && all[roleId] && `role:${constructKey(all[roleId].Metadata, all[roleId].id)}`;
    if (owner && !roleOwner[roleId]) delete roleActions[owner];
  }
  for (const [k, a] of Object.entries(roleActions)) model.iam[k] = uniqSorted(a);

  const seen = {};
  for (const [sid, r] of Object.entries(all)) {
    cur = r.stack;
    const id = r.id;
    const p = r.Properties || {};
    switch (r.Type) {
      case 'AWS::SSM::Parameter': {
        let n = resolve(p.Name);
        if (typeof n !== 'string') break;
        if (ssmPrefix && n.startsWith(ssmPrefix)) n = n.slice(ssmPrefix.length);
        model.ssm[normalizeString(n, prefix)] = { type: p.Type || 'String' };
        break;
      }
      case 'AWS::S3::Bucket':
        if (physical[sid]) model.s3[bucketKey(physical[sid].ref, prefix)] = { workflow: wf(p) };
        break;
      case 'AWS::S3Vectors::VectorBucket':
        model.s3vectors[`bucket:${bucketKey(resolve(p.VectorBucketName), prefix)}`] = { workflow: wf(p) };
        break;
      case 'AWS::S3Vectors::Index':
        model.s3vectors[`index:${bucketKey(resolve(p.IndexName), prefix)}`] = {
          dimension: p.Dimension, distance_metric: p.DistanceMetric, data_type: p.DataType, workflow: wf(p),
        };
        break;
      case 'AWS::DynamoDB::Table': {
        const key = physical[sid] ? stripPrefix(normalizeString(physical[sid].ref, prefix), prefix) : constructKey(r.Metadata, id);
        const ks = p.KeySchema || [];
        model.dynamodb[key] = {
          hash_key: (ks.find((k) => k.KeyType === 'HASH') || {}).AttributeName,
          range_key: (ks.find((k) => k.KeyType === 'RANGE') || {}).AttributeName || null,
          billing_mode: p.BillingMode || 'PROVISIONED',
          workflow: wf(p),
        };
        break;
      }
      case 'AWS::SecretsManager::Secret': {
        let key = kebab(stripPrefix(p.Name ? resolve(p.Name) : constructKey(r.Metadata, id), prefix));
        if (seen[`secret:${key}`]) {
          gaps.push(`secret key "${key}" exists in ${seen[`secret:${key}`]} and ${r.stack}; the ${r.stack} copy is keyed "${kebab(r.stack.replace(/^[A-Z]+-|Stack$/g, ''))}-${key}"`);
          key = `${kebab(r.stack.replace(/^[A-Z]+-|Stack$/g, ''))}-${key}`;
        }
        seen[`secret:${key}`] = r.stack;
        model.secret[key] = { generated: !!p.GenerateSecretString, workflow: wf(p) };
        break;
      }
      case 'AWS::BedrockAgentCore::Runtime': {
        const key = kebab(stripPrefix(resolve(p.AgentRuntimeName), prefix));
        const proto = p.ProtocolConfiguration;
        model.agentcore[key] = {
          protocol: typeof proto === 'string' ? proto : (proto && proto.ServerProtocol) || 'HTTP',
          network_mode: (p.NetworkConfiguration && p.NetworkConfiguration.NetworkMode) || 'PUBLIC',
          env_keys: Object.keys(p.EnvironmentVariables || {}).sort(),
          workflow: wf(p),
        };
        break;
      }
      case 'AWS::Bedrock::ApplicationInferenceProfile': {
        // Cost allocation profiles (lib/cost-allocation.ts): keyed by name
        // without the prefix; the model they copy and their workflow tag.
        const key = stripPrefix(normalizeString(resolve(p.InferenceProfileName), prefix), prefix);
        model.bedrock_profile[key] = {
          copy_from: normalizeString(resolve(p.ModelSource && p.ModelSource.CopyFrom), prefix),
          workflow: wf(p),
        };
        break;
      }
      case 'AWS::BedrockAgentCore::GatewayTarget': {
        // The target name prefixes every MCP tool name ("<target>___<tool>"),
        // so it is compared verbatim, not prefix-normalized. Each deployment
        // has one gateway with one target.
        model.mcp_gateway['mcp-server'] = { target_name: resolve(p.Name) };
        break;
      }
      default:
    }
  }

  // API Gateway methods: "METHOD /path" per API.
  const pathOf = (resId, depth = 0) => {
    if (depth > 30) return '/?';
    if (resId && resId['Fn::GetAtt'] && resId['Fn::GetAtt'][1] === 'RootResourceId') return '';
    const r = resId && resId.Ref && all[L(resId.Ref)];
    if (!r) return '/?';
    return `${pathOf(r.Properties.ParentId, depth + 1)}/${r.Properties.PathPart}`;
  };
  for (const [, r] of Object.entries(all)) {
    cur = r.stack;
    if (r.Type !== 'AWS::ApiGateway::Method') continue;
    const p = r.Properties;
    const apiId = p.RestApiId && p.RestApiId.Ref;
    // Keyed by the API's Name (kebab-case), the attribute both sides set.
    const apiRes = apiId && all[L(apiId)];
    const api = apiRes ? kebab(stripPrefix(String(resolve(apiRes.Properties.Name) || constructKey(apiRes.Metadata, apiId)), prefix)) : '?';
    const sig = `${p.HttpMethod} ${pathOf(p.ResourceId) || '/'}`;
    (model.api[api] = model.api[api] || []).push(sig);
  }
  for (const k of Object.keys(model.api)) model.api[k].sort();

  return { model, gaps };
}

function canonicalDefinition(def, prefix) {
  if (def == null) return null;
  const s = normalizeString(def, prefix);
  try {
    return canonical(JSON.parse(s));
  } catch {
    return s;
  }
}

// ---------------------------------------------------------------- Terraform side

const UNKNOWN = Symbol('unknown');

// Instances from `terraform show -json`: plan (resource_changes, with after_unknown)
// or state (values.root_module). Returns [{type, address, index, v, u}] where `u`
// mirrors `v` with true for unknown leaves.
function tfInstances(doc) {
  const out = [];
  if (Array.isArray(doc.resource_changes)) {
    for (const rc of doc.resource_changes) {
      if (rc.mode !== 'managed') continue;
      const actions = (rc.change && rc.change.actions) || [];
      if (actions.length === 1 && actions[0] === 'delete') continue;
      out.push({ type: rc.type, address: rc.address, index: rc.index, v: rc.change.after || {}, u: rc.change.after_unknown || {} });
    }
    return out;
  }
  const walk = (m) => {
    if (!m) return;
    for (const r of m.resources || []) {
      if (r.mode === 'managed') out.push({ type: r.type, address: r.address, index: r.index, v: r.values || {}, u: {} });
    }
    for (const c of m.child_modules || []) walk(c);
  };
  walk(doc.values && doc.values.root_module);
  if (!out.length && !(doc.values || doc.planned_values)) throw new Error('not a terraform show -json document');
  return out;
}

const isUnknown = (u, k) => u && (u === true || u[k] === true);
const first = (x) => (Array.isArray(x) ? x[0] : x) || {};

function extractTf(doc, opts = {}) {
  const prefix = opts.tfPrefix || 'msai';
  const wfKey = opts.workflowTagKey === undefined ? DEFAULT_WORKFLOW_TAG_KEY : opts.workflowTagKey;
  // The workflow tag from the resource's own tags (tags_all also holds the
  // provider default_tags, which never carry it).
  const wf = (i) => (isUnknown(i.u, 'tags') ? UNKNOWN : tagValue(i.v.tags, wfKey) ?? tagValue(i.v.tags_all, wfKey) ?? null);
  const ssmPrefix = opts.tfSsmPrefix || '';
  const model = emptyModel();
  const unknown = [];
  const inst = tfInstances(doc);
  const byType = (t) => inst.filter((i) => i.type === t);

  const lambdaByRoleArn = {};
  for (const i of byType('aws_lambda_function')) {
    const { v, u } = i;
    if (typeof v.function_name !== 'string') { unknown.push(`lambda:${i.address}:function_name`); continue; }
    const key = stripPrefix(normalizeString(v.function_name, prefix), prefix);
    const envV = first(v.environment).variables || {};
    const envU = first(u.environment).variables;
    const envKeys = uniqSorted([...Object.keys(envV), ...(envU && typeof envU === 'object' ? Object.keys(envU) : [])]);
    if (envU === true) unknown.push(`lambda:${key}:env_keys`);
    const layersN = Math.max((v.layers || []).length, Array.isArray(u.layers) ? u.layers.length : 0);
    model.lambda[key] = {
      runtime: v.package_type === 'Image' ? 'image' : v.runtime || 'unknown',
      architecture: (v.architectures && v.architectures[0]) || 'x86_64',
      memory: v.memory_size || 128,
      timeout: v.timeout || 3,
      // A map with any unknown value is unknown as a whole at plan time.
      env_keys: envU === true ? UNKNOWN : envKeys,
      layers: u.layers === true ? UNKNOWN : layersN,
      workflow: wf(i),
    };
    if (typeof v.role === 'string') lambdaByRoleArn[v.role] = v.role in lambdaByRoleArn ? null : key;
  }

  const sfnByRoleArn = {};
  for (const i of byType('aws_sfn_state_machine')) {
    const { v, u } = i;
    if (typeof v.name !== 'string') { unknown.push(`sfn:${i.address}:name`); continue; }
    const key = stripPrefix(normalizeString(v.name, prefix), prefix);
    model.sfn[key] = {
      type: v.type || 'STANDARD',
      definition: isUnknown(u, 'definition') || v.definition == null ? UNKNOWN : canonicalDefinition(v.definition, prefix),
      workflow: wf(i),
    };
    if (typeof v.role_arn === 'string') sfnByRoleArn[v.role_arn] = v.role_arn in sfnByRoleArn ? null : key;
  }

  // Roles: owner from a known role ARN (state), else from the role name. An ARN
  // shared by several functions (a mocked plan gives every role the same ARN)
  // was set to null above and is not used. Roles are indexed by name and by id:
  // aws_iam_role_policy.role may hold either.
  const roleKey = {};
  const roleArnCount = {};
  for (const i of byType('aws_iam_role')) if (typeof i.v.arn === 'string') roleArnCount[i.v.arn] = (roleArnCount[i.v.arn] || 0) + 1;
  for (const i of byType('aws_iam_role')) {
    const { v } = i;
    const name = typeof v.name === 'string' ? v.name : null;
    if (!name) { unknown.push(`iam:${i.address}:name`); continue; }
    let owner;
    const arn = typeof v.arn === 'string' && roleArnCount[v.arn] === 1 ? v.arn : null;
    if (arn && lambdaByRoleArn[arn]) owner = `lambda:${lambdaByRoleArn[arn]}`;
    else if (arn && sfnByRoleArn[arn]) owner = `sfn:${sfnByRoleArn[arn]}`;
    else {
      const full = stripPrefix(normalizeString(name, prefix), prefix);
      const base = full.replace(/-(service-)?role$/, '').replace(/-sfn$/, '');
      if (model.lambda[base]) owner = `lambda:${base}`;
      else if (model.sfn[base]) owner = `sfn:${base}`;
      else owner = `role:${full}`;
    }
    roleKey[name] = owner;
    if (typeof v.id === 'string' && v.id !== name) roleKey[`id:${v.id}`] = owner;
    model.iam[owner] = model.iam[owner] || [];
    for (const ip of v.inline_policy || []) {
      if (ip && typeof ip.policy === 'string' && ip.policy) model.iam[owner].push(...actionsFromPolicy(ip.policy));
    }
    for (const m of v.managed_policy_arns || []) if (typeof m === 'string') model.iam[owner].push(`managed:${m.split('/').pop()}`);
  }
  const ownerOfRole = (role) => {
    if (typeof role !== 'string') return null;
    return roleKey[role] || roleKey[role.split('/').pop()] || roleKey[`id:${role}`] || null;
  };
  let unplacedInline = 0;
  for (const i of byType('aws_iam_role_policy')) {
    const owner = ownerOfRole(i.v.role);
    if (!owner) { unplacedInline++; unknown.push(`iam:${i.address}:role`); continue; }
    if (isUnknown(i.u, 'policy') || typeof i.v.policy !== 'string') { model.iam[owner] = UNKNOWN; unknown.push(`iam:${owner}:policy`); continue; }
    if (model.iam[owner] !== UNKNOWN) model.iam[owner].push(...actionsFromPolicy(i.v.policy));
  }
  for (const i of byType('aws_iam_role_policy_attachment')) {
    const owner = ownerOfRole(i.v.role);
    if (!owner || model.iam[owner] === UNKNOWN) continue;
    if (typeof i.v.policy_arn === 'string') model.iam[owner].push(`managed:${i.v.policy_arn.split('/').pop()}`);
    else unknown.push(`iam:${owner}:policy_arn`);
  }
  // In a plan, an inline policy whose role is not known yet cannot be placed:
  // a role holding no inline actions may own one, so it is unknown, not empty.
  if (unplacedInline) {
    for (const k of Object.keys(model.iam)) {
      if (model.iam[k] !== UNKNOWN && model.iam[k].every((a) => a.startsWith('managed:'))) model.iam[k] = UNKNOWN;
    }
  }
  for (const k of Object.keys(model.iam)) if (model.iam[k] !== UNKNOWN) model.iam[k] = uniqSorted(model.iam[k]);

  for (const i of byType('aws_ssm_parameter')) {
    let n = i.v.name;
    if (typeof n !== 'string') { unknown.push(`ssm:${i.address}:name`); continue; }
    if (ssmPrefix && n.startsWith(ssmPrefix)) n = n.slice(ssmPrefix.length);
    model.ssm[normalizeString(n, prefix)] = { type: i.v.type || 'String' };
  }
  for (const i of byType('aws_s3_bucket')) {
    if (typeof i.v.bucket !== 'string') { unknown.push(`s3:${i.address}:bucket`); continue; }
    model.s3[bucketKey(i.v.bucket, prefix)] = { workflow: wf(i) };
  }
  for (const i of byType('aws_s3vectors_vector_bucket')) {
    if (typeof i.v.vector_bucket_name === 'string') model.s3vectors[`bucket:${bucketKey(i.v.vector_bucket_name, prefix)}`] = { workflow: wf(i) };
    else unknown.push(`s3vectors:${i.address}:vector_bucket_name`);
  }
  for (const i of byType('aws_s3vectors_index')) {
    if (typeof i.v.index_name !== 'string') { unknown.push(`s3vectors:${i.address}:index_name`); continue; }
    model.s3vectors[`index:${bucketKey(i.v.index_name, prefix)}`] = {
      dimension: i.v.dimension, distance_metric: i.v.distance_metric, data_type: i.v.data_type, workflow: wf(i),
    };
  }
  for (const i of byType('aws_dynamodb_table')) {
    if (typeof i.v.name !== 'string') { unknown.push(`dynamodb:${i.address}:name`); continue; }
    model.dynamodb[stripPrefix(normalizeString(i.v.name, prefix), prefix)] = {
      hash_key: i.v.hash_key, range_key: i.v.range_key || null, billing_mode: i.v.billing_mode || 'PROVISIONED',
      workflow: wf(i),
    };
  }
  const versions = byType('aws_secretsmanager_secret_version')
    .filter((i) => i.v.secret_string_wo_version != null || i.u.secret_string_wo_version);
  const generated = new Set(versions.map((i) => i.v.secret_id).filter((x) => typeof x === 'string'));
  // In a plan the secret ARN is unknown: match a version to its secret by the
  // version's resource name (aws_secretsmanager_secret_version.mimir_api_key ->
  // secret key "mimir-api-key") instead.
  const generatedByName = new Set(versions.map((i) => {
    const m = /aws_secretsmanager_secret_version\.([A-Za-z0-9_]+)/.exec(i.address);
    return m ? m[1].replace(/_/g, '-') : null;
  }).filter(Boolean));
  for (const i of byType('aws_secretsmanager_secret')) {
    if (typeof i.v.name !== 'string') { unknown.push(`secret:${i.address}:name`); continue; }
    const skey = kebab(stripPrefix(normalizeString(i.v.name, prefix), prefix));
    const hasVersion = typeof i.v.arn === 'string' ? generated.has(i.v.arn) : generatedByName.has(skey);
    model.secret[skey] = { generated: hasVersion ? true : undefined, workflow: wf(i) };
  }
  for (const i of byType('aws_bedrockagentcore_agent_runtime')) {
    const { v, u } = i;
    const envU = u.environment_variables;
    if (typeof v.agent_runtime_name !== 'string') { unknown.push(`agentcore:${i.address}:agent_runtime_name`); continue; }
    model.agentcore[kebab(stripPrefix(normalizeString(v.agent_runtime_name, prefix), prefix))] = {
      protocol: first(v.protocol_configuration).server_protocol || 'HTTP',
      network_mode: first(v.network_configuration).network_mode || 'PUBLIC',
      env_keys: envU === true ? UNKNOWN : uniqSorted([
        ...Object.keys(v.environment_variables || {}),
        ...(envU && typeof envU === 'object' ? Object.keys(envU) : []),
      ]),
      workflow: wf(i),
    };
  }
  for (const i of byType('aws_bedrock_inference_profile')) {
    if (typeof i.v.name !== 'string') { unknown.push(`bedrock_profile:${i.address}:name`); continue; }
    const ms = first(i.v.model_source);
    const msU = first(i.u.model_source);
    model.bedrock_profile[stripPrefix(normalizeString(i.v.name, prefix), prefix)] = {
      copy_from: msU.copy_from === true || i.u.model_source === true ? UNKNOWN : normalizeString(ms.copy_from, prefix),
      workflow: wf(i),
    };
  }
  for (const i of byType('aws_bedrockagentcore_gateway_target')) {
    model.mcp_gateway['mcp-server'] = { target_name: typeof i.v.name === 'string' ? i.v.name : UNKNOWN };
  }

  // API Gateway: needs known ids (state) to rebuild paths; a plan falls back to
  // methods with unknown placement, compared as one multiset per API key "?".
  const apis = {};
  const apiByIndex = {};
  for (const i of byType('aws_api_gateway_rest_api')) {
    if (typeof i.v.name !== 'string') continue;
    const key = kebab(stripPrefix(normalizeString(i.v.name, prefix), prefix));
    if (i.index !== undefined) apiByIndex[i.index] = key;
    // An id shared by two APIs (every API has the same id in a mocked plan) places nothing.
    if (typeof i.v.id === 'string') apis[i.v.id] = i.v.id in apis ? null : key;
  }
  const resources = {};
  for (const i of byType('aws_api_gateway_resource')) if (typeof i.v.id === 'string') resources[i.v.id] = i.v;
  for (const i of byType('aws_api_gateway_method')) {
    const { v } = i;
    // --mocked-plan: ids are mock values, so place the method by its for_each
    // key, which the pipeline module writes as "<api key>:<path>:<METHOD>".
    const ix = opts.mockedPlan && typeof i.index === 'string' && /^(.+?):(\/[^:]*):([A-Z]+)$/.exec(i.index);
    if (ix && apiByIndex[ix[1]] && ix[3] === v.http_method) {
      (model.api[apiByIndex[ix[1]]] = model.api[apiByIndex[ix[1]]] || []).push(`${v.http_method} ${ix[2]}`);
      continue;
    }
    const api = apis[v.rest_api_id];
    const res = resources[v.resource_id];
    const path = res && typeof res.path === 'string' ? res.path : null;
    if (api && (path || v.resource_id)) {
      (model.api[api] = model.api[api] || []).push(`${v.http_method} ${path || '/'}`);
    } else {
      (model.api['?'] = model.api['?'] || []).push(`${v.http_method} ?`);
    }
  }
  for (const k of Object.keys(model.api)) model.api[k].sort();
  if (model.api['?']) unknown.push('api:?:placement (plan: rest_api_id/resource_id unknown; run against state)');

  return { model, unknown };
}

// ---------------------------------------------------------------- compare

function emptyModel() {
  return { lambda: {}, iam: {}, ssm: {}, sfn: {}, s3: {}, s3vectors: {}, dynamodb: {}, secret: {}, api: {}, agentcore: {}, mcp_gateway: {}, bedrock_profile: {} };
}

function loadAllowlist(file) {
  if (!file) return { aliases: {}, ignore: [], notes: {} };
  const a = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return { aliases: a.aliases || {}, ignore: a.ignore || [], notes: a.notes || {} };
}

function isAllowed(allow, id) {
  const [cat] = id.split(':');
  return allow.ignore.some((p) => p === id || p === `${cat}:*` || id.startsWith(`${p}:`));
}

const fmt = (x) => (x === UNKNOWN ? '(unknown at plan)' : Array.isArray(x) ? x.join(',') || '(none)' : x === undefined ? '(absent)' : typeof x === 'object' && x !== null ? canonical(x) : String(x));

function compare(cdk, tf, allow = loadAllowlist()) {
  const rows = [];
  const push = (cat, key, field, c, t, kind) => {
    const id = [cat, key, field].filter(Boolean).join(':');
    const status = kind === 'unknown' ? 'unknown' : isAllowed(allow, id) ? 'allowed' : 'mismatch';
    rows.push({ id, category: cat, key, field: field || '', cdk: fmt(c), tf: fmt(t), status, note: allow.notes[id] || '' });
  };
  for (const cat of Object.keys(emptyModel())) {
    const aliases = allow.aliases[cat] || {};
    const tfCat = {};
    for (const [k, v] of Object.entries(tf[cat])) tfCat[aliases[k] || k] = v;
    const keys = uniqSorted([...Object.keys(cdk[cat]), ...Object.keys(tfCat)]);
    for (const key of keys) {
      const c = cdk[cat][key];
      const t = tfCat[key];
      // API methods a plan cannot place (rest_api_id unknown) sit under "?":
      // then neither "?" nor an API missing from the Terraform side is a mismatch.
      const apiUnplaced = cat === 'api' && tfCat['?'] !== undefined;
      if (c === undefined) { push(cat, key, null, undefined, 'present', apiUnplaced && key === '?' ? 'unknown' : 'missing'); continue; }
      if (t === undefined) { push(cat, key, null, 'present', apiUnplaced ? UNKNOWN : undefined, apiUnplaced ? 'unknown' : 'missing'); continue; }
      if (t === UNKNOWN) { push(cat, key, null, c, t, 'unknown'); continue; }
      if (Array.isArray(c)) {
        const extra = t.filter((x) => !c.includes(x));
        const missing = c.filter((x) => !t.includes(x));
        if (extra.length || missing.length) push(cat, key, null, missing.length ? `missing in tf: ${missing.join(',')}` : '', extra.length ? `extra in tf: ${extra.join(',')}` : '', 'diff');
        continue;
      }
      for (const field of uniqSorted([...Object.keys(c), ...Object.keys(t)])) {
        if (c[field] === undefined || t[field] === undefined) continue; // field not comparable on one side
        if (t[field] === UNKNOWN) { push(cat, key, field, c[field], t[field], 'unknown'); continue; }
        const ce = Array.isArray(c[field]) ? c[field].join(',') : c[field];
        const te = Array.isArray(t[field]) ? t[field].join(',') : t[field];
        if (field === 'definition' && allow.mockedPlan && mockMatches(ce, te)) continue;
        if (ce !== te) push(cat, key, field, field === 'definition' ? '(differs)' : c[field], field === 'definition' ? firstDiff(c[field], t[field]) : t[field], 'diff');
      }
    }
  }
  const summary = {};
  for (const cat of Object.keys(emptyModel())) summary[cat] = { cdk: Object.keys(cdk[cat]).length, tf: Object.keys(tf[cat]).length };
  return { rows, summary, failed: rows.some((r) => r.status === 'mismatch') };
}

// A mocked plan (terraform test, mock_provider "aws") gives every Lambda the
// ARN ...:function:mock and every secret ...:secret:mock-XXXXXX. Under
// --mocked-plan each such ARN in a Terraform definition matches any ARN of the
// same kind in the CDK definition; every other character must still be equal.
// What is lost: which function or secret a Task names (the applied-state run checks it).
const MOCK_ARNS = [
  ['arn:PARTITION:lambda:REGION:ACCOUNT:function:mock', 'arn:PARTITION:lambda:REGION:ACCOUNT:function:[A-Za-z0-9_-]+'],
  ['<<secret:mock>>', '<<secret:[a-z0-9-]+>>'],
];
function mockMatches(cdkDef, tfDef) {
  if (typeof cdkDef !== 'string' || typeof tfDef !== 'string') return false;
  if (!MOCK_ARNS.some(([m]) => tfDef.includes(m))) return false;
  let re = escapeRe(tfDef);
  for (const [m, pat] of MOCK_ARNS) re = re.split(escapeRe(m)).join(pat);
  return new RegExp(`^${re}$`).test(cdkDef);
}

function firstDiff(a, b) {
  const sa = String(a);
  const sb = String(b);
  let i = 0;
  while (i < sa.length && i < sb.length && sa[i] === sb[i]) i++;
  return `at char ${i}: cdk "${sa.slice(Math.max(0, i - 20), i + 40)}" tf "${sb.slice(Math.max(0, i - 20), i + 40)}"`;
}

function formatTable(result) {
  const lines = [];
  lines.push('category    cdk  tf');
  for (const [cat, s] of Object.entries(result.summary)) lines.push(`${cat.padEnd(11)} ${String(s.cdk).padStart(3)} ${String(s.tf).padStart(3)}`);
  lines.push('');
  if (!result.rows.length) {
    lines.push('No differences.');
    return lines.join('\n');
  }
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  lines.push(`${'status'.padEnd(9)} ${'item'.padEnd(60)} ${'cdk'.padEnd(40)} tf`);
  for (const r of result.rows) {
    lines.push(`${r.status.padEnd(9)} ${cut(r.id, 60).padEnd(60)} ${cut(r.cdk, 40).padEnd(40)} ${r.tf}${r.note ? `  # ${r.note}` : ''}`);
  }
  const n = (s) => result.rows.filter((r) => r.status === s).length;
  lines.push('');
  lines.push(`${n('mismatch')} mismatch(es), ${n('allowed')} allowed, ${n('unknown')} unknown at plan.`);
  return lines.join('\n');
}

// One line per failing item, naming the resource and both values, then what to do.
function failureMessage(result, unknownFail = false, unknownIds = []) {
  const bad = result.rows.filter((r) => r.status === 'mismatch');
  const unk = unknownFail && !unknownIds.length ? result.rows.filter((r) => r.status === 'unknown').map((r) => r.id) : unknownIds;
  if (!bad.length && !unknownFail) return '';
  const lines = [''];
  if (bad.length) {
    lines.push(`DRIFT: ${bad.length} CDK/Terraform difference(s) outside the allowlist:`);
    for (const r of bad) lines.push(`  ${r.id}: cdk=${r.cdk || '(none)'} terraform=${r.tf || '(none)'}`);
    lines.push('Make the same change in lib/ (CDK) and terraform/modules/, or add the id to');
    lines.push('terraform/tests/parity-allowlist.json "ignore" with a reason in "notes".');
  }
  if (unknownFail) {
    lines.push('UNKNOWN: the plan leaves compared values unknown, so drift there would not be seen:');
    for (const id of unk) lines.push(`  ${id}`);
    lines.push('Make the value known at plan (a configured attribute, not a computed one) or extend --mocked-plan handling.');
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--mocked-plan') { opts.mockedPlan = true; continue; }
    if (a === '--fail-on-unknown') { opts.failOnUnknown = true; continue; }
    if (a === '--fail-on-mismatch') continue; // the default; accepted for readability
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    opts[k] = argv[++i];
  }
  if (!opts.cdkOut || !opts.tfJson) throw new Error('usage: tf-parity.js --cdk-out <dir> --tf-json <file> [--tf-prefix p] [--cdk-prefix msai] [--tf-ssm-prefix /p] [--cdk-ssm-prefix ""] [--allowlist file] [--mocked-plan] [--fail-on-unknown] [--json]');
  return opts;
}

function main(argv, out = process.stdout) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    out.write(`${e.message}\n`);
    return 2;
  }
  let cdk;
  let tf;
  let allow;
  try {
    cdk = extractCdk(loadCdkTemplates(opts.cdkOut), opts);
    tf = extractTf(JSON.parse(fs.readFileSync(opts.tfJson, 'utf-8')), opts);
    allow = loadAllowlist(opts.allowlist);
  } catch (e) {
    out.write(`input error: ${e.message}\n`);
    return 2;
  }
  const result = compare(cdk.model, tf.model, { ...allow, mockedPlan: !!opts.mockedPlan });
  // An unknown under an allowlisted id (e.g. a role the CDK app does not have) cannot hide drift.
  const unknownIds = tf.unknown.filter((u) => !isAllowed(allow, u.split(' ')[0]));
  const unknownRows = result.rows.filter((r) => r.status === 'unknown' && !isAllowed(allow, r.id));
  const unknownFail = !!opts.failOnUnknown && (unknownIds.length > 0 || unknownRows.length > 0);
  if (opts.json) {
    out.write(`${JSON.stringify({ ...result, cdk_gaps: cdk.gaps, tf_unknown: tf.unknown }, null, 2)}\n`);
  } else {
    out.write(`${formatTable(result)}\n`);
    for (const g of cdk.gaps) out.write(`note: ${g}\n`);
    if (tf.unknown.length) out.write(`note: ${tf.unknown.length} Terraform value(s) unknown at plan: ${tf.unknown.join('; ')}\n`);
    out.write(failureMessage(result, unknownFail, [...unknownRows.map((r) => r.id), ...unknownIds]));
  }
  return result.failed || unknownFail ? 1 : 0;
}

module.exports = { kebab, normalizeString, canonical, actionsFromPolicy, extractCdk, extractTf, compare, formatTable, failureMessage, mockMatches, loadAllowlist, main, UNKNOWN };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
