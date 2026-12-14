import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth, requireAuth, requirePermission, recordAdminAudit } from '../middleware/auth.mjs';
import { checkUserExamEntitlement } from './billing.mjs';
import { evaluateQuestionResponse } from '../shared/markingSchemes.mjs';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const router = Router();

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

router.get('/', optionalAuth, async (req, res) => {
  try {
    const prisma = await db();
    const isAdmin = ['SUPER_ADMIN', 'PUBLISHER_MANAGER', 'TEST_MANAGER', 'SUPPORT_VIEWER'].includes(req.auth?.role);
    const where = isAdmin ? {} : { status: { in: ['PUBLISHED', 'SCHEDULED'] } };
    if (req.query.examOrBoardId) where.examOrBoardId = String(req.query.examOrBoardId);

    const tests = await prisma.mockTest.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        examOrBoard: { select: { id: true, key: true, name: true, shortName: true } },
        classOrGroup: { select: { id: true, key: true, name: true } },
        subject: { select: { id: true, name: true } },
        sections: { orderBy: { displayOrder: 'asc' } },
      },
    });
    return res.json({ mockTests: tests });
  } catch (err) {
    console.error('[mock-tests] GET error:', err.message);
    return res.status(500).json({ error: err.message, mockTests: [] });
  }
});

const createMockTestSchema = z.object({
  title: z.string().min(3),
  description: z.string().optional(),
  instructions: z.string().optional(),
  bannerImageUrl: z.string().url().nullable().optional(),
  examOrBoardId: z.string(),
  classOrGroupId: z.string().nullable().optional(),
  subjectId: z.string().nullable().optional(),
  chapterIds: z.array(z.string()).default([]),
  topicIds: z.array(z.string()).default([]),
  durationMinutes: z.number().int().min(1).max(360),
  defaultMarksCorrect: z.number().default(4),
  defaultMarksWrong: z.number().default(-1),
  shuffleQuestions: z.boolean().default(false),
  shuffleOptions: z.boolean().default(false),
  status: z.enum(['DRAFT', 'IN_REVIEW', 'SCHEDULED', 'PUBLISHED']).default('DRAFT'),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
  attemptLimit: z.number().int().min(1).nullable().optional(),
  accessTier: z.enum(['FREE', 'PLAN_INCLUDED', 'PAID_SINGLE']).default('FREE'),
  requiredPlanIds: z.array(z.string()).default([]),
  answerReleaseRule: z.enum([
    'IMMEDIATE_AFTER_SUBMIT',
    'AFTER_TEST_WINDOW_ENDS',
    'MANUAL_PUBLISHER_RELEASE',
    'NEVER_ANSWERS_ONLY_SCORE',
  ]).default('IMMEDIATE_AFTER_SUBMIT'),
  isFeatured: z.boolean().default(true),
  questionIds: z.array(z.string()).min(1),
  createAnnouncement: z.boolean().default(false),
  sendPush: z.boolean().default(false),
});

router.post('/', requireAuth, requirePermission('test:write'), async (req, res) => {
  const prisma = await db();
  const parsed = createMockTestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid mock test payload', details: parsed.error.flatten() });

  const d = parsed.data;
  if (d.status === 'PUBLISHED' && !['SUPER_ADMIN', 'PUBLISHER_MANAGER', 'TEST_MANAGER'].includes(req.auth.role)) {
    return res.status(403).json({ error: 'Insufficient permission to publish test' });
  }

  const slug = `${d.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}-${Date.now().toString(36)}`;
  const now = new Date();

  const mockTest = await prisma.$transaction(async (tx) => {
    const created = await tx.mockTest.create({
      data: {
        title: d.title,
        slug,
        description: d.description || null,
        instructions: d.instructions || null,
        bannerImageUrl: d.bannerImageUrl || null,
        examOrBoardId: d.examOrBoardId,
        classOrGroupId: d.classOrGroupId || null,
        subjectId: d.subjectId || null,
        chapterIds: d.chapterIds,
        topicIds: d.topicIds,
        durationMinutes: d.durationMinutes,
        totalQuestions: d.questionIds.length,
        totalMarks: d.questionIds.length * d.defaultMarksCorrect,
        defaultMarksCorrect: d.defaultMarksCorrect,
        defaultMarksWrong: d.defaultMarksWrong,
        shuffleQuestions: d.shuffleQuestions,
        shuffleOptions: d.shuffleOptions,
        status: d.status,
        publishImmediately: d.status === 'PUBLISHED',
        startsAt: d.startsAt ? new Date(d.startsAt) : now,
        endsAt: d.endsAt ? new Date(d.endsAt) : null,
        attemptLimit: d.attemptLimit ?? null,
        accessTier: d.accessTier,
        requiredPlanIds: d.requiredPlanIds,
        answerReleaseRule: d.answerReleaseRule,
        isFeatured: d.isFeatured,
        createdById: req.auth.sub,
        publishedById: d.status === 'PUBLISHED' ? req.auth.sub : null,
        publishedAt: d.status === 'PUBLISHED' ? now : null,
        sections: {
          create: [{
            code: 'A',
            name: 'Main Section',
            subjectId: d.subjectId || null,
            questionCount: d.questionIds.length,
            marksCorrect: d.defaultMarksCorrect,
            marksWrong: d.defaultMarksWrong,
            negativeEnabled: d.defaultMarksWrong !== 0,
            displayOrder: 0,
          }],
        },
        questions: {
          create: d.questionIds.map((questionId, idx) => ({
            questionId,
            sectionCode: 'A',
            position: idx,
            marksCorrect: d.defaultMarksCorrect,
            marksWrong: d.defaultMarksWrong,
          })),
        },
      },
      include: { questions: true, sections: true },
    });

    if (d.createAnnouncement && d.status === 'PUBLISHED') {
      await tx.announcement.create({
        data: {
          title: `New Mock Test: ${created.title}`,
          shortDescription: `${created.totalQuestions} questions · ${created.durationMinutes} min · ${created.totalMarks} marks.`,
          fullMessage: created.description || created.instructions || 'Tap to attempt now.',
          bannerImageUrl: created.bannerImageUrl,
          actionLabel: 'View Test',
          deepLinkRoute: `aqzs://mock-test/${created.id}`,
          targetAudienceJson: { allUsers: false, examIds: [created.examOrBoardId] },
          status: 'PUBLISHED',
          publishAt: now,
          expiresAt: created.endsAt,
          sendPush: d.sendPush,
          priority: 10,
          createdById: req.auth.sub,
        },
      });
    }
    return created;
  });

  await recordAdminAudit(req, {
    action: `MOCK_TEST_${mockTest.status}`,
    resourceType: 'MockTest',
    resourceId: mockTest.id,
    summary: `Created mock test "${mockTest.title}" (${mockTest.totalQuestions} Qs, status=${mockTest.status}).`,
  });

  return res.status(201).json({ mockTest });
});

router.post('/:id/replace', requireAuth, requirePermission('test:publish'), async (req, res) => {
  const prisma = await db();
  const parsed = createMockTestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid replacement test payload', details: parsed.error.flatten() });

  const oldTest = await prisma.mockTest.findUnique({ where: { id: req.params.id } });
  if (!oldTest) return res.status(404).json({ error: 'Test to replace not found' });

  const d = parsed.data;
  const slug = `${d.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}-${Date.now().toString(36)}`;
  const now = new Date();

  const { archivedTest, newTest } = await prisma.$transaction(async (tx) => {
    const archivedTest = await tx.mockTest.update({
      where: { id: req.params.id },
      data: { status: 'ARCHIVED' },
    });

    const created = await tx.mockTest.create({
      data: {
        title: d.title,
        slug,
        description: d.description || null,
        instructions: d.instructions || null,
        bannerImageUrl: d.bannerImageUrl || null,
        examOrBoardId: oldTest.examOrBoardId,
        classOrGroupId: d.classOrGroupId || oldTest.classOrGroupId || null,
        subjectId: d.subjectId || null,
        chapterIds: d.chapterIds,
        topicIds: d.topicIds,
        durationMinutes: d.durationMinutes,
        totalQuestions: d.questionIds.length,
        totalMarks: d.questionIds.length * d.defaultMarksCorrect,
        defaultMarksCorrect: d.defaultMarksCorrect,
        defaultMarksWrong: d.defaultMarksWrong,
        shuffleQuestions: d.shuffleQuestions,
        shuffleOptions: d.shuffleOptions,
        status: 'PUBLISHED',
        publishImmediately: true,
        startsAt: d.startsAt ? new Date(d.startsAt) : now,
        endsAt: d.endsAt ? new Date(d.endsAt) : null,
        attemptLimit: d.attemptLimit ?? null,
        accessTier: d.accessTier,
        requiredPlanIds: d.requiredPlanIds,
        answerReleaseRule: d.answerReleaseRule,
        isFeatured: d.isFeatured,
        createdById: req.auth.sub,
        publishedById: req.auth.sub,
        publishedAt: now,
        sections: {
          create: [{
            code: 'A',
            name: 'Main Section',
            subjectId: d.subjectId || null,
            questionCount: d.questionIds.length,
            marksCorrect: d.defaultMarksCorrect,
            marksWrong: d.defaultMarksWrong,
            negativeEnabled: d.defaultMarksWrong !== 0,
            displayOrder: 0,
          }],
        },
        questions: {
          create: d.questionIds.map((questionId, idx) => ({
            questionId,
            sectionCode: 'A',
            position: idx,
            marksCorrect: d.defaultMarksCorrect,
            marksWrong: d.defaultMarksWrong,
          })),
        },
      },
      include: { questions: true, sections: true },
    });

    return { archivedTest, newTest: created };
  });

  await recordAdminAudit(req, {
    action: 'MOCK_TEST_REPLACED',
    resourceType: 'MockTest',
    resourceId: newTest.id,
    summary: `Replaced "${archivedTest.title}" (archived) with "${newTest.title}" (${newTest.totalQuestions} Qs) for examOrBoardId=${oldTest.examOrBoardId}. No app re-upload needed.`,
  });

  return res.status(201).json({ archivedTest: { id: archivedTest.id, status: 'ARCHIVED' }, newTest });
});

router.patch('/:id/status', requireAuth, requirePermission('test:publish'), async (req, res) => {
  const prisma = await db();
  const schema = z.object({
    status: z.enum(['DRAFT', 'IN_REVIEW', 'SCHEDULED', 'PUBLISHED', 'PAUSED', 'EXPIRED', 'ARCHIVED']),
    answersReleasedAt: z.string().datetime().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid status update' });

  const test = await prisma.mockTest.update({
    where: { id: req.params.id },
    data: {
      status: parsed.data.status,
      publishedAt: parsed.data.status === 'PUBLISHED' ? new Date() : undefined,
      publishedById: parsed.data.status === 'PUBLISHED' ? req.auth.sub : undefined,
      answersReleasedAt: parsed.data.answersReleasedAt ? new Date(parsed.data.answersReleasedAt) : undefined,
    },
  });

  await recordAdminAudit(req, {
    action: 'MOCK_TEST_STATUS_UPDATED',
    resourceType: 'MockTest',
    resourceId: test.id,
    summary: `Changed "${test.title}" status to ${test.status}.`,
  });

  return res.json({ mockTest: test });
});

// ── Student Mock Test Attempt Engine ────────────────────────────────────────

router.post('/:id/attempts/start', optionalAuth, async (req, res) => {
  const prisma = await db();
  const deviceId = String(req.body.deviceId || req.headers['x-device-id'] || 'android-default');
  const userId = req.auth?.sub || null;
  const test = await prisma.mockTest.findUnique({
    where: { id: req.params.id },
    include: {
      questions: {
        orderBy: { position: 'asc' },
        include: { question: { include: { options: { orderBy: { position: 'asc' } }, passage: true } } },
      },
      sections: true,
    },
  });

  if (!test || test.status !== 'PUBLISHED') {
    return res.status(404).json({ error: 'Mock test is not currently published' });
  }

  const now = new Date();
  if (test.startsAt && now < test.startsAt) {
    return res.status(403).json({ error: 'Mock test has not started yet', startsAt: test.startsAt });
  }
  if (test.endsAt && now > test.endsAt) {
    return res.status(403).json({ error: 'Mock test window has ended' });
  }

  // For unauthenticated users, allow free access to all tests
  if (userId) {
    const entitlement = await checkUserExamEntitlement(userId, test.examOrBoardId, test.accessTier, test.requiredPlanIds);
    if (!entitlement.allowed) {
      return res.status(403).json({ error: 'Subscription required for this mock test', reason: entitlement.reason });
    }
  }

  const existingActive = userId ? await prisma.testAttempt.findFirst({
    where: { mockTestId: test.id, userId, status: 'ACTIVE' },
    include: { responses: { orderBy: { questionOrder: 'asc' } } },
  }) : null;

  if (existingActive) {
    if (now > existingActive.expiresAt) {
      return res.status(409).json({ error: 'Previous attempt expired; please submit or request auto-evaluation.' });
    }
    const updatedAttempt = await prisma.testAttempt.update({
      where: { id: existingActive.id },
      data: { activeDeviceId: deviceId, lastHeartbeatAt: now },
      include: { responses: { orderBy: { questionOrder: 'asc' } } },
    });
    return res.json({
      resumed: true,
      attempt: updatedAttempt,
      serverNow: now.toISOString(),
      questions: stripCorrectAnswers(test.questions.map((item) => item.question)),
    });
  }

  const pastCount = userId ? await prisma.testAttempt.count({
    where: { mockTestId: test.id, userId },
  }) : 0;
  if (userId && test.attemptLimit && pastCount >= test.attemptLimit) {
    return res.status(403).json({ error: `Attempt limit (${test.attemptLimit}) reached for this test.` });
  }

  const expiresAt = new Date(now.getTime() + test.durationMinutes * 60_000);
  const orderedItems = test.shuffleQuestions ? shuffleArray(test.questions) : test.questions;

  const attempt = await prisma.testAttempt.create({
    data: {
      mockTestId: test.id,
      userId,
      attemptNumber: pastCount + 1,
      status: 'ACTIVE',
      activeDeviceId: deviceId,
      startedAt: now,
      expiresAt,
      maxScore: test.totalMarks,
      responses: {
        create: orderedItems.map((item, idx) => ({
          questionId: item.questionId,
          questionOrder: idx,
          optionOrderJson: test.shuffleOptions
            ? shuffleArray(item.question.options.map((o) => o.id))
            : item.question.options.map((o) => o.id),
          status: 'NOT_VISITED',
        })),
      },
    },
    include: { responses: { orderBy: { questionOrder: 'asc' } } },
  });

  return res.status(201).json({
    resumed: false,
    attempt,
    serverNow: now.toISOString(),
    questions: stripCorrectAnswers(orderedItems.map((item) => item.question)),
  });
});

router.put('/attempts/:attemptId/responses', requireAuth, async (req, res) => {
  const prisma = await db();
  const schema = z.object({
    deviceId: z.string().optional(),
    updates: z.array(z.object({
      questionId: z.string(),
      selectedOptionIds: z.array(z.string()).optional(),
      numericValue: z.number().nullable().optional(),
      status: z.enum(['NOT_VISITED', 'NOT_ANSWERED', 'ANSWERED', 'MARKED_FOR_REVIEW', 'ANSWERED_AND_MARKED']),
      timeSpentMs: z.number().int().min(0).optional(),
      visitCount: z.number().int().min(0).optional(),
    })).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid response batch' });

  const attempt = await prisma.testAttempt.findUnique({ where: { id: req.params.attemptId } });
  if (!attempt || attempt.userId !== req.auth.sub) return res.status(404).json({ error: 'Attempt not found' });
  if (attempt.status !== 'ACTIVE') return res.status(409).json({ error: 'Attempt is no longer active' });

  if (parsed.data.deviceId && attempt.activeDeviceId && parsed.data.deviceId !== attempt.activeDeviceId) {
    return res.status(409).json({ error: 'Session moved to another device', code: 'SESSION_MOVED' });
  }

  const now = new Date();
  if (now > new Date(attempt.expiresAt.getTime() + 15_000)) {
    return res.status(409).json({ error: 'Test time has expired', code: 'TIME_EXPIRED' });
  }

  await prisma.$transaction(
    parsed.data.updates.map((u) =>
      prisma.attemptResponse.update({
        where: { attemptId_questionId: { attemptId: attempt.id, questionId: u.questionId } },
        data: {
          selectedOptionIds: u.selectedOptionIds ?? undefined,
          numericValue: u.numericValue !== undefined ? u.numericValue : undefined,
          status: u.status,
          timeSpentMs: u.timeSpentMs ?? undefined,
          visitCount: u.visitCount ?? undefined,
        },
      })
    )
  );

  await prisma.testAttempt.update({ where: { id: attempt.id }, data: { lastHeartbeatAt: now } });
  return res.json({ ok: true, syncedCount: parsed.data.updates.length, serverNow: now.toISOString() });
});

router.post('/attempts/:attemptId/submit', optionalAuth, async (req, res) => {
  const prisma = await db();
  const idempKey = req.body.submissionIdempKey ? String(req.body.submissionIdempKey) : null;
  const userId = req.auth?.sub || null;
  if (idempKey) {
    const existingByIdemp = await prisma.testAttempt.findUnique({
      where: { submissionIdempKey: idempKey },
      include: { responses: true },
    });
    if (existingByIdemp) {
      return res.json({ ok: true, deduplicated: true, attempt: existingByIdemp });
    }
  }

  const attempt = await prisma.testAttempt.findUnique({
    where: { id: req.params.attemptId },
    include: {
      responses: { orderBy: { questionOrder: 'asc' } },
      mockTest: {
        include: {
          sections: true,
          questions: { include: { question: { include: { options: true, taxonomies: true } } } },
        },
      },
    },
  });

  if (!attempt || attempt.userId !== req.auth.sub) return res.status(404).json({ error: 'Attempt not found' });
  if (attempt.status !== 'ACTIVE') return res.json({ ok: true, alreadySubmitted: true, attempt });

  const questionMap = new Map(attempt.mockTest.questions.map((mq) => [mq.questionId, mq]));
  const sectionMap = new Map(attempt.mockTest.sections.map((s) => [s.code, s]));

  let score = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  const subjectStats = {};

  const gradedUpdates = [];
  for (const resp of attempt.responses) {
    const mq = questionMap.get(resp.questionId);
    if (!mq) continue;
    const sectionRule = sectionMap.get(mq.sectionCode) || {
      marksCorrect: mq.marksCorrect ?? attempt.mockTest.defaultMarksCorrect,
      marksWrong: mq.marksWrong ?? attempt.mockTest.defaultMarksWrong,
    };

    const evalRes = evaluateQuestionResponse(mq.question, resp, sectionRule);
    score += evalRes.marksAwarded;
    if (evalRes.result === 'CORRECT') correctCount++;
    else if (evalRes.result === 'INCORRECT') incorrectCount++;
    else if (evalRes.result === 'UNATTEMPTED') unansweredCount++;

    const subjId = mq.question.taxonomies[0]?.subjectId || 'general';
    if (!subjectStats[subjId]) subjectStats[subjId] = { correct: 0, incorrect: 0, unattempted: 0, marks: 0 };
    subjectStats[subjId].marks += evalRes.marksAwarded;
    if (evalRes.result === 'CORRECT') subjectStats[subjId].correct++;
    else if (evalRes.result === 'INCORRECT') subjectStats[subjId].incorrect++;
    else subjectStats[subjId].unattempted++;

    gradedUpdates.push(
      prisma.attemptResponse.update({
        where: { id: resp.id },
        data: { result: evalRes.result, marksAwarded: evalRes.marksAwarded },
      })
    );
  }

  const submittedAt = new Date();
  const timeTakenSec = Math.max(0, Math.round((submittedAt.getTime() - attempt.startedAt.getTime()) / 1000));

  const [, finalAttempt] = await prisma.$transaction([
    ...gradedUpdates,
    prisma.testAttempt.update({
      where: { id: attempt.id },
      data: {
        status: req.body.autoSubmitted ? 'AUTO_SUBMITTED' : 'SUBMITTED',
        submittedAt,
        submissionIdempKey: idempKey || undefined,
        score,
        correctCount,
        incorrectCount,
        unansweredCount,
        timeTakenSec,
        analyticsJson: { subjectStats },
      },
      include: { responses: { orderBy: { questionOrder: 'asc' } } },
    }),
  ]);

  const showAnswers = canReleaseAnswers(attempt.mockTest, submittedAt);
  return res.json({
    ok: true,
    attempt: finalAttempt,
    answersReleased: showAnswers,
    review: showAnswers
      ? attempt.mockTest.questions.map((mq) => ({
          questionId: mq.questionId,
          stem: mq.question.stem,
          explanation: mq.question.explanation,
          explanationImgUrl: mq.question.explanationImgUrl,
          correctOptionIds: mq.question.options.filter((o) => o.isCorrect).map((o) => o.id),
          numericAnswer: mq.question.numericAnswer,
        }))
      : null,
  });
});

router.get('/my-attempts', requireAuth, async (req, res) => {
  const prisma = await db();
  const attempts = await prisma.testAttempt.findMany({
    where: { userId: req.auth.sub },
    orderBy: { startedAt: 'desc' },
    include: { mockTest: { select: { id: true, title: true, examOrBoardId: true, totalMarks: true } } },
  });
  return res.json({ attempts });
});

function canReleaseAnswers(mockTest, now) {
  switch (mockTest.answerReleaseRule) {
    case 'IMMEDIATE_AFTER_SUBMIT':
      return true;
    case 'AFTER_TEST_WINDOW_ENDS':
      return Boolean(mockTest.endsAt && now >= mockTest.endsAt);
    case 'MANUAL_PUBLISHER_RELEASE':
      return Boolean(mockTest.answersReleasedAt && now >= mockTest.answersReleasedAt);
    default:
      return false;
  }
}

function stripCorrectAnswers(questions) {
  return questions.map((q) => ({
    id: q.id,
    format: q.format,
    difficulty: q.difficulty,
    stem: q.stem,
    stemImageUrl: q.stemImageUrl,
    assertionText: q.assertionText,
    reasonText: q.reasonText,
    passage: q.passage,
    options: (q.options || []).map(({ isCorrect, ...safeOpt }) => safeOpt),
  }));
}

export default router;
