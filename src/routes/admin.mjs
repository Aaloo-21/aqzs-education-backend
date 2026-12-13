import { Router } from 'express';
import { requireAuth, requirePermission } from '../middleware/auth.mjs';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const router = Router();

router.get('/audit-logs', requireAuth, requirePermission('audit:read'), async (_req, res) => {
  const prisma = await db();
  const logs = await prisma.adminAuditLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { actor: { select: { id: true, displayName: true, email: true, role: true } } },
  });
  return res.json({ logs });
});

router.get('/reports/overview', requireAuth, requirePermission('reports:read'), async (_req, res) => {
  const prisma = await db();
  const [
    totalStudents,
    totalQuestions,
    publishedTests,
    totalAttempts,
    activeSubscriptions,
    recentBatches,
    pushCampaigns,
  ] = await Promise.all([
    prisma.user.count({ where: { role: 'STUDENT', status: 'ACTIVE' } }),
    prisma.question.count(),
    prisma.mockTest.count({ where: { status: 'PUBLISHED' } }),
    prisma.testAttempt.count({ where: { status: { in: ['SUBMITTED', 'AUTO_SUBMITTED'] } } }),
    prisma.userSubscription.count({ where: { status: { in: ['ACTIVE', 'IN_GRACE_PERIOD'] } } }),
    prisma.importBatch.findMany({ orderBy: { createdAt: 'desc' }, take: 10 }),
    prisma.pushCampaign.findMany({ orderBy: { dispatchedAt: 'desc' }, take: 10 }),
  ]);

  return res.json({
    metrics: {
      totalStudents,
      totalQuestions,
      publishedTests,
      totalAttempts,
      activeSubscriptions,
    },
    recentBatches,
    pushCampaigns,
  });
});

export default router;
