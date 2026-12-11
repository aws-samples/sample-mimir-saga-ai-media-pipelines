// Run with: node --test test/mimir-smoke-test.test.js
//
// scripts/mimir-smoke-test.sh (the one-click pipeline's post_build Mimir check)
// asks Mimir for the default metadata form with the API key and passes on 2xx
// or a JSON 404 "not found". 401/403, a network or DNS error and a non-JSON
// answer fail, each with its own cause. It also fails when MimirAllowedIssuer
// is blank and the lookup in scripts/derive-mimir-auth.js yields no issuer.
// The key must never be printed.
//
// Nothing goes over the network: curl is an exported shell function, and the
// issuer lookup's fetch is replaced in-process (node --require), so neither
// can reach Mimir or AWS.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scripts = path.join(__dirname, '..', 'scripts');

// The stub answers with STUB_CODE, Content-Type STUB_CT and body STUB_BODY, or
// fails like curl with exit STUB_RC. It records the URL in curl-url and the
// headers it was given (inline or from an @file) in curl-headers.
const CURL = `curl() {
  local body headers url h
  : > curl-headers
  while [ $# -gt 0 ]; do
    case "$1" in
      -o) body=$2; shift ;;
      -D) headers=$2; shift ;;
      -H) h=$2; case "$h" in @*) cat "\${h#@}" >> curl-headers ;; *) printf '%s\\n' "$h" >> curl-headers ;; esac; shift ;;
      -w|--max-time) shift ;;
      -*) ;;
      *) url=$1 ;;
    esac
    shift
  done
  printf '%s' "$url" > curl-url
  if [ -n "\${STUB_RC:-}" ]; then echo "curl: (\${STUB_RC}) Could not resolve host" >&2; printf '000'; return "$STUB_RC"; fi
  printf 'HTTP/2 %s\\r\\ncontent-type: %s\\r\\n\\r\\n' "$STUB_CODE" "$STUB_CT" > "$headers"
  printf '%s' "$STUB_BODY" > "$body"
  printf '%s' "$STUB_CODE"
}
export -f curl`;

// Replaces fetch for the issuer lookup: STUB_DISCOVERY is the JSON body of
// <base>/api/v1, or "fail" for a network error. Records each URL in fetch-urls.
const FETCH_STUB = `globalThis.fetch = async (url) => {
  require('fs').appendFileSync('fetch-urls', url + '\\n');
  const d = process.env.STUB_DISCOVERY;
  if (!d || d === 'fail') throw new Error('getaddrinfo ENOTFOUND (stub)');
  return { ok: true, status: 200, json: async () => JSON.parse(d) };
};`;

const KEY = 'mimir-key-value-never-printed';
const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_AbCdEf123';
const DISCOVERY = JSON.stringify({ clientConfig: { cognitoEndpoint: ISSUER, authRegion: 'us-east-1', userPoolId: 'us-east-1_AbCdEf123', appClientId: 'abc123' } });
const BASE_PARAMS = { MimirInstance: 'us', MimirApiKey: KEY, MimirAllowedIssuer: '', MimirAllowedTenant: 'tenant-x' };

function smoke({ code = 200, ct = 'application/json', body = '{"fields":[]}', rc, params = {}, env = {}, discovery = DISCOVERY }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mimir-smoke-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.copyFileSync(path.join(scripts, 'derive-mimir-auth.js'), path.join(dir, 'scripts', 'derive-mimir-auth.js'));
    // Run a copy by relative path, as the buildspec does (bash scripts/mimir-smoke-test.sh).
    fs.copyFileSync(path.join(scripts, 'mimir-smoke-test.sh'), path.join(dir, 'scripts', 'mimir-smoke-test.sh'));
    fs.writeFileSync(path.join(dir, 'fetch-stub.js'), FETCH_STUB);
    const all = { ...BASE_PARAMS, ...params };
    fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(Object.entries(all).map(([k, v]) => ({ ParameterKey: k, ParameterValue: v }))));
    const r = spawnSync('bash', ['-c', `${CURL}\nbash scripts/mimir-smoke-test.sh`], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        NODE_OPTIONS: `--require ${path.join(dir, 'fetch-stub.js')}`,
        STUB_CODE: String(code), STUB_CT: ct, STUB_BODY: body, STUB_DISCOVERY: discovery,
        ...(rc ? { STUB_RC: String(rc) } : {}),
        SSM_CONFIG_PARAM: '/MimirSagaReframer/DeploymentConfig/parameters',
        ...env,
      },
    });
    const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf-8') : '');
    return { status: r.status, out: r.stdout.toString() + r.stderr.toString(), url: read('curl-url'), headers: read('curl-headers'), fetched: read('fetch-urls') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const noKey = (r) => assert.ok(!r.out.includes(KEY), `the key was printed:\n${r.out}`);

describe('mimir-smoke-test.sh', () => {
  it('passes on 2xx with JSON, calling <base>/api/v1/mdfs/default with the key header', () => {
    const r = smoke({ code: 200 });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Mimir API key check passed \(HTTP 200, JSON response\)/);
    assert.ok(r.out.includes(`Mimir token issuer set: ${ISSUER}`), r.out);
    assert.match(r.out, /Mimir smoke test passed/);
    assert.equal(r.url, 'https://us.mjoll.no/api/v1/mdfs/default');
    assert.match(r.headers, new RegExp(`^x-mimir-cognito-id-token: Bearer ${KEY}$`, 'm'));
    noKey(r);
  });

  it('accepts a HAL JSON content type, and uses MIMIR_API_BASE when set', () => {
    const r = smoke({ code: 200, ct: 'application/hal+json;charset=UTF-8', env: { MIMIR_API_BASE: 'https://eu.mjoll.no/' } });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.url, 'https://eu.mjoll.no/api/v1/mdfs/default');
    assert.equal(r.fetched, 'https://eu.mjoll.no/api/v1\n');
  });

  it('passes on a JSON 404 "not found"', () => {
    const r = smoke({ code: 404, body: '{"message":"Not found"}' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Mimir API key check passed \(HTTP 404, JSON response\)/);
  });

  it('fails on HTTP 401: the key was rejected', () => {
    const r = smoke({ code: 401, body: '{"message":"Unauthorized"}' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /Mimir smoke test FAILED: HTTP 401 \(Unauthorized\) from https:\/\/us\.mjoll\.no\/api\/v1\/mdfs\/default/);
    assert.match(r.out, /Mimir API key was rejected/);
    assert.doesNotMatch(r.out, /smoke test passed|key check passed/);
    noKey(r);
  });

  it('fails on HTTP 403: the key lacks permissions', () => {
    const r = smoke({ code: 403, body: '{"message":"Forbidden"}' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAILED: HTTP 403 \(Forbidden\)/);
    assert.match(r.out, /lacks permissions/);
    noKey(r);
  });

  it('never prints the key, even when Mimir echoes it in the message', () => {
    const r = smoke({ code: 401, body: JSON.stringify({ message: `bad token Bearer ${KEY}` }) });
    assert.equal(r.status, 1, r.out);
    noKey(r);
    assert.match(r.out, /bad token Bearer \*\*\*/);
  });

  it('fails on a DNS error for the tenant URL, naming the host', () => {
    const r = smoke({ rc: 6, params: { MimirInstance: 'no-such-tenant' } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /Mimir smoke test FAILED: could not resolve the host no-such-tenant\.mjoll\.no\./);
    assert.match(r.out, /Check MimirInstance/);
    noKey(r);
  });

  it('fails on other network errors (connect, timeout)', () => {
    for (const [rc, re] of [[7, /could not connect to us\.mjoll\.no/], [28, /no answer from us\.mjoll\.no within 15 s/]]) {
      const r = smoke({ rc });
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, re);
    }
  });

  it('fails without JSON, naming the wrong service, and prints no body', () => {
    const r = smoke({ code: 200, ct: 'text/html', body: `<html>${KEY}</html>` });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAILED: HTTP 200 with no JSON answer/);
    assert.doesNotMatch(r.out, /<html>/);
    noKey(r);
  });

  it('fails on JSON with another status, including a 404 that is not "not found"', () => {
    for (const [code, body] of [[500, '{"message":"Internal server error"}'], [404, '{}'], [400, '{"message":"Bad request"}']]) {
      const r = smoke({ code, body });
      assert.equal(r.status, 1, `${code}: ${r.out}`);
      assert.match(r.out, new RegExp(`FAILED: HTTP ${code}`));
      assert.match(r.out, /Expected 2xx or a JSON 404 "not found"/);
    }
  });

  it('fails when the issuer is blank and the lookup yields no issuer, even with a working key', () => {
    for (const discovery of ['fail', '{"clientConfig":{}}', '{}']) {
      const r = smoke({ code: 200, discovery });
      assert.equal(r.status, 1, `${discovery}: ${r.out}`);
      assert.match(r.out, /Mimir API key check passed/);
      assert.match(r.out, /FAILED: MimirAllowedIssuer is blank and could not be read/);
      assert.match(r.out, /rejects every Mimir custom action \(401\)/);
      assert.doesNotMatch(r.out, /Mimir smoke test passed/);
      noKey(r);
    }
  });

  it('reports a bad key and a missing issuer in the same run', () => {
    const r = smoke({ code: 401, body: '{"message":"Unauthorized"}', discovery: 'fail' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /Mimir API key was rejected[\s\S]*MimirAllowedIssuer is blank/);
  });

  it('takes an explicit MimirAllowedIssuer without a lookup', () => {
    const r = smoke({ params: { MimirAllowedIssuer: ISSUER, MimirAllowedAudience: 'abc123' }, discovery: 'fail' });
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.includes(`Mimir token issuer set: ${ISSUER}`), r.out);
    assert.equal(r.fetched, '');
  });

  it('uses the key from an existing secret (MSAI_MIMIR_API_KEY) and does not print it', () => {
    const env = { MSAI_MIMIR_API_KEY_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:mimir-key-AbCdEf', MSAI_MIMIR_API_KEY: KEY };
    for (const code of [200, 401]) {
      const r = smoke({ code, params: { MimirApiKey: '' }, env, body: code === 200 ? '{}' : '{"message":"Unauthorized"}' });
      assert.equal(r.status, code === 200 ? 0 : 1, r.out);
      assert.match(r.headers, new RegExp(`Bearer ${KEY}$`, 'm'));
      noKey(r);
    }
  });

  it('warns, but does not fail, when MimirAllowedTenant is blank', () => {
    const r = smoke({ params: { MimirAllowedTenant: '' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /MimirAllowedTenant is blank/);
    assert.doesNotMatch(smoke({}).out, /MimirAllowedTenant is blank/);
  });

  it('skips the key check when no key is set, and still checks the issuer', () => {
    const ok = smoke({ params: { MimirApiKey: '' } });
    assert.equal(ok.status, 0, ok.out);
    assert.match(ok.out, /Skipping the Mimir API key check/);
    assert.equal(ok.url, '');
    const bad = smoke({ params: { MimirApiKey: '' }, discovery: 'fail' });
    assert.equal(bad.status, 1, bad.out);
  });

  it('fails on a base URL that is not https://<host>, without printing it', () => {
    const r = smoke({ env: { MIMIR_API_BASE: 'http://example.com/?token=abc' } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /does not give an https:\/\/<host> Mimir URL/);
    assert.doesNotMatch(r.out, /token=abc/);
    assert.equal(r.url, '');
  });
});
