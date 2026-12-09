const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mergeEmbeddingResults } = require('./index');

const stored = (id, n = 1) => ({ mimirItemId: id, status: 'completed', vectorsStored: n });

describe('mergeEmbeddingResults', () => {
  it('marks a cold story clip embedded in this run', () => {
    const out = mergeEmbeddingResults(
      [{ mimirItemId: 'a', itemType: 'video', hasEmbeddings: false }, { mimirItemId: 'b', itemType: 'video', hasEmbeddings: false }],
      [stored('a', 3), { mimirItemId: 'b', status: 'failed', error: 'EmbedPollLimit' }],
    );
    assert.deepEqual(out, [
      { mimirItemId: 'a', itemType: 'video', hasEmbeddings: true, embeddedThisRun: true },
      { mimirItemId: 'b', itemType: 'video', hasEmbeddings: false },
    ]);
  });

  it('does not mark a clip for which no vectors were stored', () => {
    const out = mergeEmbeddingResults([{ mimirItemId: 'a', hasEmbeddings: false }], [stored('a', 0)]);
    assert.equal(out[0].hasEmbeddings, false);
  });

  it('leaves clips that already had embeddings unflagged', () => {
    const out = mergeEmbeddingResults([{ mimirItemId: 'a', hasEmbeddings: true }], [stored('a')]);
    assert.deepEqual(out, [{ mimirItemId: 'a', hasEmbeddings: true }]);
  });

  it('tolerates a skipped or failed EnsureEmbeddings Map', () => {
    assert.deepEqual(mergeEmbeddingResults([{ mimirItemId: 'a' }], []), [{ mimirItemId: 'a' }]);
    assert.deepEqual(mergeEmbeddingResults([{ mimirItemId: 'a' }], undefined), [{ mimirItemId: 'a' }]);
    assert.deepEqual(mergeEmbeddingResults(undefined, [stored('a')]), []);
  });
});
