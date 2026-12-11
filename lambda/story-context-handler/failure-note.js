/**
 * Rough-cut failure note (#77).
 *
 * The rough-cut state machine's failure path (WriteFailureNote, before
 * HandleFailure) invokes story-context-handler with
 * { action: 'roughCutFailureNote', storyId, roughCutType, executionName,
 *   error, failedState }. This writes one Saga story note through
 * /stories/{id}/notes, the endpoint story-research-handler writes research
 * notes to, with the same Saga key and URL secrets this Lambda already reads.
 *
 * - Text is fixed per error: never the error cause, which can carry ids, URLs
 *   or model output. Only the execution name identifies the run.
 * - One note per run: the first line of the description (which Saga keeps as
 *   the title) carries the execution name, and an existing note naming that
 *   run is updated instead of creating another, so a retried invocation never
 *   adds a duplicate.
 * - Best effort: never throws. A failed write is logged with the HTTP status
 *   only, and the state machine still ends in HandleFailure with the original
 *   error.
 * - ROUGH_CUT_FAILURE_NOTE=false (or 0, off, no) on this Lambda turns it off.
 *
 * Warning note: a rough cut that succeeds but misses the spec (the agent's
 * summary.warnings, e.g. audio-past-v1) gets the same kind of note, through
 * { action: 'roughCutWarningNote', storyId, roughCutType, executionName,
 *   warnings }. Same text rules (fixed sentence per known warning code), same
 * one-note-per-run dedupe, same best-effort contract and the same
 * ROUGH_CUT_FAILURE_NOTE switch. A clean cut never reaches it: the state
 * machine calls it only when warnings is non-empty.
 */

const LABELS = {
  vo: 'Generate VO',
  vosot: 'Generate VOSOT',
  'ai-vo': 'Generate AI VO',
  package: 'Generate Package',
};

const RETRY = 'Run the action again. If it fails again, tell the team that runs this pipeline and give them the run name below.';

// error name -> [what happened, what to do next]
const REASONS = {
  RoughCutNoVideo: ['the story has no usable video.',
    'Add at least one video clip to the story, then run the action again.'],
  RoughCutNoSoundbite: ["no soundbite was found in the story's video.",
    'Add a clip with an interview or other clear speech, or use Generate VO instead.'],
  ScriptAnalysisError: ['the script could not be analysed.',
    'Check that the story has a script, then run the action again.'],
  SourceMaterialError: ["the script could not be matched to the story's video.",
    "Check that the story's video clips have finished processing, then run the action again."],
  TimelineAssemblyError: ['the timeline could not be built.', RETRY],
};
const TIMEOUT = ['Timeout', 'the run took too long and was stopped.',
  'Run the action again. If it times out again, tell the team that runs this pipeline.'];
const STORY_READ = ['StoryReadError', 'the story could not be read from Saga.', RETRY];
const FALLBACK = ['RoughCutAgentError', 'an internal error stopped the run.', RETRY];

// summary.warnings code -> what the producer should know (_quality_summary in
// agents/rough-cut-agent/rough_cut_agent.py).
const WARNINGS = {
  'v1-not-gapless': 'The video track (V1) has gaps.',
  'v1-length-off-target': 'The video track (V1) is longer or shorter than the target length.',
  'no-soundbite': 'No soundbite was placed on the video track.',
  'soundbite-share-high': 'Soundbites fill more than half of the video track.',
  'no-ai-voice': 'No AI voice-over was placed on A1.',
  'audio-past-v1': 'An audio track runs past the end of the video track.',
  'cover-from-talking-clip': 'A cover shot comes from a clip of someone talking.',
  'sot-not-in-media': "A soundbite quote is in none of the story's transcripts or the script, so it was left out of the script.",
  'sources-disagree': "The story text and the story's video name different people. Check that they are the same story.",
};
const WARNING_CODE = /^[a-z0-9-]{1,40}$/;
const MAX_WARNINGS = 10;

const SAFE_NAME = /^[A-Za-z0-9_-]{1,80}$/;
const REQUEST_TIMEOUT_MS = 8000;

function failureNoteEnabled() {
  const v = String(process.env.ROUGH_CUT_FAILURE_NOTE || '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(v);
}

/** [tag, reason, next step] for an error name and the state that failed. */
function classify(error, failedState) {
  if (error === 'States.Timeout') return TIMEOUT;
  if (Object.prototype.hasOwnProperty.call(REASONS, error)) return [error, ...REASONS[error]];
  if (failedState === 'GatherStoryContext') return STORY_READ;
  return FALLBACK;
}

/**
 * { title, description, run } of the note. Fixed text plus the run name.
 *
 * Saga stores the first line of the description as the note's title (and as
 * the listed description), whatever title was sent. So the first line IS the
 * title: it carries the run name and the [tag], and the note keeps its
 * identity through that rewrite.
 */
function failureNoteText({ error, failedState, roughCutType, executionName }) {
  const label = LABELS[roughCutType] || LABELS['ai-vo'];
  const run = SAFE_NAME.test(String(executionName || '')) ? executionName : '';
  const [tag, reason, next] = classify(error, failedState);
  const title = `Rough cut failed (${label})${run ? ` - run ${run}` : ''} [${tag}]`;
  const why = reason.charAt(0).toUpperCase() + reason.slice(1);
  return {
    title,
    description: `${title}\n${why}\n${next}\n${run ? `Run: ${run} ` : ''}[${tag}]`,
    run,
  };
}

/**
 * { title, description, run } of the warning note: one fixed line per known
 * warning code. An unknown code is shown as the code itself only when it is a
 * plain kebab-case token, so no free text from the run output reaches Saga.
 */
function warningNoteText({ warnings, roughCutType, executionName }) {
  const label = LABELS[roughCutType] || LABELS['ai-vo'];
  const run = SAFE_NAME.test(String(executionName || '')) ? executionName : '';
  const codes = [...new Set((Array.isArray(warnings) ? warnings : [warnings])
    .map((w) => String(w || '').trim()).filter((w) => WARNING_CODE.test(w)))].slice(0, MAX_WARNINGS);
  const tag = 'RoughCutOffSpec';
  const title = `Rough cut finished with warnings (${label})${run ? ` - run ${run}` : ''} [${tag}]`;
  const lines = codes.map((c) => `- ${WARNINGS[c] || `Check failed: ${c}.`}`);
  return {
    title,
    description: [title, 'The timeline was created, but it misses the rough-cut spec:', ...lines,
      'Review the timeline before you use it, or run the action again.',
      `${run ? `Run: ${run} ` : ''}[${tag}]`].join('\n'),
    run,
    codes,
  };
}

/** True when `text` names run `run` ("- run <run>" or "Run: <run>"), not a run whose name extends it. */
function namesRun(text, run) {
  if (!run || !text) return false;
  const s = String(text);
  const NAME_CHAR = /[A-Za-z0-9_-]/;
  for (const marker of [`- run ${run}`, `Run: ${run}`]) {
    for (let i = s.indexOf(marker); i !== -1; i = s.indexOf(marker, i + 1)) {
      const after = s.charAt(i + marker.length);
      if (!after || !NAME_CHAR.test(after)) return true;
    }
  }
  return false;
}

// How many older rough-cut notes (failure or warning) to open (contentUrl) when none names the run
// in its title, e.g. if Saga ever shortens a long title. shortcut: a fixed cap;
// raise it if stories collect many failure notes.
const CONTENT_CHECKS = 3;

/**
 * The story's note for this run, or undefined. Matches the run name in the
 * stored title/description first, then in the content of the newest few
 * "Rough cut failed" notes. A content fetch that fails counts as no match.
 */
async function findRunNote(fetchImpl, notes, run) {
  const mine = notes.find((n) => n && (namesRun(n.title, run) || namesRun(n.description, run)));
  if (mine) return mine;
  const candidates = notes
    .filter((n) => n && n.contentUrl && /^Rough cut (failed|finished with warnings)/.test(String(n.title || n.description || '')))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, CONTENT_CHECKS);
  const hits = await Promise.all(candidates.map(async (n) => {
    try {
      // Like the story content fetch in index.js: the URL is Saga's own, no key sent.
      const resp = await fetchImpl(n.contentUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      return resp.ok && namesRun(await resp.text(), run);
    } catch {
      return false;
    }
  }));
  return candidates[hits.indexOf(true)];
}

// Slate rich text for the Saga UI, the same shape story-research-handler writes.
function slate(text) {
  return {
    document: text.split('\n').map((line) => ({ type: 'paragraph', children: [{ text: line }], placeholder: false })),
    version: '0.1.0',
  };
}

async function sagaCall(fetchImpl, url, apiKey, method, body) {
  const resp = await fetchImpl(url, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': apiKey },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const err = new Error(`Saga ${method} notes returned HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return resp.status === 204 ? {} : resp.json().catch(() => ({}));
}

/**
 * Write (or update) the run's failure note. Returns { written, ... }; never
 * throws. `deps.getSecret(arn)` resolves a secret, `deps.fetch` defaults to
 * the global fetch.
 */
async function writeFailureNote(event, deps) {
  return writeNote(event, deps, failureNoteText, () => classify(event.error, event.failedState)[0], 'failure');
}

/** Same as writeFailureNote, for a cut that succeeded with summary.warnings. */
async function writeWarningNote(event, deps) {
  if (!warningNoteText(event).codes.length) return { written: false, reason: 'no warnings' };
  return writeNote(event, deps, warningNoteText, () => 'RoughCutOffSpec', 'warning');
}

async function writeNote(event, deps, textFn, tagFn, kind) {
  const fetchImpl = (deps && deps.fetch) || fetch;
  try {
    if (!failureNoteEnabled()) return { written: false, reason: 'disabled' };
    const storyId = String(event.storyId || '');
    if (!storyId) return { written: false, reason: 'no story id' };

    const keyArn = event.sagaApiKeySecretArn || process.env.SAGA_API_KEY_SECRET_ARN;
    const urlArn = event.sagaApiUrlSecretArn || process.env.SAGA_API_URL_SECRET_ARN;
    const [apiKey, baseUrl] = await Promise.all([deps.getSecret(keyArn), deps.getSecret(urlArn)]);
    const notesUrl = `${baseUrl}/stories/${encodeURIComponent(storyId)}/notes`;

    const { title, description, run } = textFn(event);
    const body = { title, description, content: slate(description) };

    // Dedupe: a retried invocation finds the note it already created, by the
    // run name (the title Saga stores is our first line, not the sent title).
    const listed = await sagaCall(fetchImpl, notesUrl, apiKey, 'GET');
    const notes = Array.isArray(listed) ? listed : (listed.notes || []);
    const existing = run ? await findRunNote(fetchImpl, notes, run) : undefined;

    let noteId = existing && existing.id;
    if (!noteId) {
      // POST takes only title/description; the Slate content goes in the PATCH.
      const created = await sagaCall(fetchImpl, notesUrl, apiKey, 'POST', { title, description });
      noteId = created.id;
    }
    if (noteId) {
      await sagaCall(fetchImpl, `${notesUrl}/${encodeURIComponent(noteId)}`, apiKey, 'PATCH', body);
    }
    console.log(`Rough-cut ${kind} note ${existing ? 'updated' : 'written'} (${tagFn()})`);
    return { written: true, updated: !!existing, title };
  } catch (err) {
    // Only the status: the request URL comes from a secret.
    console.warn(`Could not write the rough-cut ${kind} note: ${err.name}${err.status ? ` (HTTP ${err.status})` : ''}`);
    return { written: false, reason: err.status ? `HTTP ${err.status}` : err.name };
  }
}

module.exports = {
  writeFailureNote, writeWarningNote, failureNoteText, warningNoteText, failureNoteEnabled, classify, namesRun,
};
