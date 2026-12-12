import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  analyzeSubmissionSimilarity,
  buildShingles,
  getSimilaritySeverity,
  inspectAndExtractZip,
  normalizeCodeAndText,
  tokenize,
} from './similarity';

test('normalizes comments and whitespace consistently across code files', () => {
  const a = '// comment\nconst grid = displayGrid(280, "1fr"); /* block */';
  const b = 'const grid = displayGrid(280, "1fr");';
  assert.equal(normalizeCodeAndText(a), normalizeCodeAndText(b));
});

test('detects high overlap against a peer submission while excluding student own prior versions', () => {
  const sharedCode = `
    export async function loadPortfolioProjects(endpointUrl) {
      const controller = new AbortController();
      const response = await fetch(endpointUrl, { signal: controller.signal });
      if (!response.ok) throw new Error('Failed to load portfolio projects');
      const payload = await response.json();
      return payload.items.filter((item) => item.published === true);
    }
  `;

  const result = analyzeSubmissionSimilarity({
    studentId: 'student-aarav',
    documents: [{ filename: 'src/api.ts', content: sharedCode }],
    previousSubmissions: [
      {
        id: 'own-v1',
        sourceType: 'previous_submission',
        sourceLabel: 'Aarav Sharma (v1)',
        sourceDetail: 'Lab 04 · v1',
        studentId: 'student-aarav',
        documents: [{ filename: 'src/api.ts', content: sharedCode }],
      },
      {
        id: 'peer-diya-v1',
        sourceType: 'previous_submission',
        sourceLabel: 'Diya Sen (v1)',
        sourceDetail: 'Lab 04 · v1',
        studentId: 'student-diya',
        documents: [{ filename: 'src/api.ts', content: sharedCode }],
      },
    ],
    publicRepositories: [],
  });

  assert.equal(result.peerScorePercent, 100);
  assert.equal(result.overallScorePercent, 100);
  assert.equal(result.matchedSources.length, 1);
  assert.equal(result.matchedSources[0].sourceLabel, 'Diya Sen (v1)');
});

test('detects overlap against public repository snippets', () => {
  const copiedFromW3c = `
    function trapFocus(container, event) {
      const focusable = container.querySelectorAll(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.key === 'Tab') {
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        }
      }
    }
  `;

  const result = analyzeSubmissionSimilarity({
    studentId: 'student-aarav',
    documents: [{ filename: 'src/modal.js', content: copiedFromW3c }],
    previousSubmissions: [],
  });

  assert.ok(result.publicRepoScorePercent >= 50, `Expected >=50% public match, got ${result.publicRepoScorePercent}`);
  assert.equal(result.matchedSources[0].sourceType, 'public_repository');
  assert.equal(result.matchedSources[0].sourceLabel, 'w3c/aria-practices');
});

test('inspects ZIP archives and extracts source text files while skipping directories', () => {
  const archive = zipSync({
    'project/index.html': strToU8('<main><h1>Portfolio Lab</h1><p>Accessible layout</p></main>'),
    'project/app.ts': strToU8('export const greeting = "Hello Review Desk";'),
    'project/logo.png': new Uint8Array([137, 80, 78, 71]),
  });

  const { entries, documents } = inspectAndExtractZip(archive);
  assert.equal(entries.length, 3);
  assert.equal(documents.length, 2);
  assert.ok(documents.some((d) => d.filename === 'project/app.ts'));
});

test('classifies similarity severity thresholds accurately', () => {
  assert.equal(getSimilaritySeverity(12).level, 'low');
  assert.equal(getSimilaritySeverity(28).level, 'moderate');
  assert.equal(getSimilaritySeverity(62).level, 'high');
  assert.equal(buildShingles(tokenize('one two'), 4).size, 1);
});
