import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, recordAdminAudit } from '../middleware/auth.mjs';
import { rateLimit } from '../middleware/rateLimit.mjs';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const router = Router();
const billingLimiter = rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'billing' });

export async function checkUserExamEntitlement(userId, examOrBoardId, accessTier, requiredPlanIds = []) {
  const prisma = await db();
  if (accessTier === 'FREE') return { allowed: true, reason: 'FREE_ACCESS' };
  if (!userId) return { allowed: false, reason: 'LOGIN_REQUIRED' };

  const now = new Date();
  const activeSubs = await prisma.userSubscription.findMany({
    where: {
      userId,
      status: { in: ['ACTIVE', 'IN_GRACE_PERIOD'] },
      expiresAt: { gt: now },
    },
    include: { plan: true },
  });

  if (!activeSubs.length) return { allowed: false, reason: 'NO_ACTIVE_SUBSCRIPTION' };

  for (const sub of activeSubs) {
    if (sub.plan.includesAllTests) return { allowed: true, reason: 'ALL_ACCESS_PLAN', planId: sub.planId };
    if (requiredPlanIds.length && requiredPlanIds.includes(sub.planId)) {
      return { allowed: true, reason: 'MATCHED_PLAN', planId: sub.planId };
    }
    if (examOrBoardId && sub.plan.includedExamIds.includes(examOrBoardId)) {
      return { allowed: true, reason: 'EXAM_INCLUDED_IN_PLAN', planId: sub.planId };
    }
  }

  return { allowed: false, reason: 'PLAN_UPGRADE_REQUIRED' };
}

router.get('/plans', async (_req, res) => {
  try {
    const prisma = await db();
    const now = new Date();
    const plans = await prisma.subscriptionPlan.findMany({
      where: {
        isActive: true,
        OR: [{ promoValidUntil: null }, { promoValidUntil: { gt: now } }],
      },
      orderBy: { displayOrder: 'asc' },
    });
    return res.json({ plans });
  } catch (err) {
    console.error('[billing/plans] GET error:', err.message);
    return res.json({ plans: [] });
  }
});

router.post('/plans', requireAuth, requirePermission('plan:read'), async (req, res) => {
  const prisma = await db();
  if (req.auth.role !== 'SUPER_ADMIN') {
    return res.status(403).json({ error: 'Only SUPER_ADMIN may create or edit subscription plans.' });
  }
  const schema = z.object({
    id: z.string().min(3),
    name: z.string().min(2),
    description: z.string().min(2),
    priceInr: z.number().int().min(0),
    billingPeriodDays: z.number().int().min(0),
    googlePlayProductId: z.string().nullable().optional(),
    includedExamIds: z.array(z.string()).default([]),
    includesAllTests: z.boolean().default(false),
    trialDays: z.number().int().min(0).default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid plan', details: parsed.error.flatten() });

  const plan = await prisma.subscriptionPlan.upsert({
    where: { id: parsed.data.id },
    create: parsed.data,
    update: parsed.data,
  });

  await recordAdminAudit(req, {
    action: 'SUBSCRIPTION_PLAN_SAVED',
    resourceType: 'SubscriptionPlan',
    resourceId: plan.id,
    summary: `Saved plan ${plan.name} (INR ${plan.priceInr}, Play ID: ${plan.googlePlayProductId || 'none'}).`,
  });
  return res.status(201).json({ plan });
});

router.get('/my-subscription', requireAuth, async (req, res) => {
  const prisma = await db();
  const subs = await prisma.userSubscription.findMany({
    where: { userId: req.auth.sub },
    include: { plan: true },
    orderBy: { expiresAt: 'desc' },
  });
  const active = subs.find((s) => ['ACTIVE', 'IN_GRACE_PERIOD'].includes(s.status) && s.expiresAt > new Date()) || null;
  return res.json({ activeSubscription: active, history: subs });
});

router.post('/google-play/verify', requireAuth, billingLimiter, async (req, res) => {
  const prisma = await db();
  const schema = z.object({
    planId: z.string(),
    productId: z.string(),
    purchaseToken: z.string().min(10),
    orderId: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid purchase payload' });

  const plan = await prisma.subscriptionPlan.findUnique({ where: { id: parsed.data.planId } });
  if (!plan || plan.googlePlayProductId !== parsed.data.productId) {
    return res.status(400).json({ error: 'Plan does not match Google Play product ID' });
  }

  if (process.env.NODE_ENV === 'production' && !process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
    return res.status(503).json({ error: 'Google Play Developer API credentials not configured on server.' });
  }

  const startsAt = new Date();
  const expiresAt = new Date(startsAt.getTime() + Math.max(1, plan.billingPeriodDays) * 86400000);

  const subscription = await prisma.userSubscription.upsert({
    where: { googlePlayPurchaseTok: parsed.data.purchaseToken },
    create: {
      userId: req.auth.sub,
      planId: plan.id,
      status: 'ACTIVE',
      provider: 'GOOGLE_PLAY',
      googlePlayOrderId: parsed.data.orderId || null,
      googlePlayPurchaseTok: parsed.data.purchaseToken,
      autoRenewing: true,
      startsAt,
      expiresAt,
      lastVerifiedAt: new Date(),
    },
    update: {
      status: 'ACTIVE',
      expiresAt,
      lastVerifiedAt: new Date(),
    },
    include: { plan: true },
  });

  return res.json({ ok: true, subscription });
});

router.post('/google-play/rtdn', async (req, res) => {
  const prisma = await db();
  const expectedSecret = process.env.GOOGLE_PLAY_RTDN_SHARED_SECRET;
  if (expectedSecret && req.headers['x-rtdn-secret'] !== expectedSecret) {
    return res.status(401).json({ error: 'Unauthorized RTDN webhook' });
  }

  const schema = z.object({
    messageId: z.string(),
    notificationType: z.number().int(),
    purchaseToken: z.string(),
    expiryTimeMillis: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid RTDN payload' });

  const existingEvent = await prisma.playBillingEvent.findUnique({
    where: { rtdnMessageId: parsed.data.messageId },
  });
  if (existingEvent) {
    return res.json({ ok: true, deduplicated: true });
  }

  const sub = await prisma.userSubscription.findUnique({
    where: { googlePlayPurchaseTok: parsed.data.purchaseToken },
  });

  const statusMap = {
    1: 'ACTIVE',
    2: 'ACTIVE',
    3: 'CANCELED',
    4: 'ACTIVE',
    5: 'ON_HOLD',
    6: 'IN_GRACE_PERIOD',
    7: 'ACTIVE',
    10: 'PAUSED',
    12: 'REVOKED',
    13: 'EXPIRED',
  };
  const nextStatus = statusMap[parsed.data.notificationType];

  await prisma.$transaction(async (tx) => {
    if (sub && nextStatus) {
      await tx.userSubscription.update({
        where: { id: sub.id },
        data: {
          status: nextStatus,
          autoRenewing: ![3, 12, 13].includes(parsed.data.notificationType),
          expiresAt: parsed.data.expiryTimeMillis ? new Date(Number(parsed.data.expiryTimeMillis)) : sub.expiresAt,
          canceledAt: parsed.data.notificationType === 3 ? new Date() : sub.canceledAt,
          lastVerifiedAt: new Date(),
        },
      });
    }
    await tx.playBillingEvent.create({
      data: {
        subscriptionId: sub?.id || null,
        rtdnMessageId: parsed.data.messageId,
        notificationType: parsed.data.notificationType,
        purchaseToken: parsed.data.purchaseToken,
        rawPayload: req.body,
      },
    });
  });

  return res.json({ ok: true });
});

export default router;
