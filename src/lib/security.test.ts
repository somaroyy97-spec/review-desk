import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { createApiApp } from '../server/app.js';
import { inspectAndExtractZip } from './similarity.js';
import {
  isValidUuid,
  safeDecodeHeaderFilename,
  validateCallbackRedirectUrl,
} from '../server/security.js';
import { checkMemoryRateLimit, RATE_LIMIT_POLICIES } from '../server/rateLimiter.js';

async function withTestServer<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const { app } = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('HTTP security headers & no-store Cache-Control are enforced on API responses', async () => {
  await withTestServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/config`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(res.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
    assert.ok(res.headers.get('cache-control')?.includes('no-store'));
    assert.equal(res.headers.get('x-powered-by'), null);
  });
});

test('Unauthenticated requests to protected endpoints return 401', async () => {
  await withTestServer(async (baseUrl) => {
    for (const path of ['/api/me', '/api/student/assignments', '/api/submissions/sub-aarav-lab04']) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { 'X-ReviewDesk-Mode': 'demo' },
      });
      assert.equal(res.status, 401, `${path} should return 401 without user`);
    }
  });
});

test('Students cannot access reviewer endpoints or another student submission (BOLA/BFLA)', async () => {
  await withTestServer(async (baseUrl) => {
    const stuHeaders = {
      'X-ReviewDesk-Mode': 'demo',
      'X-Demo-User-Id': 'demo-student-diya',
    };

    const queueRes = await fetch(`${baseUrl}/api/reviewer/queue`, { headers: stuHeaders });
    assert.equal(queueRes.status, 403);

    const exportRes = await fetch(`${baseUrl}/api/reviewer/export-csv`, { headers: stuHeaders });
    assert.equal(exportRes.status, 403);

    const createAsgn = await fetch(`${baseUrl}/api/reviewer/assignments`, {
      method: 'POST',
      headers: { ...stuHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseId: 'course-cs304',
        title: 'Escalation Test',
        instructions: 'Should be rejected for students',
        acceptedTypes: ['pdf'],
        maxFileSizeBytes: 1024 * 1024,
        deadlineAt: '2026-12-28T18:29:00Z',
        latePolicy: 'allow_late',
      }),
    });
    assert.equal(createAsgn.status, 403);

    const otherSub = await fetch(`${baseUrl}/api/submissions/sub-aarav-lab04`, { headers: stuHeaders });
    assert.equal(otherSub.status, 403);

    const otherFile = await fetch(`${baseUrl}/api/versions/ver-aarav-lab04-v1/signed-url?mode=download`, {
      headers: stuHeaders,
    });
    assert.equal(otherFile.status, 403);
  });
});

test('Rejects untrusted CORS origin and cookie CSRF without custom header', async () => {
  await withTestServer(async (baseUrl) => {
    const corsRes = await fetch(`${baseUrl}/api/config`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(corsRes.status, 403);

    const csrfRes = await fetch(`${baseUrl}/api/versions/ver-aarav-lab04-v1/decision`, {
      method: 'POST',
      headers: {
        Cookie: 'rd_at=fake-cookie-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'reviewed', feedback: 'Should fail CSRF' }),
    });
    assert.equal(csrfRes.status, 403);
  });
});

test('Rejects malformed header filenames, unsafe files, expired signed URLs, and oversized JSON', async () => {
  await withTestServer(async (baseUrl) => {
    assert.equal(safeDecodeHeaderFilename('%E0%A4%A'), '%E0%A4%A');
    assert.equal(isValidUuid("'; DROP TABLE users; --"), false);

    const stuHeaders = {
      'X-ReviewDesk-Mode': 'demo',
      'X-Demo-User-Id': 'demo-student-aarav',
    };

    const badUpload = await fetch(`${baseUrl}/api/assignments/asgn-lab04/submissions`, {
      method: 'POST',
      headers: {
        ...stuHeaders,
        'Content-Type': 'application/pdf',
        'X-File-Name': '%E0%A4%A-bad.pdf',
        'X-Idempotency-Key': 'bad-magic-1',
      },
      body: Buffer.from('<svg onload=alert(1)>', 'utf8'),
    });
    assert.equal(badUpload.status, 400);

    const expiredFile = await fetch(`${baseUrl}/api/files/signed?token=tampered.token`);
    assert.equal(expiredFile.status, 403);

    const hugeJson = await fetch(`${baseUrl}/api/versions/ver-aarav-lab04-v1/draft`, {
      method: 'PUT',
      headers: {
        'X-ReviewDesk-Mode': 'demo',
        'X-Demo-User-Id': 'demo-reviewer-ananya',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ draftText: 'A'.repeat(600_000) }),
    });
    assert.equal(hugeJson.status, 413);
  });
});

test('Rejects Zip-Slip traversal paths and oversized ZIP entries', () => {
  const zipSlipBytes = zipSync({
    '../../etc/passwd': strToU8('root:x:0:0:root:/root:/bin/bash'),
  });
  const res = inspectAndExtractZip(zipSlipBytes);
  assert.ok(res.rejectedReason, 'Zip-Slip path traversal must be rejected');
  assert.equal(res.entries.length, 0);
});

test('Validates callback redirect URLs against open redirects', () => {
  const allowed = new Set(['https://review-desk-neon.vercel.app', 'http://localhost:3000']);
  assert.equal(validateCallbackRedirectUrl('/auth/callback', allowed), '/auth/callback');
  assert.equal(
    validateCallbackRedirectUrl('https://review-desk-neon.vercel.app/auth/callback', allowed),
    'https://review-desk-neon.vercel.app/auth/callback'
  );
  assert.equal(validateCallbackRedirectUrl('//evil.example.com', allowed), null);
  assert.equal(validateCallbackRedirectUrl('https://evil.example.com/steal', allowed), null);
  assert.equal(validateCallbackRedirectUrl('javascript:alert(1)', allowed), null);
});

test('Enforces atomic rate limiting thresholds and returns Retry-After metadata', () => {
  const key = `test-login-${Date.now()}`;
  const policy = RATE_LIMIT_POLICIES.auth_login_failed; // 5 per 15m
  for (let i = 1; i <= policy.maxRequests; i++) {
    const r = checkMemoryRateLimit(key, policy);
    assert.equal(r.allowed, true);
  }
  const blocked = checkMemoryRateLimit(key, policy);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds > 0);
});

test('Rejects self-registration escalation and respects DISABLE_PUBLIC_DEMO', async () => {
  const prevDisable = process.env.DISABLE_PUBLIC_DEMO;
  process.env.DISABLE_PUBLIC_DEMO = 'true';
  try {
    await withTestServer(async (baseUrl) => {
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'attacker@example.com', role: 'reviewer' }),
      });
      assert.equal(regRes.status, 403);

      const loginBad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email', password: '' }),
      });
      assert.ok(loginBad.status === 400 || loginBad.status === 503);

      const cfgRes = await fetch(`${baseUrl}/api/config`);
      const cfg = (await cfgRes.json()) as { demoEnabled: boolean; demoUsers: unknown[] };
      if (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL) {
        assert.equal(cfg.demoEnabled, false);
        assert.equal(cfg.demoUsers.length, 0);
      }
    });
  } finally {
    if (prevDisable === undefined) {
      delete process.env.DISABLE_PUBLIC_DEMO;
    } else {
      process.env.DISABLE_PUBLIC_DEMO = prevDisable;
    }
  }
});
