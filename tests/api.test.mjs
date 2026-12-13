import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.JWT_SECRET = 'test-secret-key-minimum-32-characters-long-1234';

import { evaluateQuestionResponse } from '../src/shared/markingSchemes.mjs';
import { signAccessToken, verifyAccessToken, requirePermission } from '../src/middleware/auth.mjs';
import { normalizeStemHash } from '../src/routes/questions.mjs';
import { createApp } from '../src/app.mjs';

test('Marking scheme evaluates NEET (+4/-1), JEE Advanced partial credit, CBSE (+1/0), and Numerical tolerance', () => {
  const mcq = {
    format: 'SINGLE_CORRECT',
    options: [
      { id: 'o1', isCorrect: false },
      { id: 'o2', isCorrect: true },
    ],
  };
  assert.deepEqual(evaluateQuestionResponse(mcq, { selectedOptionIds: ['o2'] }, { marksCorrect: 4, marksWrong: -1 }), { result: 'CORRECT', marksAwarded: 4 });
  assert.deepEqual(evaluateQuestionResponse(mcq, { selectedOptionIds: ['o1'] }, { marksCorrect: 4, marksWrong: -1 }), { result: 'INCORRECT', marksAwarded: -1 });
  assert.deepEqual(evaluateQuestionResponse(mcq, { selectedOptionIds: [] }, { marksCorrect: 4, marksWrong: -1 }), { result: 'UNATTEMPTED', marksAwarded: 0 });
  assert.deepEqual(evaluateQuestionResponse(mcq, { selectedOptionIds: ['o1'] }, { marksCorrect: 1, marksWrong: 0, negativeEnabled: false }), { result: 'INCORRECT', marksAwarded: 0 });

  const multi = {
    format: 'MULTIPLE_CORRECT',
    options: [
      { id: 'a', isCorrect: true },
      { id: 'b', isCorrect: true },
      { id: 'c', isCorrect: false },
    ],
  };
  assert.deepEqual(
    evaluateQuestionResponse(multi, { selectedOptionIds: ['a'] }, { marksCorrect: 4, marksWrong: -2, marksPartial: 1 }),
    { result: 'PARTIAL', marksAwarded: 1 }
  );

  const num = { format: 'NUMERICAL', numericAnswer: 40.0, numericTolerance: 0.05 };
  assert.deepEqual(evaluateQuestionResponse(num, { numericValue: 40.03 }, { marksCorrect: 4, marksWrong: 0 }), { result: 'CORRECT', marksAwarded: 4 });
  assert.deepEqual(evaluateQuestionResponse(num, { numericValue: 41.0 }, { marksCorrect: 4, marksWrong: -1 }), { result: 'INCORRECT', marksAwarded: -1 });
});

test('JWT signing & RBAC permission middleware enforce least privilege', () => {
  const studentTok = signAccessToken({ id: 'u1', role: 'STUDENT', email: 's@test.in' });
  const decoded = verifyAccessToken(studentTok);
  assert.equal(decoded.sub, 'u1');
  assert.equal(decoded.role, 'STUDENT');

  const checkPublish = requirePermission('test:publish');
  const mockRes = () => {
    const out = { statusCode: 200, body: null };
    return {
      status(c) { out.statusCode = c; return this; },
      json(b) { out.body = b; return out; },
      _out: out,
    };
  };

  // Student blocked
  const res1 = mockRes();
  let nextCalled = false;
  checkPublish({ auth: { role: 'STUDENT' } }, res1, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res1._out.statusCode, 403);

  // Question Editor blocked from publishing tests
  const res2 = mockRes();
  checkPublish({ auth: { role: 'QUESTION_EDITOR' } }, res2, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res2._out.statusCode, 403);

  // Test Manager allowed
  const res3 = mockRes();
  checkPublish({ auth: { role: 'TEST_MANAGER' } }, res3, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test('Stem normalization detects duplicates regardless of whitespace and punctuation', () => {
  const h1 = normalizeStemHash('Find the HCF and LCM of 26 and 91!');
  const h2 = normalizeStemHash('  find   the hcf and lcm of 26 and 91  ');
  assert.equal(h1, h2);
});

test('Express app serves /api/v1/health, /.netlify/functions/api/v1/health, and Publisher Portal index.html', async () => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  const fetchText = (p) => new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${p}`, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, data }));
    }).on('error', reject);
  });

  const h1 = await fetchText('/api/v1/health');
  assert.equal(h1.status, 200);
  assert.equal(JSON.parse(h1.data).ok, true);

  const h2 = await fetchText('/.netlify/functions/api/v1/health');
  assert.equal(h2.status, 200);
  assert.equal(JSON.parse(h2.data).ok, true);

  const portal = await fetchText('/');
  assert.equal(portal.status, 200);
  assert.match(portal.data, /AQZS Education/);

  await new Promise((resolve) => server.close(resolve));
});
