// Run with: node --test test/saga-smoke-test.test.js
//
// scripts/saga-smoke-test.sh (the one-click pipeline's post_build Saga API
// check) passes only on a 2xx JSON answer. API Gateway answers JSON for a bad
// key and for a wrong path or stage (403), so those must fail, naming the
// likely causes, and never print the key or a URL taken from a secret. curl
// is a stub (an exported shell function), so nothing goes over the network.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, '..', 'scripts', 'saga-smoke-test.sh');

// The stub answers with STUB_CODE, Content-Type STUB_CT and body STUB_BODY,
// and records the URL it was asked for in curl-url.
const CURL = `curl() {
  local body headers url
  while [ $# -gt 0 ]; do
    case "$1" in -o) body=$2; shift ;; -D) headers=$2; shift ;; -w|-H|--max-time) shift ;; -*) ;; *) url=$1 ;; esac
    shift
  done
  printf '%s' "$url" > curl-url
  printf 'HTTP/2 %s\\r\\ncontent-type: %s\\r\\n\\r\\n' "$STUB_CODE" "$STUB_CT" > "$headers"
  printf '%s' "$STUB_BODY" > "$body"
  printf '%s' "$STUB_CODE"
}
export -f curl`;

const KEY = 'saga-key-value-never-printed';
const SECRET_URL = 'https://secret-host.execute-api.us-east-1.amazonaws.com/v1';

function smoke({ code, ct = 'application/json', body = '{}', params = { SagaApiUrl: 'https://abc.execute-api.us-east-1.amazonaws.com/v1', SagaApiKey: KEY }, env = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-smoke-'));
  try {
    fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(Object.entries(params).map(([k, v]) => ({ ParameterKey: k, ParameterValue: v }))));
    const r = spawnSync('bash', ['-c', `${CURL}\nbash "$1"`, 'smoke', script], {
      cwd: dir,
      env: { PATH: process.env.PATH, STUB_CODE: String(code), STUB_CT: ct, STUB_BODY: body, SSM_CONFIG_PARAM: '/MimirSagaReframer/DeploymentConfig/parameters', ...env },
    });
    const url = fs.existsSync(path.join(dir, 'curl-url')) ? fs.readFileSync(path.join(dir, 'curl-url'), 'utf-8') : '';
    return { status: r.status, out: r.stdout.toString() + r.stderr.toString(), url };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('saga-smoke-test.sh', () => {
  it('passes on 2xx with JSON, calling <SagaApiUrl>/stories', () => {
    const r = smoke({ code: 200, body: '{"stories":[]}' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Saga API smoke test passed \(HTTP 200, JSON response\)/);
    assert.equal(r.url, 'https://abc.execute-api.us-east-1.amazonaws.com/v1/stories');
  });

  for (const [code, message] of [[403, 'Forbidden'], [403, 'Missing Authentication Token'], [401, 'Unauthorized']]) {
    it(`fails on HTTP ${code} JSON (${message}) and names the likely causes`, () => {
      const r = smoke({ code, body: JSON.stringify({ message }) });
      assert.equal(r.status, 1, r.out);
      assert.doesNotMatch(r.out, /passed/);
      assert.match(r.out, new RegExp(`FAILED: HTTP ${code} \\(${message}\\)`));
      assert.match(r.out, /Saga API key is wrong/);
      assert.match(r.out, /JSON secret or the wrong key/);
      assert.match(r.out, /URL path or stage is wrong/);
      assert.ok(!r.out.includes(KEY), 'the key was printed');
    });
  }

  it('fails on JSON with any other non-2xx status, and on 2xx without JSON', () => {
    for (const [code, ct] of [[404, 'application/json'], [500, 'application/json'], [200, 'text/html'], [301, 'text/html']]) {
      const r = smoke({ code, ct, body: '<html></html>' });
      assert.equal(r.status, 1, `${code} ${ct}: ${r.out}`);
      assert.match(r.out, /Saga API smoke test FAILED/);
    }
  });

  it('with the key and URL in existing secrets, prints neither', () => {
    const env = {
      MSAI_SAGA_API_URL_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:saga-url-MnOpQr',
      MSAI_SAGA_API_KEY_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:saga-key-GhIjKl',
      MSAI_SAGA_API_URL: SECRET_URL,
      MSAI_SAGA_API_KEY: KEY,
    };
    const params = { SagaApiUrl: '', SagaApiKey: '' };
    for (const [code, ct] of [[403, 'application/json'], [200, 'text/html'], [200, 'application/json']]) {
      const r = smoke({ code, ct, params, env, body: `<html>${SECRET_URL}</html>` });
      assert.equal(r.status, code === 200 && ct === 'application/json' ? 0 : 1, r.out);
      assert.equal(r.url, `${SECRET_URL}/stories`);
      assert.ok(!r.out.includes(KEY), 'the key was printed');
      assert.ok(!r.out.includes('secret-host'), 'the URL from the secret was printed');
      assert.match(r.out, /\(from arn:aws:secretsmanager:us-east-1:123456789012:secret:saga-url-MnOpQr\)/);
    }
  });

  it('skips when no Saga URL or key is set', () => {
    const r = smoke({ code: 200, params: { SagaApiUrl: '', SagaApiKey: '' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Skipping Saga API smoke test/);
    assert.equal(r.url, '');
  });
});
