// Run with: node --test test/shared-account-names.test.js, after
//   npx cdk synth --quiet
//   npx cdk synth --quiet -o cdk.out.reframer -c "productName=Mimir Saga Reframer"
// (CI does both). A directory that is missing is skipped.
//
// Every SSM parameter the app creates or reads sits under /<PascalCase of
// productName>/, the root the pipeline buildspec uses for
// /<PascalCase>/DeploymentConfig/parameters. Two deployments with different
// product names then never share a parameter name in one account.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');

const CASES = [
  { productName: 'Mimir Saga AI', acronym: 'MSAI', dir: process.env.CDK_OUT || path.join(root, 'cdk.out') },
  { productName: 'Mimir Saga Reframer', acronym: 'MSR', dir: process.env.CDK_OUT_REFRAMER || path.join(root, 'cdk.out.reframer') },
];

// The buildspec's own PASCAL_CASE expression, run as the buildspec runs it.
function buildspecPascalCase(productName) {
  const yaml = fs.readFileSync(path.join(root, 'scripts/deploy-pipeline.yaml'), 'utf-8');
  const m = yaml.match(/export PASCAL_CASE=\$\(node -p "([^"]+)"\)/);
  assert.ok(m, 'PASCAL_CASE line not found in scripts/deploy-pipeline.yaml');
  return execFileSync(process.execPath, ['-p', m[1]], { env: { MSAI_PRODUCT_NAME: productName }, encoding: 'utf-8' }).trim();
}

const templates = (dir, acronym) => fs.readdirSync(dir)
  .filter((f) => f.startsWith(`${acronym}-`) && f.endsWith('.template.json'))
  .map((f) => ({ file: f, t: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')) }));

// A CloudFormation value flattened to a string; intrinsics become placeholders.
function flat(v) {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(flat).join('');
  if (v && typeof v === 'object') {
    if (v['Fn::Join']) return v['Fn::Join'][1].map(flat).join(v['Fn::Join'][0]);
    if (v['Fn::Sub']) return flat(v['Fn::Sub']);
    return '<ref>';
  }
  return String(v);
}

for (const c of CASES) {
  const skip = fs.existsSync(path.join(c.dir, 'manifest.json')) ? false : `${c.dir} not found: synth it first (see the top of this file)`;
  describe(`SSM parameter names for "${c.productName}" (${path.basename(c.dir)})`, { skip }, () => {
    const pascal = buildspecPascalCase(c.productName);
    const prefix = `/${pascal}/`;

    it('uses the buildspec PascalCase', () => {
      assert.equal(pascal, c.productName.replace(/\s+/g, ''));
    });

    it('creates every SSM parameter under the product root', () => {
      const names = templates(c.dir, c.acronym).flatMap(({ t }) => Object.values(t.Resources)
        .filter((r) => r.Type === 'AWS::SSM::Parameter').map((r) => flat(r.Properties.Name)));
      assert.ok(names.length >= 30, `only ${names.length} SSM parameters found`);
      assert.deepEqual(names.filter((n) => !n.startsWith(prefix)), []);
      assert.equal(new Set(names).size, names.length, 'duplicate SSM parameter names');
    });

    it('reads SSM parameters at deploy time only under the product root', () => {
      const read = templates(c.dir, c.acronym).flatMap(({ t }) => Object.entries(t.Parameters || {})
        .filter(([id, p]) => id !== 'BootstrapVersion' && String(p.Type).startsWith('AWS::SSM::Parameter::Value'))
        .map(([, p]) => p.Default));
      assert.ok(read.length >= 7, `only ${read.length} SSM-typed template parameters found`);
      assert.deepEqual(read.filter((n) => !n.startsWith(prefix)), []);
    });

    it('points every *_PARAMETER Lambda env var under the product root', () => {
      const env = templates(c.dir, c.acronym).flatMap(({ t }) => Object.values(t.Resources)
        .filter((r) => r.Type === 'AWS::Lambda::Function')
        .flatMap((r) => Object.entries(r.Properties.Environment?.Variables || {})
          .filter(([k]) => k.endsWith('_PARAMETER')).map(([k, v]) => `${k}=${flat(v)}`)));
      assert.ok(env.length >= 5, `only ${env.length} *_PARAMETER env vars found`);
      assert.deepEqual(env.filter((e) => !e.split('=')[1].startsWith(prefix)), []);
    });

    it('grants ssm:GetParameter only under the product root', () => {
      const arns = templates(c.dir, c.acronym).flatMap(({ t }) => Object.values(t.Resources)
        .filter((r) => r.Type === 'AWS::IAM::Policy')
        .flatMap((r) => r.Properties.PolicyDocument.Statement)
        .filter((s) => [].concat(s.Action).some((a) => /^ssm:GetParameters?$/.test(a)))
        .flatMap((s) => [].concat(s.Resource).map(flat)));
      assert.ok(arns.length >= 3, `only ${arns.length} ssm:GetParameter resources found`);
      assert.deepEqual(arns.filter((a) => !a.includes(`:parameter${prefix}`)), []);
    });

    it('prefixes every AgentCore runtime, memory, ECR repository and CodeBuild project name', () => {
      const p = c.acronym.toLowerCase();
      const res = templates(c.dir, c.acronym).flatMap(({ t }) => Object.values(t.Resources));
      const names = (type, prop) => res.filter((r) => r.Type === type).map((r) => flat(r.Properties[prop]));
      const runtimes = names('AWS::BedrockAgentCore::Runtime', 'AgentRuntimeName');
      assert.deepEqual(runtimes.sort(), [`${p}_mimir_mcp_server`, `${p}_rough_cut_agent`, `${p}_xml_processor_agent`]);
      assert.deepEqual(names('AWS::BedrockAgentCore::Memory', 'Name'), [`${p}_shared_memory`]);
      const repos = names('AWS::ECR::Repository', 'RepositoryName');
      assert.equal(repos.length, 3);
      assert.deepEqual(repos.filter((n) => !n.startsWith(`${p}-`)), []);
      const projects = res.filter((r) => r.Type === 'AWS::CodeBuild::Project' && r.Properties.Name).map((r) => flat(r.Properties.Name));
      assert.ok(projects.length >= 3);
      assert.deepEqual(projects.filter((n) => !n.startsWith(`${p}-`)), []);
      // Log delivery sources and destinations are named after RuntimeName.
      const observability = res.filter((r) => r.Properties?.RuntimeName !== undefined).map((r) => r.Properties.RuntimeName);
      assert.deepEqual(observability.sort(), runtimes.sort());
    });

    it('makes each runtime wait for a build wait condition keyed on its CodeBuild project name', () => {
      const t = templates(c.dir, c.acronym).find(({ file }) => file.includes('AgentCoreStack')).t;
      const waits = Object.keys(t.Resources).filter((id) => t.Resources[id].Type === 'AWS::CloudFormation::WaitCondition');
      assert.equal(waits.length, 3);
      for (const r of Object.values(t.Resources).filter((x) => x.Type === 'AWS::BedrockAgentCore::Runtime')) {
        assert.equal([].concat(r.DependsOn || []).filter((d) => waits.includes(d)).length, 1, flat(r.Properties.AgentRuntimeName));
      }
      return waits;
    });
  });
}

describe('the two product names share no AgentCore name', () => {
  const [a, b] = CASES;
  const skip = CASES.every((c) => fs.existsSync(path.join(c.dir, 'manifest.json'))) ? false : 'synth both directories first';
  it('runtime, memory, ECR and CodeBuild names differ', { skip }, () => {
    const all = (c) => new Set(templates(c.dir, c.acronym).flatMap(({ t }) => Object.values(t.Resources))
      .flatMap((r) => [r.Properties?.AgentRuntimeName, r.Type === 'AWS::BedrockAgentCore::Memory' && r.Properties.Name,
        r.Properties?.RepositoryName, r.Type === 'AWS::CodeBuild::Project' && r.Properties.Name])
      .filter((n) => typeof n === 'string'));
    const sa = all(a);
    assert.ok(sa.size >= 10, `only ${sa.size} names`);
    assert.deepEqual([...all(b)].filter((n) => sa.has(n)), []);
  });
});
