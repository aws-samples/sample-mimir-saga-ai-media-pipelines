// Run with: node --test test/ffmpeg-pin.test.js
//
// scripts/fetch-ffmpeg.sh pins one FFmpeg static release by SHA-256. These
// tests run it against a local fake tarball (FFMPEG_TARBALL) or a stubbed curl
// on PATH, so no network is needed, and check that every FFmpeg download path
// uses the same pin.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'scripts', 'fetch-ffmpeg.sh');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf-8');

function pin(text, name) {
  const m = text.match(new RegExp(`${name}(?:=|:-)([0-9a-f.]+)`));
  return m && m[1];
}

function run(env, binDir, pathPrefix) {
  const PATH = pathPrefix ? `${pathPrefix}${path.delimiter}${process.env.PATH}` : process.env.PATH;
  return spawnSync('bash', [script, binDir], {
    env: { PATH, TMPDIR: os.tmpdir(), ...env },
    encoding: 'utf-8',
  });
}

// A stub curl: STUB_MAP (JSON) maps a URL to "404", "wrong" (a different
// file, as when upstream has moved on to a newer release) or a local file to
// serve. Every requested URL is appended to STUB_LOG.
function stubCurl(dir) {
  const bin = path.join(dir, 'stubbin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const out = a[a.indexOf('-o') + 1];
const url = a[a.length - 1];
fs.appendFileSync(process.env.STUB_LOG, url + '\\n');
const v = JSON.parse(process.env.STUB_MAP)[url] || '404';
if (v === '404') process.exit(22);
if (v === 'wrong') fs.writeFileSync(out, 'newer upstream build');
else fs.copyFileSync(v, out);
`, { mode: 0o755 });
  return bin;
}

const REL = (arch) => `https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-${arch}-static.tar.xz`;
const OLD = (v, arch) => `https://johnvansickle.com/ffmpeg/old-releases/ffmpeg-${v}-${arch}-static.tar.xz`;

describe('fetch-ffmpeg.sh', () => {
  let dir;
  let tarball;
  let sha;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffmpeg-pin-'));
    const src = path.join(dir, 'src', 'ffmpeg-0.0-amd64-static');
    fs.mkdirSync(src, { recursive: true });
    for (const bin of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(src, bin), Buffer.alloc(1100000, 1));
    tarball = path.join(dir, 'fake.tar.xz');
    const tar = spawnSync('tar', ['-cJf', tarball, '-C', path.join(dir, 'src'), '.']);
    assert.equal(tar.status, 0, String(tar.stderr));
    sha = crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
  });

  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('installs ffmpeg and ffprobe when the SHA-256 matches', () => {
    const bin = path.join(dir, 'ok');
    const r = run({ FFMPEG_TARBALL: tarball, FFMPEG_SHA256: sha }, bin);
    assert.equal(r.status, 0, r.stderr);
    for (const b of ['ffmpeg', 'ffprobe']) {
      const st = fs.statSync(path.join(bin, b));
      assert.equal(st.size, 1100000);
      assert.ok(st.mode & 0o111, `${b} is not executable`);
    }
  });

  it('refuses a tarball whose SHA-256 differs from the pin', () => {
    const bin = path.join(dir, 'bad');
    const r = run({ FFMPEG_TARBALL: tarball }, bin); // default pin, fake file
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /does not match FFMPEG_SHA256/);
    assert.ok(!fs.existsSync(path.join(bin, 'ffmpeg')), 'installed a binary that failed the check');
  });

  it('rejects a malformed FFMPEG_SHA256', () => {
    const r = run({ FFMPEG_TARBALL: tarball, FFMPEG_SHA256: 'abc' }, path.join(dir, 'malformed'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /64 lowercase hex/);
  });

  it('refuses binaries too small to be real (empty-layer guard)', () => {
    const src = path.join(dir, 'tiny', 'ffmpeg-0.0-amd64-static');
    fs.mkdirSync(src, { recursive: true });
    for (const b of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(src, b), 'x');
    const tiny = path.join(dir, 'tiny.tar.xz');
    assert.equal(spawnSync('tar', ['-cJf', tiny, '-C', path.join(dir, 'tiny'), '.']).status, 0);
    const tinySha = crypto.createHash('sha256').update(fs.readFileSync(tiny)).digest('hex');
    const r = run({ FFMPEG_TARBALL: tiny, FFMPEG_SHA256: tinySha }, path.join(dir, 'tinybin'));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /too small/);
  });

  describe('download order (stubbed curl)', () => {
    let bin;
    let n = 0;
    const go = (map, env = {}) => {
      const log = path.join(dir, `curl-${++n}.log`);
      const out = path.join(dir, `dl-${n}`);
      const r = run({ STUB_MAP: JSON.stringify(map), STUB_LOG: log, FFMPEG_VERSION: '9.9.9', FFMPEG_SHA256: sha, ...env }, out, bin);
      const urls = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n') : [];
      return { r, urls, installed: fs.existsSync(path.join(out, 'ffmpeg')) };
    };
    before(() => { bin = stubCurl(dir); });

    it('uses the current-release URL when it still serves the pinned build', () => {
      const { r, urls, installed } = go({ [REL('amd64')]: tarball });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(urls, [REL('amd64')]);
      assert.ok(installed);
    });

    it('falls back to old-releases when the release URL serves a newer build', () => {
      const { r, urls, installed } = go({ [REL('amd64')]: 'wrong', [OLD('9.9.9', 'amd64')]: tarball });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(urls, [REL('amd64'), OLD('9.9.9', 'amd64')]);
      assert.match(r.stderr, /SHA-256 mismatch/);
      assert.ok(installed);
    });

    it('falls back to old-releases on a 404', () => {
      const { r, urls } = go({ [OLD('9.9.9', 'amd64')]: tarball });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(urls, [REL('amd64'), OLD('9.9.9', 'amd64')]);
    });

    it('uses the arm64 URLs for FFMPEG_ARCH=arm64', () => {
      const { r, urls } = go({ [OLD('9.9.9', 'arm64')]: tarball }, { FFMPEG_ARCH: 'arm64' });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(urls, [REL('arm64'), OLD('9.9.9', 'arm64')]);
    });

    it('tries FFMPEG_URL first', () => {
      const mirror = 'https://mirror.example/ffmpeg.tar.xz';
      const { r, urls } = go({ [mirror]: tarball, [REL('amd64')]: tarball });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(urls, [REL('amd64')]); // not set: defaults only
      const set = go({ [mirror]: tarball }, { FFMPEG_URL: mirror });
      assert.equal(set.r.status, 0, set.r.stderr);
      assert.deepEqual(set.urls, [mirror]);
    });

    it('fails, installing nothing, when no location has the pinned build', () => {
      const { r, urls, installed } = go({ [REL('amd64')]: 'wrong', [OLD('9.9.9', 'amd64')]: 'wrong' });
      assert.notEqual(r.status, 0);
      assert.equal(urls.length, 2);
      assert.match(r.stderr, /no download matched/);
      assert.ok(!installed);
    });

    it('rejects an unknown FFMPEG_ARCH', () => {
      const { r } = go({}, { FFMPEG_ARCH: 'i686' });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /amd64 or arm64/);
    });
  });
});

describe('FFmpeg pin is shared', () => {
  const fetch = read('scripts/fetch-ffmpeg.sh');
  const version = pin(fetch, 'FFMPEG_VERSION');
  const sha = pin(fetch, 'FFMPEG_SHA256_AMD64');

  it('pins a specific version and a SHA-256', () => {
    assert.match(version, /^\d+\.\d+(\.\d+)?$/);
    assert.match(sha, /^[0-9a-f]{64}$/);
    assert.match(pin(fetch, 'FFMPEG_SHA256_ARM64'), /^[0-9a-f]{64}$/);
  });

  it('graphics-overlay Dockerfile uses the same version and SHA-256', () => {
    const docker = read('lambda/graphics-overlay-handler/Dockerfile');
    assert.equal(pin(docker, 'FFMPEG_VERSION'), version);
    assert.equal(pin(docker, 'FFMPEG_SHA256'), sha);
    assert.match(docker, /sha256sum -c/);
  });

  it('deploy.sh (CDK) and build-artifacts.sh (Terraform) download through fetch-ffmpeg.sh', () => {
    for (const p of ['deploy.sh', 'scripts/build-artifacts.sh']) {
      const text = read(p);
      assert.match(text, /scripts\/fetch-ffmpeg\.sh/, `${p} does not use fetch-ffmpeg.sh`);
      assert.doesNotMatch(text, /johnvansickle\.com/, `${p} downloads FFmpeg on its own`);
    }
  });
});
