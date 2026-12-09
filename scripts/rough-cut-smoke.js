#!/usr/bin/env node
/**
 * Rough-cut smoke check: run after each deploy to see whether Generate VO,
 * VOSOT, AI VO and Package still produce a usable timeline, not just a
 * SUCCEEDED execution.
 *
 *   node scripts/rough-cut-smoke.js run --fixtures scripts/rough-cut-smoke.fixtures.json [--runs 2]
 *   node scripts/rough-cut-smoke.js check <execution-name-or-arn> [...] [--expect <ErrorName>]
 *
 * `run` starts `--runs` rounds of one execution per fixture on the rough-cut
 * state machine. Each one copies the input of the fixture's reference
 * execution (a run on a fixed story), minus the legacy `mimirApiKey` field, so
 * no new content is needed. Rounds run one after another, so each round reads
 * the story notes the previous round wrote. It then checks every run.
 * `check` only reads; `--expect` grades the named runs as negative fixtures.
 *
 * A fixture with `"expect": "RoughCutNoVideo"` or `"RoughCutNoSoundbite"` is
 * a negative fixture: it passes when the run FAILS with that error and the
 * story really has no video / no talking clip.
 *
 * Needs the AWS CLI with read access to Step Functions, S3 (the staging
 * bucket) and, for `run`, states:StartExecution. Every run writes a new
 * timeline to Mimir and, for AI VO and Package, new VO audio items, and calls
 * Bedrock and Polly: use the test stack only.
 *
 * The structural checks read the quality fields the agent puts in the
 * execution output (`summary.v1DurationMs`, `targetMs`, `a1ClipCount`,
 * `soundbiteCount`, `soundbiteShare`, `coverFromTalkingClips`, `warnings`).
 * Per-clip checks read the agent's `final-result.json` artifact in the
 * staging bucket, which expires after 7 days; older runs, whose output has no
 * quality fields, are graded from the artifact alone.
 * Prints one line per check; never prints execution input, history or tokens.
 * Exit 0 = all PASS or WARN, 1 = a FAIL, 2 = only INVALID_FIXTURE problems.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Profile targets (agents/rough-cut-agent/profiles.py): short-form 30 s, Package 90 s.
const TARGET_MS = { vo: 30000, vosot: 30000, 'ai-vo': 30000, package: 90000 };
const TOLERANCE = { vo: 0.15, vosot: 0.15, 'ai-vo': 0.15, package: 0.25 };
// Same threshold as _broll_eligible_item_ids: 50+ transcript words = talking clip.
const SPEECH_WORDS = 50;
const MAX_SOT_SHARE = 0.5;
const MAX_AGENT_S = 600;
const MIN_VIDEO_ASSETS = 3;
const LOG_FLAGS = ['retrying once', 'failed non-fatally', 'V1 gap remains', 'pool exhausted',
  'No assets with transcripts or embeddings'];
// Errors the agent fails with on purpose. A fixture that expects one of them
// is a negative fixture.
const NEGATIVE_ERRORS = ['RoughCutNoVideo', 'RoughCutNoSoundbite'];
// The [tag] a failed run's note ends with (#77).
const { classify: noteClass, namesRun } = require('../lambda/story-context-handler/failure-note');

const span = (c) => Math.max(0, (c.end || 0) - (c.start || 0));

/**
 * Pure verdict for one run. `run` = { type, status, errorName, failedState,
 * expectError, summary (execution output), finalResult (S3 artifact),
 * wordCounts ({itemId: words|null}), videoAssets, talkingVideoAssets,
 * agentSeconds, logFlags, noteWrite ({written, reason}), storyNotesAfter
 * ([{title, description}]) }.
 * Returns { verdict, checks: [{ level: PASS|WARN|FAIL|INVALID_FIXTURE, name, detail }] }.
 */
function evaluateRun(run) {
  const checks = [];
  const add = (ok, failLevel, name, detail) => checks.push({ level: ok ? 'PASS' : failLevel, name, detail });
  const type = run.type;
  const words = (id) => (run.wordCounts || {})[id];
  const isTalking = (id) => (words(id) || 0) >= SPEECH_WORDS;
  const failure = run.errorName ? ` (${run.failedState ? `${run.failedState}: ` : ''}${run.errorName})` : '';

  if (run.expectError) {
    expectedFailureChecks(run, add, failure);
    failureNoteCheck(run, add);
    return finish(checks);
  }

  if (run.videoAssets != null) {
    add(run.videoAssets >= MIN_VIDEO_ASSETS, 'INVALID_FIXTURE', 'fixture-has-video',
      `${run.videoAssets} video assets (need ${MIN_VIDEO_ASSETS}); pick another story if this fails`);
  }
  add(run.status === 'SUCCEEDED', 'FAIL', 'status', `${run.status}${failure}`);
  // Quality fields in the execution output; older runs have only the artifact.
  const summary = run.summary || (run.finalResult || {}).summary || {};
  const quality = summary.v1DurationMs != null;
  if (run.status !== 'SUCCEEDED' || (!run.finalResult && !quality)) {
    if (run.status === 'SUCCEEDED') add(false, 'FAIL', 'artifact', 'final-result.json not found (older than 7 days?)');
    failureNoteCheck(run, add);
    return finish(checks);
  }
  if (!run.finalResult) {
    add(false, 'WARN', 'artifact',
      'final-result.json not found; graded from the execution summary (agent soundbite counts, no per-clip word counts)');
  }

  const tracks = ((run.finalResult || {}).sequenceDetails || {}).tracks || [];
  const track = (id) => (tracks.find((t) => t.id === id) || {}).clips || [];
  const v1 = [...track(1)].sort((a, b) => (a.start || 0) - (b.start || 0));
  const a1 = track(3);

  let cursor = 0;
  let gap = null;
  for (const c of v1) {
    if ((c.start || 0) > cursor && gap == null) gap = `${cursor}-${c.start}ms`;
    cursor = Math.max(cursor, c.end || 0);
  }
  const warnings = Array.isArray(summary.warnings) ? summary.warnings : [];
  const v1Ms = quality ? summary.v1DurationMs : cursor;
  const gapless = quality ? !warnings.includes('v1-not-gapless') : gap == null;
  const a1Count = quality && summary.a1ClipCount != null ? summary.a1ClipCount : a1.length;
  const from = quality ? ' (summary)' : '';

  add(v1Ms > 0, 'FAIL', 'v1-has-video', quality ? `V1 ${v1Ms}ms (summary)` : `${v1.length} V1 clips`);
  add(v1Ms === 0 || gapless, 'FAIL', 'v1-gapless',
    gapless ? `gapless from 0${from}` : gap ? `gap at ${gap}` : 'v1-not-gapless (summary)');

  const target = (quality && summary.targetMs) || TARGET_MS[type];
  if (target && TOLERANCE[type] != null) {
    const lo = Math.round(target * (1 - TOLERANCE[type]));
    const hi = Math.round(target * (1 + TOLERANCE[type]));
    add(v1Ms >= lo && v1Ms <= hi, 'FAIL', 'v1-length',
      `${(v1Ms / 1000).toFixed(1)}s, want ${lo / 1000}-${hi / 1000}s${from}`);
  }
  if (summary.totalDurationMs != null) {
    add(Math.abs(summary.totalDurationMs - v1Ms) <= 1000, 'WARN', 'reported-length',
      `summary ${(summary.totalDurationMs / 1000).toFixed(1)}s vs V1 ${(v1Ms / 1000).toFixed(1)}s`);
  }

  const liveRead = type === 'vo' || type === 'vosot';
  if (liveRead) add(a1Count === 0, 'FAIL', 'no-ai-voice', `${a1Count} A1 clips (anchor reads live)${from}`);
  else add(a1Count > 0, 'FAIL', 'ai-voice-present', `${a1Count} A1 clips${from}`);

  // SOT checks need per-clip transcript word counts, so they read the artifact.
  // Without it they use the agent's count (any non-cover V1 clip).
  const sots = v1.filter((c) => c.brollCover !== true && isTalking(c.mimirItemId));
  if (type === 'vosot' || type === 'package') {
    const level = type === 'vosot' ? 'FAIL' : 'WARN';
    if (run.finalResult) {
      add(sots.length > 0, level, 'sot-present', `${sots.length} SOT clips on V1`);
      const share = cursor ? sots.reduce((s, c) => s + span(c), 0) / cursor : 0;
      add(share <= MAX_SOT_SHARE, 'WARN', 'sot-share', `${Math.round(share * 100)}% of V1 (max ${MAX_SOT_SHARE * 100}%)`);
    } else {
      add((summary.soundbiteCount || 0) > 0, level, 'sot-present', `${summary.soundbiteCount || 0} soundbites (agent count)`);
      const share = summary.soundbiteShare || 0;
      add(share <= MAX_SOT_SHARE, 'WARN', 'sot-share',
        `${Math.round(share * 100)}% of V1 (agent count, max ${MAX_SOT_SHARE * 100}%)`);
    }
  }

  if (!liveRead) {
    // Doubled voice (#22): an audible talking clip as V1 cover under the AI
    // voice. A talking cover clip with muteAudio plays at gain 0, so it is only
    // a WARN (the picture is still a talking head). A2 is not graded: neither
    // payload builder writes it to Cutter, so it never plays.
    if (run.finalResult) {
      const cover = v1.filter((c) => c.brollCover === true && isTalking(c.mimirItemId));
      const label = (c) => `${String(c.mimirItemId).slice(0, 8)}(${words(c.mimirItemId)}w)`;
      const audible = cover.filter((c) => c.muteAudio !== true).map(label);
      const muted = cover.filter((c) => c.muteAudio === true).map(label);
      add(audible.length === 0, 'FAIL', 'no-doubled-voice',
        audible.length ? `talking clips under AI voice: ${audible.join(', ')}` : 'none');
      if (muted.length) add(false, 'WARN', 'talking-cover-muted', `muted talking clips as cover: ${muted.join(', ')}`);
    } else if (summary.coverFromTalkingClips == null) {
      add(false, 'WARN', 'no-doubled-voice', 'not graded: the agent could not read transcripts (coverFromTalkingClips null)');
    } else {
      add(true, 'FAIL', 'no-doubled-voice', 'none audible (summary; the agent mutes talking cover)');
      if (summary.coverFromTalkingClips > 0) {
        add(false, 'WARN', 'talking-cover-muted', `${summary.coverFromTalkingClips} muted talking clips as cover (summary)`);
      }
    }
  }

  if (warnings.length) add(false, 'WARN', 'agent-warnings', warnings.join(', '));
  if (run.agentSeconds != null) {
    add(run.agentSeconds <= MAX_AGENT_S, 'WARN', 'agent-time', `${Math.round(run.agentSeconds)}s`);
  }
  for (const f of run.logFlags || []) add(false, 'WARN', 'agent-log', f);
  failureNoteCheck(run, add);
  return finish(checks);
}

// A negative fixture passes when the run FAILS with the expected error and the
// story really lacks what the error names.
function expectedFailureChecks(run, add, failure) {
  const expect = run.expectError;
  if (!NEGATIVE_ERRORS.includes(expect)) {
    add(false, 'INVALID_FIXTURE', 'expected-failure', `unknown expect "${expect}" (use ${NEGATIVE_ERRORS.join(' or ')})`);
    return;
  }
  if (expect === 'RoughCutNoVideo' && run.videoAssets != null) {
    add(run.videoAssets === 0, 'INVALID_FIXTURE', 'fixture-has-no-video', `${run.videoAssets} video assets (need 0)`);
  }
  if (expect === 'RoughCutNoSoundbite') {
    add(run.type === 'vosot', 'INVALID_FIXTURE', 'fixture-is-vosot', `${run.type} (only VOSOT requires a soundbite)`);
    if (run.talkingVideoAssets != null) {
      add(run.talkingVideoAssets === 0, 'INVALID_FIXTURE', 'fixture-has-no-talking-clip',
        `${run.talkingVideoAssets} video assets with ${SPEECH_WORDS}+ transcript words and sentence timings (need 0)`);
    }
  }
  add(run.status === 'FAILED' && run.errorName === expect, 'FAIL', 'expected-failure',
    `${run.status}${failure}, want FAILED with ${expect}`);
}

// Failure note (#77): a failed run's WriteFailureNote state writes a Saga story
// note whose first line, which Saga keeps as its title, is "Rough cut failed
// (<type>) - run <execution name> [<tag>]"; the run name and tag are matched
// there. Graded from the run's own history (was it written?)
// and, when a later run on the story read its notes, from the notes endpoint
// as that run's GatherStoryContext got them. A success writes no note.
function failureNoteCheck(run, add) {
  if (run.status === 'SUCCEEDED' || run.noteWrite === undefined) return; // undefined: not collected
  const w = run.noteWrite;
  if (!w) {
    add(false, 'WARN', 'failure-note', 'no WriteFailureNote in the history (run before #77, or the execution timed out)');
    return;
  }
  if (!w.written) {
    add(false, 'WARN', 'failure-note', w.reason === 'disabled'
      ? 'not written: ROUGH_CUT_FAILURE_NOTE is off' : `not written (${w.reason || 'unknown'})`);
    return;
  }
  const notes = run.storyNotesAfter;
  if (!notes) {
    add(true, 'FAIL', 'failure-note', 'written (not read back: no later run on the story)');
    return;
  }
  const mine = notes.find((n) => namesRun(n.title, run.name) || namesRun(n.description, run.name));
  const tag = noteClass(run.errorName, run.failedState)[0];
  const ok = !!mine && `${mine.title || ''}\n${mine.description || ''}`.includes(`[${tag}]`);
  // The note itself is not printed: it is read from the story.
  add(ok, 'FAIL', 'failure-note', ok ? 'note on the story matches the run'
    : mine ? `note does not end with [${tag}]` : 'written, but not in the story\'s notes on the next read');
}

/**
 * Give each run the story's notes as the next run on the same story read
 * them, unless another run on that story ended in between. Each result
 * carries storyId, stopMs, gatherMs and storyNotesAtStart. shortcut: runs
 * outside this batch (a producer's click) are not seen; use fixture stories
 * only the smoke check runs on.
 */
function attachStoryNotes(results) {
  for (const r of results) {
    if (!r.storyId || r.stopMs == null) continue;
    const same = results.filter((o) => o !== r && o.storyId === r.storyId);
    const next = same.filter((o) => o.gatherMs != null && o.gatherMs >= r.stopMs && o.storyNotesAtStart)
      .sort((a, b) => a.gatherMs - b.gatherMs)[0];
    if (!next) continue;
    if (same.some((o) => o !== next && o.stopMs != null && o.stopMs > r.stopMs && o.stopMs <= next.gatherMs)) continue;
    r.storyNotesAfter = next.storyNotesAtStart;
  }
  return results;
}

// "InvokeRoughCutAgent: RoughCutNoVideo: Story has ..." -> state and error name.
function parseCause(cause) {
  const m = /^(\w+): ([\w.]+)/.exec(String(cause || ''));
  return m ? { failedState: m[1], errorName: m[2] } : { failedState: null, errorName: null };
}

function finish(checks) {
  const order = ['PASS', 'WARN', 'INVALID_FIXTURE', 'FAIL'];
  const verdict = checks.reduce((v, c) => (order.indexOf(c.level) > order.indexOf(v) ? c.level : v), 'PASS');
  return { verdict, checks };
}

// ---------------------------------------------------------------- AWS access

function aws(args) {
  const out = execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.trim() ? JSON.parse(out) : {};
}

function stateMachineArn(prefix) {
  const { stateMachines = [] } = aws(['stepfunctions', 'list-state-machines']);
  const sm = stateMachines.find((s) => s.name === `${prefix}-rough-cut-timeline`);
  if (!sm) throw new Error(`state machine ${prefix}-rough-cut-timeline not found`);
  return sm.stateMachineArn;
}

function executionArn(smArn, nameOrArn) {
  if (nameOrArn.startsWith('arn:')) return nameOrArn;
  return smArn.replace(':stateMachine:', ':execution:') + ':' + nameOrArn;
}

function history(arn) {
  return aws(['stepfunctions', 'get-execution-history', '--execution-arn', arn]).events || [];
}

// Read one S3 object to a temp file (get-object, not `s3 cp`) and parse it.
function getJson(bucket, key) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rcsmoke-')), 'o.json');
  try {
    execFileSync('aws', ['s3api', 'get-object', '--bucket', bucket, '--key', key, tmp], { stdio: 'ignore' });
    return JSON.parse(fs.readFileSync(tmp, 'utf8'));
  } catch {
    return null;
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

function findFinalResult(bucket, storyId, startDate, timelineItemId) {
  const { Contents = [] } = aws(['s3api', 'list-objects-v2', '--bucket', bucket,
    '--prefix', `rough-cut-artifacts/${storyId}/`]);
  const keys = Contents.filter((o) => o.Key.endsWith('/final-result.json') && new Date(o.LastModified) >= new Date(startDate))
    .map((o) => o.Key);
  for (const key of keys) {
    const fr = getJson(bucket, key);
    if (fr && fr.timelineItemId === timelineItemId) return fr;
  }
  return null;
}

function agentLogFlags(logGroup, fromMs, toMs) {
  if (!logGroup || !fromMs || !toMs) return [];
  const flags = [];
  for (const f of LOG_FLAGS) {
    const { events = [] } = aws(['logs', 'filter-log-events', '--log-group-name', logGroup,
      '--start-time', String(fromMs), '--end-time', String(toMs), '--filter-pattern', `"${f}"`]);
    // shortcut: a time window, so concurrent runs can share a flag; run one fixture at a time when one shows up.
    if (events.length) flags.push(`${events.length}x "${f}" in the agent window`);
  }
  return flags;
}

const transcriptWords = (tx) => (tx ? String(tx.fullTranscript || '').split(/\s+/).filter(Boolean).length : null);

function collect(smArn, nameOrArn, opts, expectError) {
  const arn = executionArn(smArn, nameOrArn);
  const ex = aws(['stepfunctions', 'describe-execution', '--execution-arn', arn]);
  const input = JSON.parse(ex.input || '{}');
  const output = ex.output ? JSON.parse(ex.output) : {};
  const events = history(arn);
  let assets = null;
  let storyNotesAtStart = null;
  let noteWrite = null;
  let gatherMs = null;
  let agentStart = null;
  let agentEnd = null;
  for (const ev of events) {
    const name = (ev.stateEnteredEventDetails || ev.stateExitedEventDetails || {}).name;
    if (name === 'GatherStoryContext' && ev.type === 'TaskStateEntered') gatherMs = +new Date(ev.timestamp);
    if (name === 'GatherStoryContext' && ev.type === 'TaskStateExited') {
      const ctx = JSON.parse(ev.stateExitedEventDetails.output || '{}');
      const payload = ctx.Payload || ctx;
      assets = (payload.assets || []).filter((a) => a && a.itemType === 'video');
      // Only rough-cut failure notes are kept from the story's notes.
      storyNotesAtStart = (payload.notes || []).filter((n) => n && /^Rough cut failed/.test(n.title || ''))
        .map((n) => ({ title: n.title, description: n.description }));
    }
    if (name === 'WriteFailureNote' && ev.type === 'TaskStateExited') {
      const out = JSON.parse(ev.stateExitedEventDetails.output || '{}');
      const p = out.Payload || out;
      noteWrite = { written: p.written === true, reason: p.reason };
    }
    if (name === 'InvokeRoughCutAgent' && ev.type === 'TaskStateEntered') agentStart = new Date(ev.timestamp);
    if (name === 'InvokeRoughCutAgent' && ev.type === 'TaskStateExited') agentEnd = new Date(ev.timestamp);
  }
  const finalResult = ex.status === 'SUCCEEDED'
    ? findFinalResult(opts.bucket, input.storyId, ex.startDate, output.timelineItemId) : null;
  const wordCounts = {};
  for (const t of (finalResult?.sequenceDetails?.tracks || [])) {
    for (const c of t.clips || []) {
      if (!c.mimirItemId || c.mimirItemId in wordCounts || t.id === 3) continue;
      wordCounts[c.mimirItemId] = transcriptWords(getJson(opts.bucket, `transcripts/${c.mimirItemId}/transcript.json`));
    }
  }
  // A no-soundbite fixture must have no talking clip the agent could use:
  // 50+ words and sentence timings (_pool_soundbite).
  let talkingVideoAssets = null;
  if (expectError === 'RoughCutNoSoundbite' && assets) {
    talkingVideoAssets = assets.filter((a) => {
      const tx = a.mimirItemId && getJson(opts.bucket, `transcripts/${a.mimirItemId}/transcript.json`);
      return tx && transcriptWords(tx) >= SPEECH_WORDS && Array.isArray(tx.sentences) && tx.sentences.length > 0;
    }).length;
  }
  return {
    name: arn.split(':').pop(),
    type: input.roughCutType,
    status: ex.status,
    ...(ex.status === 'SUCCEEDED' ? { failedState: null, errorName: null } : parseCause(ex.cause)),
    expectError,
    summary: output.summary || null,
    finalResult,
    wordCounts,
    videoAssets: assets ? assets.length : null,
    talkingVideoAssets,
    agentSeconds: agentStart && agentEnd ? (agentEnd - agentStart) / 1000 : null,
    logFlags: agentLogFlags(opts.agentLogGroup, agentStart && +agentStart, agentEnd && +agentEnd + 5000),
    storyId: input.storyId,
    gatherMs,
    stopMs: ex.stopDate ? +new Date(ex.stopDate) : null,
    storyNotesAtStart,
    noteWrite,
  };
}

function report(results) {
  let worst = 0;
  let unread = 0;
  for (const r of results) {
    const { verdict, checks } = evaluateRun(r);
    console.log(`\n${verdict.padEnd(15)} ${r.type || '?'} ${r.name}`);
    for (const c of checks) console.log(`  ${c.level.padEnd(15)} ${c.name}: ${c.detail}`);
    if (checks.some((c) => c.name === 'failure-note' && /not read back/.test(c.detail))) unread++;
    worst = Math.max(worst, verdict === 'FAIL' ? 1 : verdict === 'INVALID_FIXTURE' ? 2 : 0);
  }
  const fails = results.filter((r) => evaluateRun(r).verdict === 'FAIL').length;
  console.log(`\n${results.length} runs, ${fails} FAIL`);
  if (unread) {
    console.log(`Failure note not read back for ${unread} runs (no later run on the story): open the story's notes in Saga to check it`);
  }
  return worst === 1 || fails ? 1 : worst;
}

function parseArgs(argv) {
  const opts = { runs: 1, prefix: 'msai', namePrefix: 'smoke', waitMin: 45, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === '--fixtures') opts.fixtures = val();
    else if (a === '--runs') opts.runs = parseInt(val(), 10);
    else if (a === '--prefix') opts.prefix = val();
    else if (a === '--name-prefix') opts.namePrefix = val();
    else if (a === '--bucket') opts.bucket = val();
    else if (a === '--agent-log-group') opts.agentLogGroup = val();
    else if (a === '--wait-min') opts.waitMin = parseInt(val(), 10);
    else if (a === '--expect') opts.expect = val();
    else opts.rest.push(a);
  }
  return opts;
}

function waitFor(smArn, names, deadline, waitMin) {
  for (;;) {
    const running = names.filter((n) => aws(['stepfunctions', 'describe-execution', '--execution-arn', executionArn(smArn, n)]).status === 'RUNNING');
    if (!running.length) return true;
    if (Date.now() > deadline) { console.log(`still running after ${waitMin} min: ${running.join(', ')}`); return false; }
    execFileSync('sleep', ['20']);
  }
}

function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const opts = parseArgs(argv);
  if (!['run', 'check'].includes(cmd)) {
    console.error('usage: rough-cut-smoke.js run --fixtures <file> [--runs N] | check <execution>... [--expect <ErrorName>]');
    process.exit(64);
  }
  const smArn = stateMachineArn(opts.prefix);
  const [, , , region, account] = smArn.split(':');
  opts.bucket = opts.bucket || `${opts.prefix}-video-embedding-staging-${account}-${region}`;

  let runs = opts.rest.map((name) => ({ name, expect: opts.expect }));
  if (cmd === 'run') {
    const fixtures = JSON.parse(fs.readFileSync(opts.fixtures, 'utf8')).fixtures || [];
    const deadline = Date.now() + opts.waitMin * 60000;
    runs = [];
    // Rounds run one after another, so round i+1 reads the story notes round i wrote.
    for (let i = 1; i <= opts.runs; i++) {
      const round = [];
      for (const f of fixtures) {
        const ref = aws(['stepfunctions', 'describe-execution', '--execution-arn', executionArn(smArn, f.referenceExecution)]);
        const input = JSON.parse(ref.input || '{}');
        delete input.mimirApiKey; // legacy field; the Lambdas read the key from Secrets Manager
        if (f.action && input.roughCutType !== f.action) throw new Error(`${f.referenceExecution} is ${input.roughCutType}, not ${f.action}`);
        const name = `${opts.namePrefix}-${input.roughCutType}-${i}-${Date.now()}`.slice(0, 80);
        aws(['stepfunctions', 'start-execution', '--state-machine-arn', smArn, '--name', name, '--input', JSON.stringify(input)]);
        console.log(`started ${name}${f.expect ? ` (expect ${f.expect})` : ''}`);
        round.push({ name, expect: f.expect });
      }
      runs.push(...round);
      if (!waitFor(smArn, round.map((r) => r.name), deadline, opts.waitMin)) break;
    }
  }
  process.exit(report(attachStoryNotes(runs.map((r) => collect(smArn, r.name, opts, r.expect)))));
}

if (require.main === module) main();

module.exports = { evaluateRun, attachStoryNotes, parseCause, TARGET_MS, SPEECH_WORDS };
