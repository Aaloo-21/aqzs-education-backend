import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, recordAdminAudit } from '../middleware/auth.mjs';

const router = Router();

// Lazy prisma import helper
async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

// Public catalogue endpoint
router.get('/', async (req, res) => {
  try {
    const prisma = await db();
    const inc = req.query.includeInactive === 'true';
    const categories = await prisma.examCategory.findMany({
      where: inc ? { isArchived: false } : { isActive: true, isArchived: false },
      orderBy: { displayOrder: 'asc' },
      include: {
        exams: {
          where: inc ? { isArchived: false } : { isActive: true, isArchived: false },
          orderBy: { displayOrder: 'asc' },
          include: {
            classesOrGroups: {
              where: inc ? { isArchived: false } : { isActive: true, isArchived: false },
              orderBy: { displayOrder: 'asc' },
            },
          },
        },
      },
    });
    return res.json({ categories });
  } catch (err) {
    console.error('[catalogue] error:', err.message);
    return res.json({ categories: [] });
  }
});

router.post('/categories', requireAuth, requirePermission('catalogue:write'), async (req, res) => {
  const schema = z.object({
    id: z.string().min(2), slug: z.string().min(2), name: z.string().min(2),
    description: z.string().optional(),
    kind: z.enum(['ENTRANCE', 'SCHOOL_BOARD', 'STATE_BOARD', 'PUBLIC_SERVICE', 'CUSTOM']),
    accentColor: z.string().optional(), displayOrder: z.number().int().optional().default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid category', details: parsed.error.flatten() });
  const prisma = await db();
  const category = await prisma.examCategory.create({ data: parsed.data });
  await recordAdminAudit(req, { action: 'CATEGORY_CREATED', resourceType: 'ExamCategory', resourceId: category.id, summary: `Created exam category "${category.name}".` });
  return res.status(201).json({ category });
});

router.post('/exams', requireAuth, requirePermission('catalogue:write'), async (req, res) => {
  const schema = z.object({
    id: z.string().min(2), categoryId: z.string(), key: z.string().min(2),
    name: z.string().min(2), shortName: z.string().min(2),
    stateCode: z.string().nullable().optional(), countryCode: z.string().optional().default('IN'),
    description: z.string().optional(), defaultMarking: z.record(z.any()).optional(),
    displayOrder: z.number().int().optional().default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid exam/board', details: parsed.error.flatten() });
  const prisma = await db();
  const exam = await prisma.examOrBoard.create({ data: parsed.data });
  await recordAdminAudit(req, { action: 'EXAM_CREATED', resourceType: 'ExamOrBoard', resourceId: exam.id, summary: `Created exam "${exam.name}".` });
  return res.status(201).json({ exam });
});

router.patch('/exams/:id', requireAuth, requirePermission('catalogue:write'), async (req, res) => {
  const schema = z.object({
    name: z.string().min(2).optional(), shortName: z.string().min(2).optional(),
    displayOrder: z.number().int().optional(), isActive: z.boolean().optional(), isArchived: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid update payload' });
  const prisma = await db();
  const exam = await prisma.examOrBoard.update({ where: { id: req.params.id }, data: parsed.data });
  await recordAdminAudit(req, { action: 'EXAM_UPDATED', resourceType: 'ExamOrBoard', resourceId: exam.id, summary: `Updated exam "${exam.name}".` });
  return res.json({ exam });
});

router.post('/classes-or-groups', requireAuth, requirePermission('catalogue:write'), async (req, res) => {
  const schema = z.object({
    id: z.string().min(2), examOrBoardId: z.string().nullable().optional(),
    key: z.string().min(2), name: z.string().min(2), code: z.string().min(1),
    displayOrder: z.number().int().optional().default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid class/group', details: parsed.error.flatten() });
  const prisma = await db();
  const item = await prisma.classOrGroup.create({ data: parsed.data });
  await recordAdminAudit(req, { action: 'CLASS_OR_GROUP_CREATED', resourceType: 'ClassOrGroup', resourceId: item.id, summary: `Created class/group "${item.name}".` });
  return res.status(201).json({ classOrGroup: item });
});

router.post('/syllabi', requireAuth, requirePermission('catalogue:write'), async (req, res) => {
  const schema = z.object({
    examOrBoardId: z.string(), classOrGroupId: z.string(), subjectId: z.string(),
    syllabusCode: z.string().optional(), academicYear: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid syllabus mapping' });
  const prisma = await db();
  const syllabus = await prisma.syllabusMapping.create({ data: parsed.data });
  await recordAdminAudit(req, { action: 'SYLLABUS_CREATED', resourceType: 'SyllabusMapping', resourceId: syllabus.id, summary: `Mapped syllabus.` });
  return res.status(201).json({ syllabus });
});

router.post('/chapters', requireAuth, requirePermission('catalogue:write'), async (req, res) => {
  const schema = z.object({
    id: z.string().min(2), unitId: z.string(), chapterNo: z.number().int().min(1),
    name: z.string().min(2), summary: z.string().optional(), displayOrder: z.number().int().optional().default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid chapter payload' });
  const prisma = await db();
  const chapter = await prisma.chapter.create({ data: parsed.data });
  await recordAdminAudit(req, { action: 'CHAPTER_CREATED', resourceType: 'Chapter', resourceId: chapter.id, summary: `Created chapter "${chapter.name}".` });
  return res.status(201).json({ chapter });
});

export default router;
