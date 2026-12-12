import { unzipSync, strFromU8 } from 'fflate';
import type { SimilarityMatchSource, ZipEntrySummary } from '../types/reviewDesk';

export interface TextDocumentChunk {
  filename: string;
  content: string;
}

export interface ComparisonCorpusEntry {
  id: string;
  sourceType: 'previous_submission' | 'public_repository';
  sourceLabel: string;
  sourceDetail: string;
  sourceUrl?: string;
  studentId?: string;
  documents: TextDocumentChunk[];
}

export interface SimilarityAnalysisResult {
  overallScorePercent: number;
  peerScorePercent: number;
  publicRepoScorePercent: number;
  filesAnalyzed: number;
  matchedSources: SimilarityMatchSource[];
}

const TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'html', 'htm', 'css', 'scss', 'json',
  'md', 'txt', 'sql', 'py', 'java', 'c', 'cpp', 'yml', 'yaml',
]);

// Curated public web-development repository corpus for automated public-source comparison
export const PUBLIC_REPOSITORY_CORPUS: ComparisonCorpusEntry[] = [
  {
    id: 'pub-mdn-portfolio-grid',
    sourceType: 'public_repository',
    sourceLabel: 'mdn/learning-area',
    sourceDetail: 'css/css-layout/grids/responsive-portfolio.css',
    sourceUrl: 'https://github.com/mdn/learning-area',
    documents: [
      {
        filename: 'responsive-portfolio.css',
        content: `
          .portfolio-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
            gap: 1.5rem;
            max-width: 1200px;
            margin: 0 auto;
            padding: 1.5rem;
          }
          .skip-link {
            position: absolute;
            top: -40px;
            left: 0;
            background: #000;
            color: #fff;
            padding: 8px;
            z-index: 100;
          }
          .skip-link:focus { top: 0; }
        `,
      },
    ],
  },
  {
    id: 'pub-w3c-aria-dialog',
    sourceType: 'public_repository',
    sourceLabel: 'w3c/aria-practices',
    sourceDetail: 'content/patterns/dialog-modal/examples/js/dialog.js',
    sourceUrl: 'https://github.com/w3c/aria-practices',
    documents: [
      {
        filename: 'dialog.js',
        content: `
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
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }
          }
        `,
      },
    ],
  },
  {
    id: 'pub-express-auth-middleware',
    sourceType: 'public_repository',
    sourceLabel: 'expressjs/express-examples',
    sourceDetail: 'examples/auth/middleware/requireAuth.ts',
    sourceUrl: 'https://github.com/expressjs/express',
    documents: [
      {
        filename: 'requireAuth.ts',
        content: `
          export function requireBearerAuth(req, res, next) {
            const authHeader = req.headers.authorization || '';
            if (!authHeader.startsWith('Bearer ')) {
              return res.status(401).json({ error: 'Missing bearer token' });
            }
            const token = authHeader.slice(7).trim();
            if (!token) {
              return res.status(401).json({ error: 'Invalid authorization header' });
            }
            req.accessToken = token;
            return next();
          }
        `,
      },
    ],
  },
  {
    id: 'pub-react-rest-client',
    sourceType: 'public_repository',
    sourceLabel: 'vercel/next-learn',
    sourceDetail: 'dashboard/final-example/app/lib/data.ts',
    sourceUrl: 'https://github.com/vercel/next-learn',
    documents: [
      {
        filename: 'restClient.ts',
        content: `
          export async function fetchWithRetry(url, options = {}, retries = 2) {
            for (let attempt = 0; attempt <= retries; attempt++) {
              try {
                const response = await fetch(url, options);
                if (!response.ok) {
                  throw new Error('Request failed with status ' + response.status);
                }
                return await response.json();
              } catch (err) {
                if (attempt === retries) throw err;
                await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
              }
            }
          }
        `,
      },
    ],
  },
];

export function normalizeCodeAndText(input: string): string {
  return input
    // strip single-line & multi-line comments
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/.*$/gm, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(input: string): string[] {
  const normalized = normalizeCodeAndText(input);
  if (!normalized) return [];
  return normalized.split(' ').filter((tok) => tok.length >= 2);
}

export function buildShingles(tokens: string[], k = 4): Set<string> {
  const shingles = new Set<string>();
  if (tokens.length === 0) return shingles;
  if (tokens.length < k) {
    shingles.add(tokens.join(' '));
    return shingles;
  }
  for (let i = 0; i <= tokens.length - k; i++) {
    shingles.add(tokens.slice(i, i + k).join(' '));
  }
  return shingles;
}

export function computeContainmentAndJaccard(
  targetShingles: Set<string>,
  referenceShingles: Set<string>
): { overlapCount: number; scorePercent: number; sampleShingles: string[] } {
  if (targetShingles.size === 0 || referenceShingles.size === 0) {
    return { overlapCount: 0, scorePercent: 0, sampleShingles: [] };
  }
  let overlapCount = 0;
  const sampleShingles: string[] = [];
  for (const s of targetShingles) {
    if (referenceShingles.has(s)) {
      overlapCount += 1;
      if (sampleShingles.length < 3) {
        sampleShingles.push(s);
      }
    }
  }
  if (overlapCount === 0) {
    return { overlapCount: 0, scorePercent: 0, sampleShingles: [] };
  }
  const containment = overlapCount / targetShingles.size;
  const unionSize = targetShingles.size + referenceShingles.size - overlapCount;
  const jaccard = unionSize > 0 ? overlapCount / unionSize : 0;
  // Blend containment (catching copied blocks inside larger submissions) and Jaccard
  const blended = containment * 0.72 + jaccard * 0.28;
  return {
    overlapCount,
    scorePercent: Math.min(100, Math.round(blended * 1000) / 10),
    sampleShingles,
  };
}

export function extractTextFromPdfBuffer(buffer: Uint8Array): string {
  // Lightweight readable-text extractor for uncompressed PDF text streams & literal strings
  const latin = new TextDecoder('latin1').decode(buffer);
  const parts: string[] = [];
  const parenRegex = /\(([^()\\]{4,300})\)/g;
  let match: RegExpExecArray | null;
  while ((match = parenRegex.exec(latin)) !== null) {
    const cleaned = match[1].replace(/[^\x20-\x7E]+/g, ' ').trim();
    if (cleaned.length >= 4 && /[a-zA-Z]{2,}/.test(cleaned)) {
      parts.push(cleaned);
    }
    if (parts.length >= 600) break;
  }
  if (parts.length > 0) {
    return parts.join(' ');
  }
  // Fallback: extract printable ASCII words if PDF is minimalist
  const asciiMatches = latin.match(/[A-Za-z][A-Za-z0-9_.\-/]{2,}/g) ?? [];
  return asciiMatches
    .filter((w) => !['obj', 'endobj', 'stream', 'endstream', 'xref', 'trailer', 'Type', 'Font', 'Page', 'Pages', 'Catalog'].includes(w))
    .slice(0, 800)
    .join(' ');
}

const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;

function isSafeArchiveEntryPath(entryPath: string): boolean {
  if (!entryPath || entryPath.length > 260) return false;
  if (entryPath.startsWith('/') || entryPath.startsWith('\\') || entryPath.includes('\0')) return false;
  const segments = entryPath.split(/[/\\]+/);
  return !segments.some((seg) => seg === '..' || seg === '.');
}

export function inspectAndExtractZip(buffer: Uint8Array): {
  entries: ZipEntrySummary[];
  documents: TextDocumentChunk[];
  rejectedReason?: string;
} {
  try {
    let totalBytes = 0;
    let entryCount = 0;
    let limitExceededReason: string | undefined;

    const unzipped = unzipSync(buffer, {
      filter(file) {
        if (file.name.endsWith('/') || file.name.startsWith('__MACOSX/')) return false;
        if (!isSafeArchiveEntryPath(file.name)) {
          limitExceededReason = 'Archive contains unsafe traversal path.';
          return false;
        }
        entryCount += 1;
        if (entryCount > MAX_ZIP_ENTRIES) {
          limitExceededReason = `Archive exceeds maximum of ${MAX_ZIP_ENTRIES} entries.`;
          return false;
        }
        if (file.originalSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
          limitExceededReason = `Archive entry exceeds ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES} bytes limit.`;
          return false;
        }
        totalBytes += file.originalSize;
        if (totalBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
          limitExceededReason = `Archive uncompressed total exceeds ${MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES} bytes limit.`;
          return false;
        }
        return true;
      },
    });

    if (limitExceededReason) {
      return { entries: [], documents: [], rejectedReason: limitExceededReason };
    }

    const entries: ZipEntrySummary[] = [];
    const documents: TextDocumentChunk[] = [];

    for (const [entryPath, data] of Object.entries(unzipped)) {
      if (entryPath.endsWith('/') || entryPath.startsWith('__MACOSX/')) continue;
      if (!isSafeArchiveEntryPath(entryPath)) continue;
      const ext = entryPath.split('.').pop()?.toLowerCase() ?? '';
      const isText = TEXT_EXTENSIONS.has(ext) && data.length <= 250_000;
      entries.push({
        path: entryPath,
        sizeBytes: data.length,
        isText,
      });
      if (isText && documents.length < 30) {
        const text = strFromU8(data, true);
        if (text.trim().length > 0) {
          documents.push({ filename: entryPath, content: text });
        }
      }
    }

    entries.sort((a, b) => a.path.localeCompare(b.path));
    return { entries, documents };
  } catch {
    return { entries: [], documents: [] };
  }
}

export function analyzeSubmissionSimilarity(params: {
  documents: TextDocumentChunk[];
  studentId: string;
  previousSubmissions: ComparisonCorpusEntry[];
  publicRepositories?: ComparisonCorpusEntry[];
}): SimilarityAnalysisResult {
  const {
    documents,
    studentId,
    previousSubmissions,
    publicRepositories = PUBLIC_REPOSITORY_CORPUS,
  } = params;

  const nonEmptyDocs = documents.filter((d) => tokenize(d.content).length > 0);
  if (nonEmptyDocs.length === 0) {
    return {
      overallScorePercent: 0,
      peerScorePercent: 0,
      publicRepoScorePercent: 0,
      filesAnalyzed: documents.length,
      matchedSources: [],
    };
  }

  // Union of all target shingles across submitted text/code files
  const allTargetShingles = new Set<string>();
  const docShingles = nonEmptyDocs.map((doc) => {
    const sh = buildShingles(tokenize(doc.content), 4);
    for (const s of sh) allTargetShingles.add(s);
    return { filename: doc.filename, shingles: sh };
  });

  // Exclude the same student's own prior versions from peer plagiarism score
  const peerCorpus = previousSubmissions.filter((entry) => entry.studentId !== studentId);
  const fullCorpus = [...peerCorpus, ...publicRepositories];

  const matchedSources: SimilarityMatchSource[] = [];
  const matchedPeerShingles = new Set<string>();
  const matchedPublicShingles = new Set<string>();
  const matchedAllShingles = new Set<string>();

  for (const entry of fullCorpus) {
    const refShingles = new Set<string>();
    for (const refDoc of entry.documents) {
      for (const s of buildShingles(tokenize(refDoc.content), 4)) {
        refShingles.add(s);
      }
    }

    const overallCheck = computeContainmentAndJaccard(allTargetShingles, refShingles);
    if (overallCheck.overlapCount === 0) continue;

    // Identify which submitted file matched strongest
    let topFile = nonEmptyDocs[0].filename;
    let topFileScore = 0;
    for (const ds of docShingles) {
      const check = computeContainmentAndJaccard(ds.shingles, refShingles);
      if (check.scorePercent > topFileScore) {
        topFileScore = check.scorePercent;
        topFile = ds.filename;
      }
    }

    for (const s of allTargetShingles) {
      if (refShingles.has(s)) {
        matchedAllShingles.add(s);
        if (entry.sourceType === 'previous_submission') {
          matchedPeerShingles.add(s);
        } else {
          matchedPublicShingles.add(s);
        }
      }
    }

    const effectiveScore = Math.max(overallCheck.scorePercent, Math.round(topFileScore * 0.85 * 10) / 10);
    if (effectiveScore >= 3) {
      matchedSources.push({
        id: `${entry.id}-${topFile}`,
        sourceType: entry.sourceType,
        sourceLabel: entry.sourceLabel,
        sourceDetail: entry.sourceDetail,
        sourceUrl: entry.sourceUrl,
        matchedFile: topFile,
        similarityPercent: Math.min(100, Math.round(effectiveScore * 10) / 10),
        matchedExcerpt: overallCheck.sampleShingles.join(' … '),
      });
    }
  }

  matchedSources.sort((a, b) => b.similarityPercent - a.similarityPercent);

  const denom = Math.max(1, allTargetShingles.size);
  const overallScorePercent = Math.min(
    100,
    Math.round((matchedAllShingles.size / denom) * 1000) / 10
  );
  const peerScorePercent = Math.min(
    100,
    Math.round((matchedPeerShingles.size / denom) * 1000) / 10
  );
  const publicRepoScorePercent = Math.min(
    100,
    Math.round((matchedPublicShingles.size / denom) * 1000) / 10
  );

  return {
    overallScorePercent,
    peerScorePercent,
    publicRepoScorePercent,
    filesAnalyzed: nonEmptyDocs.length,
    matchedSources: matchedSources.slice(0, 6),
  };
}

export function getSimilaritySeverity(scorePercent: number): {
  level: 'low' | 'moderate' | 'high';
  label: string;
} {
  if (scorePercent >= 45) return { level: 'high', label: 'High overlap' };
  if (scorePercent >= 20) return { level: 'moderate', label: 'Moderate overlap' };
  return { level: 'low', label: 'Low overlap' };
}
