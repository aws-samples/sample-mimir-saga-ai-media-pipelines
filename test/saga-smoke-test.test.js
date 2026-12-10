// Run with: node --test test/saga-smoke-test.test.js
//
// scripts/saga-smoke-test.sh (the one-click pipeline's post_build Saga API
// check) asks for a dummy story and passes on 2xx or a JSON "not found" (404,
// or Saga's 400 "Entity ... not found"). API Gateway answers JSON for a
// rejected key (401/403) and for a wrong path or stage (403 "Missing
// Authentication Token"), so those must fail, each with its own cause, and
// never print the key or a URL taken from a secret. curl is a stub (an
// exported shell function), so nothing goes over the network.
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
  it('passes on 2xx with JSON, calling <SagaApiUrl>/stories/msai-smoke-check', () => {
    const r = smoke({ code: 200, body: '{"id":"msai-smoke-check"}' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Saga API smoke test passed \(HTTP 200, JSON response\)/);
    assert.equal(r.url, 'https://abc.execute-api.us-east-1.amazonaws.com/v1/stories/msai-smoke-check');
  });

  it('drops a trailing slash from SagaApiUrl', () => {
    const r = smoke({ code: 200, params: { SagaApiUrl: 'https://abc.execute-api.us-east-1.amazonaws.com/v1/', SagaApiKey: KEY } });
    assert.equal(r.url, 'https://abc.execute-api.us-east-1.amazonaws.com/v1/stories/msai-smoke-check');
  });

  it('passes on a JSON "not found" for the dummy story: 404, or Saga\'s 400 "Entity ... not found"', () => {
    for (const [code, body] of [[404, '{"message":"Not Found"}'], [400, '{"statusText":"Entity msai-smoke-check not found"}']]) {
      const r = smoke({ code, body });
      assert.equal(r.status, 0, `${code}: ${r.out}`);
      assert.match(r.out, /Saga API smoke test passed \(HTTP (404|400 "not found")/);
    }
  });

  for (const [code, message] of [[401, 'Unauthorized'], [403, 'Forbidden']]) {
    it(`fails on HTTP ${code} JSON (${message}): the key was rejected`, () => {
      const r = smoke({ code, body: JSON.stringify({ message }) });
      assert.equal(r.status, 1, r.out);
      assert.doesNotMatch(r.out, /passed/);
      assert.match(r.out, new RegExp(`FAILED: HTTP ${code} \\(${message}\\)`));
      assert.match(r.out, /Saga API key was rejected/);
      assert.match(r.out, /JSON secret or the wrong key/);
      assert.doesNotMatch(r.out, /path or stage/);
      assert.ok(!r.out.includes(KEY), 'the key was printed');
    });
  }

  it('fails on HTTP 403 "Missing Authentication Token": wrong URL path or stage', () => {
    const r = smoke({ code: 403, body: '{"message":"Missing Authentication Token"}' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAILED: HTTP 403 \(Missing Authentication Token\)/);
    assert.match(r.out, /URL path or stage is wrong/);
    assert.doesNotMatch(r.out, /key was rejected/);
    assert.ok(!r.out.includes(KEY), 'the key was printed');
  });

  it('fails on JSON with another status, including a 400 that is not "not found"', () => {
    for (const [code, body] of [[400, '{"statusText":"Bad request"}'], [500, '{"message":"Internal server error"}'], [301, '{}']]) {
      const r = smoke({ code, body });
      assert.equal(r.status, 1, `${code}: ${r.out}`);
      assert.match(r.out, new RegExp(`Saga API smoke test FAILED: HTTP ${code}`));
      assert.match(r.out, /Expected 2xx, 404 or 400 "not found"/);
    }
  });

  it('fails without JSON, naming the wrong service', () => {
    for (const [code, ct] of [[200, 'text/html'], [404, 'text/html'], [403, 'text/plain'], [0, '']]) {
      const r = smoke({ code, ct, body: '<html></html>' });
      assert.equal(r.status, 1, `${code} ${ct}: ${r.out}`);
      assert.match(r.out, /FAILED: no JSON answer\. SagaApiUrl likely points at the wrong service/);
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
      assert.equal(r.url, `${SECRET_URL}/stories/msai-smoke-check`);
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
