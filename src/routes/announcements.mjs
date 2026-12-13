import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, recordAdminAudit } from '../middleware/auth.mjs';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const router = Router();

router.get('/', async (_req, res) => {
  try {
    const prisma = await db();
    const now = new Date();
    const announcements = await prisma.announcement.findMany({
      where: {
        status: 'PUBLISHED',
        OR: [{ publishAt: null }, { publishAt: { lte: now } }],
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
      },
      orderBy: [{ priority: 'desc' }, { publishAt: 'desc' }],
    });
    return res.json({ announcements });
  } catch (err) {
    console.error('[announcements] GET error:', err.message);
    return res.json({ announcements: [] });
  }
});

const announcementSchema = z.object({
  title: z.string().min(2).max(120),
  shortDescription: z.string().min(2).max(280),
  fullMessage: z.string().min(2),
  bannerImageUrl: z.string().url().nullable().optional(),
  actionLabel: z.string().max(40).optional(),
  deepLinkRoute: z.string().max(200).optional(),
  targetAudienceJson: z.object({
    allUsers: z.boolean().default(true),
    examIds: z.array(z.string()).default([]),
    planIds: z.array(z.string()).default([]),
  }).default({ allUsers: true, examIds: [], planIds: [] }),
  status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED', 'EXPIRED', 'ARCHIVED']).default('PUBLISHED'),
  publishAt: z.string().datetime().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  sendPush: z.boolean().default(false),
  priority: z.number().int().default(0),
});

router.post('/', requireAuth, requirePermission('announcement:write'), async (req, res) => {
  const prisma = await db();
  const parsed = announcementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid announcement', details: parsed.error.flatten() });

  const d = parsed.data;
  const announcement = await prisma.announcement.create({
    data: {
      title: d.title,
      shortDescription: d.shortDescription,
      fullMessage: d.fullMessage,
      bannerImageUrl: d.bannerImageUrl || null,
      actionLabel: d.actionLabel || null,
      deepLinkRoute: d.deepLinkRoute || null,
      targetAudienceJson: d.targetAudienceJson,
      status: d.status,
      publishAt: d.publishAt ? new Date(d.publishAt) : new Date(),
      expiresAt: d.expiresAt ? new Date(d.expiresAt) : null,
      sendPush: d.sendPush,
      priority: d.priority,
      createdById: req.auth.sub,
    },
  });

  let campaign = null;
  if (d.sendPush && d.status === 'PUBLISHED') {
    campaign = await dispatchTargetedPush({
      announcementId: announcement.id,
      category: 'ANNOUNCEMENT',
      title: announcement.title,
      body: announcement.shortDescription,
      deepLinkRoute: announcement.deepLinkRoute,
      targetAudience: d.targetAudienceJson,
      dedupKey: `ann-${announcement.id}`,
      actorUserId: req.auth.sub,
    });
  }

  await recordAdminAudit(req, {
    action: 'ANNOUNCEMENT_CREATED',
    resourceType: 'Announcement',
    resourceId: announcement.id,
    summary: `Created announcement "${announcement.title}" (status=${announcement.status}, push=${d.sendPush}).`,
  });

  return res.status(201).json({ announcement, campaign });
});

router.patch('/:id', requireAuth, requirePermission('announcement:write'), async (req, res) => {
  const prisma = await db();
  const announcement = await prisma.announcement.update({
    where: { id: req.params.id },
    data: {
      status: req.body.status ?? undefined,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : undefined,
      title: req.body.title ?? undefined,
      shortDescription: req.body.shortDescription ?? undefined,
    },
  });

  await recordAdminAudit(req, {
    action: 'ANNOUNCEMENT_UPDATED',
    resourceType: 'Announcement',
    resourceId: announcement.id,
    summary: `Updated announcement "${announcement.title}" (status=${announcement.status}).`,
  });
  return res.json({ announcement });
});

// ── Student Push Device Token & Notification History ────────────────────────

router.post('/push-tokens', requireAuth, async (req, res) => {
  const prisma = await db();
  const schema = z.object({ fcmToken: z.string().min(10), deviceName: z.string().optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid FCM token' });

  const token = await prisma.pushDeviceToken.upsert({
    where: { fcmToken: parsed.data.fcmToken },
    create: { userId: req.auth.sub, fcmToken: parsed.data.fcmToken, deviceName: parsed.data.deviceName || null, isActive: true },
    update: { userId: req.auth.sub, isActive: true },
  });
  return res.json({ ok: true, tokenId: token.id });
});

router.get('/my-notifications', requireAuth, async (req, res) => {
  const prisma = await db();
  const notifications = await prisma.userNotification.findMany({
    where: { userId: req.auth.sub },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return res.json({ notifications });
});

router.patch('/my-notifications/:id/read', requireAuth, async (req, res) => {
  const prisma = await db();
  await prisma.userNotification.updateMany({
    where: { id: req.params.id, userId: req.auth.sub },
    data: { isRead: true, readAt: new Date() },
  });
  return res.json({ ok: true });
});

router.patch('/my-preferences', requireAuth, async (req, res) => {
  const prisma = await db();
  const prefs = await prisma.notificationPreference.upsert({
    where: { userId: req.auth.sub },
    create: { userId: req.auth.sub, ...req.body },
    update: {
      newMockTests: req.body.newMockTests ?? undefined,
      testReminders: req.body.testReminders ?? undefined,
      newContent: req.body.newContent ?? undefined,
      announcements: req.body.announcements ?? undefined,
    },
  });
  return res.json({ preferences: prefs });
});

async function dispatchTargetedPush({ announcementId, category, title, body, deepLinkRoute, targetAudience, dedupKey, actorUserId }) {
  const prisma = await db();
  const existing = await prisma.pushCampaign.findUnique({ where: { dedupKey } });
  if (existing) return existing;

  const examIds = targetAudience?.examIds || [];
  const students = await prisma.user.findMany({
    where: {
      role: 'STUDENT',
      status: 'ACTIVE',
      ...(examIds.length
        ? { studentProfile: { selectedTracks: { some: { examOrBoardId: { in: examIds } } } } }
        : {}),
    },
    include: { notificationPrefs: true, pushTokens: { where: { isActive: true } } },
    take: 5000,
  });

  const campaign = await prisma.pushCampaign.create({
    data: {
      announcementId,
      category,
      title,
      body,
      deepLinkRoute: deepLinkRoute || null,
      targetAudience,
      dedupKey,
      targetedCount: students.length,
      createdById: actorUserId,
    },
  });

  let sentCount = 0;
  let failedCount = 0;

  for (const student of students) {
    const allowAnnouncements = student.notificationPrefs?.announcements ?? true;
    const hasToken = student.pushTokens.length > 0;
    const status = !allowAnnouncements
      ? 'SUPPRESSED_PREFERENCE'
      : hasToken
        ? 'SENT'
        : 'QUEUED';

    if (status === 'SENT') sentCount++;
    await prisma.userNotification.create({
      data: {
        userId: student.id,
        campaignId: campaign.id,
        title,
        body,
        deepLinkRoute: deepLinkRoute || null,
        deliveryStatus: status,
      },
    }).catch(() => {
      failedCount++;
    });
  }

  return prisma.pushCampaign.update({
    where: { id: campaign.id },
    data: { sentCount, failedCount },
  });
}

export default router;
