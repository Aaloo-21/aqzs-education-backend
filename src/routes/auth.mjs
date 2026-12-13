import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { requireAuth, signAccessToken } from '../middleware/auth.mjs';
import { rateLimit } from '../middleware/rateLimit.mjs';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const router = Router();
const authLimiter = rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'auth' });

const registerSchema = z.object({
  email: z.string().email().optional(),
  phone: z.string().min(8).max(20).optional(),
  password: z.string().min(8).max(128),
  displayName: z.string().min(2).max(80),
  standardOrGroup: z.string().max(60).optional(),
  stateCode: z.string().max(10).optional(),
  isMinor: z.boolean().optional().default(false),
  parentEmail: z.string().email().optional(),
  selectedExamIds: z.array(z.string()).optional().default([]),
}).refine((d) => d.email || d.phone, { message: 'Either email or phone is required' });

const loginSchema = z.object({
  email: z.string().email().optional(),
  phone: z.string().optional(),
  password: z.string().min(1),
}).refine((d) => d.email || d.phone, { message: 'Email or phone is required' });

router.post('/register', authLimiter, async (req, res) => {
  const prisma = await db();
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { email, phone, password, displayName, standardOrGroup, stateCode, isMinor, parentEmail, selectedExamIds } = parsed.data;

  if (isMinor && !parentEmail) {
    return res.status(400).json({ error: 'Parent/guardian email is required for minor accounts.' });
  }

  const orClauses = [];
  if (email) orClauses.push({ email: email.toLowerCase() });
  if (phone) orClauses.push({ phone });

  const existing = await prisma.user.findFirst({ where: { OR: orClauses } });
  if (existing) {
    return res.status(409).json({ error: 'An account with this email or phone already exists.' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const status = isMinor ? 'PENDING_PARENTAL_CONSENT' : 'ACTIVE';

  const user = await prisma.user.create({
    data: {
      email: email?.toLowerCase() || null,
      phone: phone || null,
      passwordHash,
      displayName,
      role: 'STUDENT',
      status,
      isMinor,
      parentEmail: parentEmail || null,
      privacyPolicyVer: '2026-12-01',
      notificationPrefs: { create: {} },
      studentProfile: {
        create: {
          standardOrGroup: standardOrGroup || null,
          stateCode: stateCode || null,
          onboardingCompleted: selectedExamIds.length > 0,
          selectedTracks: {
            create: selectedExamIds.map((examOrBoardId, idx) => ({
              examOrBoardId,
              isPrimary: idx === 0,
              preferredSubjectIds: [],
            })),
          },
        },
      },
    },
    include: { studentProfile: { include: { selectedTracks: true } } },
  });

  const token = signAccessToken(user);
  return res.status(201).json({
    token,
    user: sanitizeUser(user),
    privacyNotice: 'We collect only name, class/group, state, and exam tracks to deliver relevant syllabi and mock tests.',
  });
});

router.post('/login', authLimiter, async (req, res) => {
  const prisma = await db();
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid credentials payload' });
  }
  const { email, phone, password } = parsed.data;
  const user = await prisma.user.findFirst({
    where: email ? { email: email.toLowerCase() } : { phone },
    include: { studentProfile: { include: { selectedTracks: true } } },
  });

  if (!user || !user.passwordHash) {
    return res.status(401).json({ error: 'Invalid email/phone or password' });
  }
  if (user.status === 'DELETED' || user.status === 'SUSPENDED') {
    return res.status(403).json({ error: `Account is ${user.status.toLowerCase()}` });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid email/phone or password' });
  }

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  const token = signAccessToken(user);
  return res.json({ token, user: sanitizeUser(user) });
});

router.get('/me', requireAuth, async (req, res) => {
  const prisma = await db();
  const user = await prisma.user.findUnique({
    where: { id: req.auth.sub },
    include: {
      studentProfile: { include: { selectedTracks: { include: { examOrBoard: true, classOrGroup: true } } } },
      notificationPrefs: true,
    },
  });
  if (!user) return res.status(404).json({ error: 'User not found' });
  return res.json({ user: sanitizeUser(user) });
});

router.patch('/me/tracks', requireAuth, async (req, res) => {
  const prisma = await db();
  const schema = z.object({
    standardOrGroup: z.string().max(60).optional(),
    stateCode: z.string().max(10).optional(),
    tracks: z.array(z.object({
      examOrBoardId: z.string(),
      classOrGroupId: z.string().nullable().optional(),
      preferredSubjectIds: z.array(z.string()).optional().default([]),
      isPrimary: z.boolean().optional().default(false),
    })).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid tracks payload', details: parsed.error.flatten() });

  const userId = req.auth.sub;
  await prisma.$transaction(async (tx) => {
    await tx.studentProfile.upsert({
      where: { userId },
      create: {
        userId,
        standardOrGroup: parsed.data.standardOrGroup || null,
        stateCode: parsed.data.stateCode || null,
        onboardingCompleted: true,
      },
      update: {
        standardOrGroup: parsed.data.standardOrGroup ?? undefined,
        stateCode: parsed.data.stateCode ?? undefined,
        onboardingCompleted: true,
      },
    });
    await tx.studentExamTrack.deleteMany({ where: { studentId: userId } });
    await tx.studentExamTrack.createMany({
      data: parsed.data.tracks.map((t, idx) => ({
        studentId: userId,
        examOrBoardId: t.examOrBoardId,
        classOrGroupId: t.classOrGroupId || null,
        preferredSubjectIds: t.preferredSubjectIds,
        isPrimary: t.isPrimary || idx === 0,
      })),
    });
  });

  const updated = await prisma.studentProfile.findUnique({
    where: { userId },
    include: { selectedTracks: { include: { examOrBoard: true, classOrGroup: true } } },
  });
  return res.json({ ok: true, studentProfile: updated });
});

router.post('/me/delete-request', requireAuth, async (req, res) => {
  const prisma = await db();
  const user = await prisma.user.update({
    where: { id: req.auth.sub },
    data: {
      status: 'DELETION_REQUESTED',
      deletionRequestedAt: new Date(),
    },
  });
  return res.json({
    ok: true,
    status: user.status,
    deletionRequestedAt: user.deletionRequestedAt,
    message: 'Your account deletion request has been logged and will be completed per our privacy retention schedule.',
  });
});

function sanitizeUser(user) {
  const { passwordHash, ...safe } = user;
  return safe;
}

export default router;
