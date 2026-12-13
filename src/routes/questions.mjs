import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth, requireAuth, requirePermission, recordAdminAudit } from '../middleware/auth.mjs';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const router = Router();

export function normalizeStemHash(stem) {
  const cleaned = String(stem || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9\s]/g, '');
  return crypto.createHash('sha256').update(cleaned).digest('hex').slice(0, 24);
}

router.get('/', optionalAuth, async (req, res) => {
  const prisma = await db();
  const {
    examOrBoardId,
    classOrGroupId,
    subjectId,
    chapterId,
    topicId,
    format,
    difficulty,
    mode = 'chapter',
    search,
    limit = '30',
    skip = '0',
  } = req.query;

  const isPublisher = ['SUPER_ADMIN', 'PUBLISHER_MANAGER', 'QUESTION_EDITOR', 'TEST_MANAGER', 'SUPPORT_VIEWER'].includes(req.auth?.role);
  const take = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
  const offset = Math.max(parseInt(skip, 10) || 0, 0);

  const where = {};
  if (!isPublisher) {
    where.status = 'PUBLISHED';
  } else if (req.query.status) {
    where.status = String(req.query.status);
  }
  if (format) where.format = String(format);
  if (difficulty) where.difficulty = String(difficulty);
  if (search) {
    where.stem = { contains: String(search), mode: 'insensitive' };
  }

  if (examOrBoardId || classOrGroupId || subjectId || chapterId || topicId) {
    where.taxonomies = {
      some: {
        ...(examOrBoardId ? { examOrBoardId: String(examOrBoardId) } : {}),
        ...(classOrGroupId ? { classOrGroupId: String(classOrGroupId) } : {}),
        ...(subjectId ? { subjectId: String(subjectId) } : {}),
        ...(chapterId ? { chapterId: String(chapterId) } : {}),
        ...(topicId ? { topicId: String(topicId) } : {}),
      },
    };
  }

  if (mode === 'bookmarked' && req.auth?.sub) {
    where.bookmarks = { some: { userId: req.auth.sub } };
  } else if (mode === 'incorrect' && req.auth?.sub) {
    const incorrectRows = await prisma.attemptResponse.findMany({
      where: { result: 'INCORRECT', attempt: { userId: req.auth.sub } },
      select: { questionId: true },
      distinct: ['questionId'],
      take: 200,
    });
    where.id = { in: incorrectRows.map((r) => r.questionId) };
  }

  const [questions, total] = await Promise.all([
    prisma.question.findMany({
      where,
      skip: offset,
      take,
      orderBy: { createdAt: 'desc' },
      include: {
        options: { orderBy: { position: 'asc' } },
        taxonomies: true,
        passage: true,
      },
    }),
    prisma.question.count({ where }),
  ]);

  return res.json({ questions, total, limit: take, skip: offset });
});

router.post('/:id/bookmark', requireAuth, async (req, res) => {
  const prisma = await db();
  const existing = await prisma.questionBookmark.findUnique({
    where: { userId_questionId: { userId: req.auth.sub, questionId: req.params.id } },
  });
  if (existing) {
    await prisma.questionBookmark.delete({
      where: { userId_questionId: { userId: req.auth.sub, questionId: req.params.id } },
    });
    return res.json({ bookmarked: false });
  }
  await prisma.questionBookmark.create({
    data: { userId: req.auth.sub, questionId: req.params.id },
  });
  return res.json({ bookmarked: true });
});

const imageRefSchema = z.string().refine(
  (v) => v.startsWith('https://') || v.startsWith('http://') || v.startsWith('data:image/'),
  { message: 'Image must be a valid URL or data:image URI' }
);

const createQuestionSchema = z.object({
  aqzsId: z.string().optional(),
  format: z.enum([
    'SINGLE_CORRECT',
    'MULTIPLE_CORRECT',
    'NUMERICAL',
    'ASSERTION_REASON',
    'MATCH_FOLLOWING',
    'PASSAGE_BASED',
    'DESCRIPTIVE_MARK_SCHEME',
  ]),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']).default('MEDIUM'),
  status: z.enum(['DRAFT', 'IN_REVIEW', 'APPROVED', 'PUBLISHED']).default('DRAFT'),
  stem: z.string().min(3),
  stemImageUrl: imageRefSchema.nullable().optional(),
  explanation: z.string().nullable().optional(),
  explanationImgUrl: imageRefSchema.nullable().optional(),
  numericAnswer: z.number().nullable().optional(),
  numericTolerance: z.number().nullable().optional(),
  decimalPlaces: z.number().int().nullable().optional(),
  assertionText: z.string().nullable().optional(),
  reasonText: z.string().nullable().optional(),
  assertionCorrectIdx: z.number().int().min(0).max(3).nullable().optional(),
  defaultMarks: z.number().default(4),
  defaultNegMarks: z.number().default(-1),
  sourceRef: z.string().optional(),
  options: z.array(z.object({
    label: z.string(),
    text: z.string(),
    imageUrl: z.string().url().nullable().optional(),
    isCorrect: z.boolean().default(false),
  })).default([]),
  taxonomies: z.array(z.object({
    examOrBoardId: z.string(),
    classOrGroupId: z.string(),
    subjectId: z.string(),
    chapterId: z.string().nullable().optional(),
    topicId: z.string().nullable().optional(),
  })).min(1),
  tags: z.array(z.string()).default([]),
});

router.post('/', requireAuth, requirePermission('question:write'), async (req, res) => {
  const prisma = await db();
  const parsed = createQuestionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid question payload', details: parsed.error.flatten() });

  const d = parsed.data;
  if (d.status === 'PUBLISHED' && !['SUPER_ADMIN', 'PUBLISHER_MANAGER'].includes(req.auth.role)) {
    return res.status(403).json({ error: 'Only Publisher Manager or Super Admin can publish directly.' });
  }

  const stemHash = normalizeStemHash(d.stem);
  const possibleDup = await prisma.question.findFirst({ where: { stemNormalizedHash: stemHash }, select: { id: true, aqzsId: true } });

  const question = await prisma.question.create({
    data: {
      aqzsId: d.aqzsId || null,
      format: d.format,
      difficulty: d.difficulty,
      status: d.status,
      stem: d.stem,
      stemNormalizedHash: stemHash,
      stemImageUrl: d.stemImageUrl || null,
      explanation: d.explanation || null,
      explanationImgUrl: d.explanationImgUrl || null,
      numericAnswer: d.numericAnswer ?? null,
      numericTolerance: d.numericTolerance ?? null,
      decimalPlaces: d.decimalPlaces ?? null,
      assertionText: d.assertionText || null,
      reasonText: d.reasonText || null,
      assertionCorrectIdx: d.assertionCorrectIdx ?? null,
      defaultMarks: d.defaultMarks,
      defaultNegMarks: d.defaultNegMarks,
      sourceRef: d.sourceRef || null,
      qualityFlags: possibleDup ? [`POSSIBLE_DUPLICATE:${possibleDup.id}`] : [],
      createdById: req.auth.sub,
      publishedAt: d.status === 'PUBLISHED' ? new Date() : null,
      options: {
        create: d.options.map((o, idx) => ({
          label: o.label,
          text: o.text,
          imageUrl: o.imageUrl || null,
          isCorrect: o.isCorrect,
          position: idx,
        })),
      },
      taxonomies: { create: d.taxonomies },
      tags: { create: d.tags.map((tag) => ({ tag })) },
    },
    include: { options: true, taxonomies: true },
  });

  await recordAdminAudit(req, {
    action: 'QUESTION_CREATED',
    resourceType: 'Question',
    resourceId: question.id,
    summary: `Created question (${question.format}, status=${question.status}).`,
  });

  return res.status(201).json({ question, duplicateWarning: possibleDup });
});

router.patch('/:id', requireAuth, requirePermission('question:write'), async (req, res) => {
  const prisma = await db();
  const existing = await prisma.question.findUnique({
    where: { id: req.params.id },
    include: { options: true, taxonomies: true },
  });
  if (!existing) return res.status(404).json({ error: 'Question not found' });

  const nextStatus = req.body.status;
  if (nextStatus === 'PUBLISHED' && !['SUPER_ADMIN', 'PUBLISHER_MANAGER'].includes(req.auth.role)) {
    return res.status(403).json({ error: 'Insufficient permission to publish question' });
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.questionVersion.create({
      data: {
        questionId: existing.id,
        version: existing.version,
        snapshot: existing,
        editedById: req.auth.sub,
        changeNote: req.body.changeNote || 'Updated via Publisher Portal',
      },
    });

    return tx.question.update({
      where: { id: existing.id },
      data: {
        stem: req.body.stem ?? existing.stem,
        stemNormalizedHash: req.body.stem ? normalizeStemHash(req.body.stem) : existing.stemNormalizedHash,
        explanation: req.body.explanation !== undefined ? req.body.explanation : existing.explanation,
        difficulty: req.body.difficulty ?? existing.difficulty,
        status: nextStatus ?? existing.status,
        publishedAt: nextStatus === 'PUBLISHED' ? new Date() : existing.publishedAt,
        version: { increment: 1 },
      },
      include: { options: true, taxonomies: true },
    });
  });

  await recordAdminAudit(req, {
    action: 'QUESTION_UPDATED',
    resourceType: 'Question',
    resourceId: updated.id,
    summary: `Updated question to v${updated.version} (status=${updated.status}).`,
  });

  return res.json({ question: updated });
});

router.post('/bulk-import', requireAuth, requirePermission('question:write'), async (req, res) => {
  const prisma = await db();
  const schema = z.object({
    sourceName: z.string().min(1),
    sourceFormat: z.enum(['CSV', 'XLSX', 'JSON']).default('JSON'),
    rows: z.array(z.record(z.any())).min(1).max(1000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid bulk import payload' });

  const { sourceName, sourceFormat, rows } = parsed.data;
  const accepted = [];
  const rejected = [];
  const duplicates = [];
  const seenHashes = new Set();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rowNo = i + 1;
    const stem = String(r.stem || r.question_text || r.text || '').trim();
    if (!stem) {
      rejected.push({ row: rowNo, reason: 'EMPTY_QUESTION_TEXT' });
      continue;
    }

    const hash = normalizeStemHash(stem);
    if (seenHashes.has(hash)) {
      duplicates.push({ row: rowNo, reason: 'DUPLICATE_IN_BATCH', stemPreview: stem.slice(0, 80) });
      continue;
    }
    seenHashes.add(hash);

    const existing = await prisma.question.findFirst({ where: { stemNormalizedHash: hash }, select: { id: true } });
    if (existing) {
      duplicates.push({ row: rowNo, reason: 'DUPLICATE_IN_DATABASE', existingId: existing.id, stemPreview: stem.slice(0, 80) });
      continue;
    }

    const format = r.format || 'SINGLE_CORRECT';
    const options = Array.isArray(r.options) ? r.options : [];
    const hasCorrect = format === 'NUMERICAL'
      ? r.numericAnswer !== null && r.numericAnswer !== undefined
      : options.some((o) => o.isCorrect);

    const flags = [];
    if (!hasCorrect) flags.push('MISSING_CORRECT_ANSWER');
    if (!r.explanation) flags.push('MISSING_EXPLANATION');
    if (stem.includes('[INCOMPLETE]')) flags.push('INCOMPLETE_STEM');

    if (!r.examOrBoardId || !r.classOrGroupId || !r.subjectId) {
      rejected.push({ row: rowNo, reason: 'MISSING_TAXONOMY_IDS' });
      continue;
    }

    accepted.push({ rowNo, r, stem, hash, format, options, flags });
  }

  const reportJson = {
    totalRows: rows.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    duplicateCount: duplicates.length,
    flaggedForReviewCount: accepted.filter((a) => a.flags.length > 0).length,
    rejected,
    duplicates,
  };

  const batch = await prisma.$transaction(async (tx) => {
    const b = await tx.importBatch.create({
      data: {
        sourceName,
        sourceFormat,
        status: rejected.length > 0 || duplicates.length > 0 ? 'REVIEW_REQUIRED' : 'IMPORTED',
        totalRows: rows.length,
        acceptedRows: accepted.length,
        rejectedRows: rejected.length,
        duplicateRows: duplicates.length,
        reportJson,
        uploadedById: req.auth.sub,
        completedAt: new Date(),
      },
    });

    for (const item of accepted) {
      await tx.question.create({
        data: {
          aqzsId: item.r.aqzsId || null,
          format: item.format,
          difficulty: item.r.difficulty || 'MEDIUM',
          status: item.flags.length ? 'IN_REVIEW' : 'DRAFT',
          stem: item.stem,
          stemNormalizedHash: item.hash,
          stemImageUrl: item.r.stemImageUrl || null,
          explanation: item.r.explanation || null,
          numericAnswer: item.r.numericAnswer ?? null,
          defaultMarks: Number(item.r.defaultMarks ?? 4),
          defaultNegMarks: Number(item.r.defaultNegMarks ?? -1),
          sourceRef: sourceName,
          importBatchId: b.id,
          qualityFlags: item.flags,
          createdById: req.auth.sub,
          options: {
            create: item.options.map((o, idx) => ({
              label: o.label || String.fromCharCode(65 + idx),
              text: String(o.text || ''),
              isCorrect: Boolean(o.isCorrect),
              position: idx,
            })),
          },
          taxonomies: {
            create: [{
              examOrBoardId: item.r.examOrBoardId,
              classOrGroupId: item.r.classOrGroupId,
              subjectId: item.r.subjectId,
              chapterId: item.r.chapterId || null,
              topicId: item.r.topicId || null,
            }],
          },
        },
      });
    }
    return b;
  });

  await recordAdminAudit(req, {
    action: 'BULK_IMPORT_EXECUTED',
    resourceType: 'ImportBatch',
    resourceId: batch.id,
    summary: `Imported ${accepted.length}/${rows.length} from ${sourceName} (${duplicates.length} dupes, ${rejected.length} rejected).`,
  });

  return res.status(201).json({ batch, report: reportJson });
});

export default router;
