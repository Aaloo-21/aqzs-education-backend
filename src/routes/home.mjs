import { Router } from 'express';
import { optionalAuth } from '../middleware/auth.mjs';

const router = Router();

// Home feed — returns static data when DB unavailable
// Prisma is imported lazily to prevent Netlify bundler crash
router.get('/', optionalAuth, async (req, res) => {
  const now = new Date();

  // Static fallback response — works without DB
  const staticResponse = {
    serverTime: now.toISOString(),
    whatsNew: [
      {
        id: 'ann-welcome',
        title: 'Welcome to AQZS Education!',
        shortDescription: 'Start preparing for NEET, JEE, CBSE and 20+ competitive exams.',
        fullMessage: 'AQZS Education has 38,000+ questions across NEET, JEE, CBSE X & XII, State Boards, UPSC, SSC, Bank Exams, Olympiads and more.',
        bannerImageUrl: null,
        actionLabel: 'Explore Exams',
        deepLinkRoute: 'aqzs://home',
        publishAt: now.toISOString(),
      },
      {
        id: 'ann-neet',
        title: 'NEET 2027 Mock Test Series Live!',
        shortDescription: '15,144 questions · Physics + Chemistry + Biology · NTA Pattern.',
        fullMessage: 'Full chapter-wise NEET preparation with 19 Physics chapters, 20 Chemistry chapters and 37 Biology chapters.',
        bannerImageUrl: null,
        actionLabel: 'Start Preparing',
        deepLinkRoute: 'aqzs://home',
        publishAt: now.toISOString(),
      },
      {
        id: 'ann-offer',
        title: 'FLAT 60% OFF — Limited Time!',
        shortDescription: 'Use code AQZS60 to save up to ₹2,000 on all plans.',
        fullMessage: 'Subscribe to NEET Pro, JEE Pro or All-Access Pass at 60% off. Offer ending soon.',
        bannerImageUrl: null,
        actionLabel: 'View Plans',
        deepLinkRoute: 'aqzs://home',
        publishAt: now.toISOString(),
      },
    ],
    continueLearning: null,
    myExams: [],
    featuredMockTests: [],
    subscription: {
      status: 'FREE',
      planName: 'Free Starter',
      expiresAt: null,
      autoRenewing: false,
    },
  };

  // Try to load from DB — if fails return static
  try {
    const { prisma } = await import('../db.mjs');

    const [announcements, mockTests] = await Promise.all([
      prisma.announcement.findMany({
        where: {
          status: 'PUBLISHED',
          OR: [{ publishAt: null }, { publishAt: { lte: now } }],
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
        orderBy: [{ priority: 'desc' }, { publishAt: 'desc' }],
        take: 10,
      }),
      prisma.mockTest.findMany({
        where: {
          status: { in: ['PUBLISHED', 'SCHEDULED'] },
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        orderBy: [{ isFeatured: 'desc' }, { publishedAt: 'desc' }],
        take: 6,
        include: {
          examOrBoard: { select: { id: true, key: true, name: true, shortName: true } },
        },
      }),
    ]);

    return res.json({
      ...staticResponse,
      whatsNew: announcements.length > 0 ? announcements : staticResponse.whatsNew,
      featuredMockTests: mockTests,
    });

  } catch (err) {
    console.error('[home-feed] DB unavailable, returning static:', err.message);
    return res.json(staticResponse);
  }
});

export default router;
