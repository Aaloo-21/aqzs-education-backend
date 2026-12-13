/**
 * AQZS Education — Read-Only Bank Importer into Neon PostgreSQL (Prisma)
 * =====================================================================
 * Reads the 12 validated question banks (strictly READ-ONLY) from:
 *   E:\saturday final apps\upgrade\uploaded mongo db question banks\
 * Deduplicates questions by stemNormalizedHash, maps multiple exam/board
 * taxonomies (NEET Physics/Chemistry/Biology ~5000+ each, JEE Main ~5000 each,
 * CBSE Class X & XII ~6600) cleanly into PostgreSQL via batched createMany,
 * and seeds sample Featured Mock Tests + What's New Announcements if none exist.
 *
 * Safe to re-run (idempotent). Skips inline base64 blobs to keep free-tier
 * PostgreSQL compact and fast.
 */

import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const SOURCE_BANKS = 'E:\\saturday final apps\\upgrade\\uploaded mongo db question banks';
const SOURCE_APP2 = 'E:\\saturday final apps\\upgrade\\chulbull,AQZS physcics vercel\\app2_science';
const CLOUDINARY_BASE = 'https://res.cloudinary.com/dqn704qes/image/upload/aqzs-physics';

const TAXONOMY_MAP = [
  ['class-10/mathematics/bank_x_maths_full.json', 'board-cbse', 'cbse-class-10', 'subject-mathematics'],
  ['class-10/science/bank_x_science_full.json', 'board-cbse', 'cbse-class-10', 'subject-science'],
  ['class-12/mathematics/bank_xii_maths_full.json', 'board-cbse', 'cbse-class-12', 'subject-mathematics'],
  ['class-12/physics/bank_xii_physics_full.json', 'board-cbse', 'cbse-class-12', 'subject-physics'],
  ['class-12/chemistry/bank_xii_chemistry_full.json', 'board-cbse', 'cbse-class-12', 'subject-chemistry'],
  ['class-12/biology/bank_xii_biology_full.json', 'board-cbse', 'cbse-class-12', 'subject-biology'],
  ['entrance/jee/physics/bank_jee_physics_5000.json', 'exam-jee-main', 'jee-main-btech', 'subject-physics'],
  ['entrance/jee/chemistry/bank_jee_chemistry_5000.json', 'exam-jee-main', 'jee-main-btech', 'subject-chemistry'],
  ['entrance/jee/mathematics/bank_jee_mathematics_5000.json', 'exam-jee-main', 'jee-main-btech', 'subject-mathematics'],
  ['entrance/neet/physics/bank_neet_physics_5000.json', 'exam-neet-ug', 'neet-ug-2027', 'subject-physics'],
  ['entrance/neet/chemistry/bank_neet_chemistry_5000.json', 'exam-neet-ug', 'neet-ug-2027', 'subject-chemistry'],
  ['entrance/neet/biology/bank_neet_biology_5000.json', 'exam-neet-ug', 'neet-ug-2027', 'subject-biology'],
];

function stemHash(text) {
  const cleaned = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9\s]/g, '');
  return crypto.createHash('sha256').update(cleaned).digest('hex').slice(0, 24);
}

function resolveFigureUrl(fig) {
  if (!fig) return null;
  const s = String(fig).trim();
  if (!s || s.startsWith('data:image/')) return null; // skip inline base64 blobs in free-tier Postgres
  if (s.startsWith('https://') || s.startsWith('http://')) return s;
  const rel = s.replace(/^[./]+/, '');
  const localPath = path.join(SOURCE_APP2, rel);
  const figPath = path.join(SOURCE_APP2, 'figures', path.basename(rel));
  if (fs.existsSync(localPath) || fs.existsSync(figPath)) {
    return `${CLOUDINARY_BASE}/${rel}`;
  }
  return null;
}

function mapFormat(r, opts) {
  const raw = String(r.format || r.type || '').toUpperCase();
  if (raw === 'MARK_SCHEME' || raw === 'SOLVED' || raw === 'SHORT') return 'DESCRIPTIVE_MARK_SCHEME';
  if (raw === 'NUMERICAL' || (r.numericAnswer !== null && r.numericAnswer !== undefined && opts.length === 0)) return 'NUMERICAL';
  if (raw === 'MULTIPLE_CORRECT') return 'MULTIPLE_CORRECT';
  if (raw === 'ASSERTION_REASON') return 'ASSERTION_REASON';
  return 'SINGLE_CORRECT';
}

function mapDifficulty(d) {
  const s = String(d || 'MEDIUM').toUpperCase();
  if (s === 'EASY' || s === 'HARD' || s === 'MEDIUM') return s;
  return 'MEDIUM';
}

function buildOptions(r, questionId) {
  const opts = Array.isArray(r.options) ? r.options : [];
  const ansIds = new Set(Array.isArray(r.answerIds) ? r.answerIds.map(String) : []);
  const ansIdx = typeof r.answerIndex === 'number' ? r.answerIndex : -1;
  return opts.slice(0, 6).map((o, idx) => {
    const isObj = o && typeof o === 'object';
    const oid = isObj ? String(o.id ?? `opt-${idx}`) : `opt-${idx}`;
    const text = String(isObj ? (o.text ?? o.label ?? '') : o);
    const label = String(isObj ? (o.label || String.fromCharCode(65 + idx)) : String.fromCharCode(65 + idx));
    const isCorrect = ansIds.has(oid) || ansIdx === idx;
    return {
      questionId,
      label: label.slice(0, 8),
      text,
      imageUrl: null,
      isCorrect,
      position: idx,
    };
  });
}

async function main() {
  if (!fs.existsSync(SOURCE_BANKS)) {
    throw new Error(`Read-only bank directory not found: ${SOURCE_BANKS}`);
  }

  const admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' } });
  const existingQs = await prisma.question.findMany({ select: { id: true, stemNormalizedHash: true } });
  const hashToId = new Map(existingQs.map((q) => [q.stemNormalizedHash, q.id]));

  const existingTax = await prisma.questionTaxonomy.findMany({
    select: { questionId: true, examOrBoardId: true, classOrGroupId: true, subjectId: true },
  });
  const taxSeen = new Set(
    existingTax.map((t) => `${t.questionId}|${t.examOrBoardId}|${t.classOrGroupId}|${t.subjectId}`)
  );

  const newQuestions = [];
  const newOptions = [];
  const newTaxonomies = [];
  const fileCounts = {};

  for (const [rel, examOrBoardId, classOrGroupId, subjectId] of TAXONOMY_MAP) {
    const fullPath = path.join(SOURCE_BANKS, rel);
    if (!fs.existsSync(fullPath)) {
      console.warn('Skipping missing:', rel);
      continue;
    }
    const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    const rows = Array.isArray(raw) ? raw : (raw.questions || []);
    let mappedHere = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const stem = String(r.text || r.stem || '').trim();
      if (!stem) continue;

      const hash = stemHash(stem);
      let qId = hashToId.get(hash);

      if (!qId) {
        qId = `q_${hash}`;
        hashToId.set(hash, qId);

        const opts = buildOptions(r, qId);
        const fmt = mapFormat(r, opts);
        const expl =
          r.whatWhy ||
          r.expectedAnswer ||
          r.explanation ||
          (Array.isArray(r.steps) && r.steps.length ? r.steps.join('\n') : null);
        const flags = [];
        if (!expl) flags.push('MISSING_EXPLANATION');
        if (String(r.figure || '').startsWith('data:image/')) flags.push('INLINE_BASE64_OMITTED');

        newQuestions.push({
          id: qId,
          aqzsId: `AQZS-${hash}`,
          legacyId: null,
          format: fmt,
          difficulty: mapDifficulty(r.difficulty),
          status: 'PUBLISHED',
          stem,
          stemNormalizedHash: hash,
          stemImageUrl: resolveFigureUrl(r.figure || r.figureUrl || r.image),
          explanation: expl ? String(expl) : null,
          explanationImgUrl: null,
          latexPackages: [],
          numericAnswer: typeof r.numericAnswer === 'number' ? r.numericAnswer : null,
          numericTolerance: 0.01,
          markSchemeJson: Array.isArray(r.steps) && r.steps.length ? { steps: r.steps, markSplit: r.markSplit || null } : null,
          defaultMarks: typeof r.marks === 'number' ? r.marks : examOrBoardId === 'board-cbse' ? 1 : 4,
          defaultNegMarks: examOrBoardId === 'board-cbse' ? 0 : -1,
          sourceRef: r.topic ? String(r.topic).slice(0, 120) : rel,
          qualityFlags: flags,
          createdById: admin?.id || null,
          publishedAt: new Date(),
        });

        for (const opt of opts) {
          newOptions.push(opt);
        }
      }

      const taxKey = `${qId}|${examOrBoardId}|${classOrGroupId}|${subjectId}`;
      if (!taxSeen.has(taxKey)) {
        taxSeen.add(taxKey);
        mappedHere++;
        newTaxonomies.push({
          questionId: qId,
          examOrBoardId,
          classOrGroupId,
          subjectId,
          chapterId: null,
          topicId: null,
        });
      }
    }
    fileCounts[rel] = { totalInFile: rows.length, mappedTaxonomies: mappedHere };
  }

  console.log(`Prepared ${newQuestions.length} new questions, ${newOptions.length} options, ${newTaxonomies.length} taxonomy links.`);

  const BATCH = 1000;
  for (let i = 0; i < newQuestions.length; i += BATCH) {
    await prisma.question.createMany({ data: newQuestions.slice(i, i + BATCH), skipDuplicates: true });
    process.stdout.write(`  Questions inserted: ${Math.min(i + BATCH, newQuestions.length)}/${newQuestions.length}\r`);
  }
  if (newQuestions.length) console.log('');

  for (let i = 0; i < newOptions.length; i += BATCH * 2) {
    await prisma.questionOption.createMany({ data: newOptions.slice(i, i + BATCH * 2), skipDuplicates: true });
  }
  console.log(`Options inserted/verified: ${newOptions.length}`);

  for (let i = 0; i < newTaxonomies.length; i += BATCH * 2) {
    await prisma.questionTaxonomy.createMany({ data: newTaxonomies.slice(i, i + BATCH * 2), skipDuplicates: true });
  }
  console.log(`Taxonomy links inserted/verified: ${newTaxonomies.length}`);

  // Seed starter MockTests + Announcements if none exist
  const mtCount = await prisma.mockTest.count();
  if (mtCount === 0 && admin) {
    const sampleMocks = [
      { id: 'mt-neet-ug-mock-01', title: 'NEET 2027 Full Science Practice Mock', examOrBoardId: 'exam-neet-ug', classOrGroupId: 'neet-ug-2027', subjectId: 'subject-physics', duration: 45, marksCorrect: 4, marksWrong: -1 },
      { id: 'mt-jee-main-mock-01', title: 'JEE Main Physics & Chemistry Sprint', examOrBoardId: 'exam-jee-main', classOrGroupId: 'jee-main-btech', subjectId: 'subject-physics', duration: 40, marksCorrect: 4, marksWrong: -1 },
      { id: 'mt-cbse-x-mock-01', title: 'CBSE Class X Science Full MCQ Mock', examOrBoardId: 'board-cbse', classOrGroupId: 'cbse-class-10', subjectId: 'subject-science', duration: 30, marksCorrect: 1, marksWrong: 0 },
    ];
    for (const m of sampleMocks) {
      const qRows = await prisma.questionTaxonomy.findMany({
        where: { examOrBoardId: m.examOrBoardId, subjectId: m.subjectId, question: { format: 'SINGLE_CORRECT', status: 'PUBLISHED' } },
        take: 30,
        select: { questionId: true },
      });
      if (!qRows.length) continue;
      await prisma.mockTest.upsert({
        where: { id: m.id },
        update: {},
        create: {
          id: m.id,
          title: m.title,
          slug: m.id,
          description: `Live ${m.title} with step-by-step review.`,
          examOrBoardId: m.examOrBoardId,
          classOrGroupId: m.classOrGroupId,
          subjectId: m.subjectId,
          durationMinutes: m.duration,
          totalQuestions: qRows.length,
          totalMarks: qRows.length * m.marksCorrect,
          defaultMarksCorrect: m.marksCorrect,
          defaultMarksWrong: m.marksWrong,
          accessTier: 'FREE',
          answerReleaseRule: 'IMMEDIATE_AFTER_SUBMIT',
          status: 'PUBLISHED',
          publishImmediately: true,
          isFeatured: true,
          createdById: admin.id,
          publishedById: admin.id,
          publishedAt: new Date(),
          sections: {
            create: [{
              code: 'A',
              name: 'Main Section',
              subjectId: m.subjectId,
              questionCount: qRows.length,
              marksCorrect: m.marksCorrect,
              marksWrong: m.marksWrong,
              negativeEnabled: m.marksWrong !== 0,
              displayOrder: 0,
            }],
          },
          questions: {
            create: qRows.map((qr, idx) => ({
              questionId: qr.questionId,
              sectionCode: 'A',
              position: idx,
              marksCorrect: m.marksCorrect,
              marksWrong: m.marksWrong,
            })),
          },
        },
      });
    }
  }

  const annCount = await prisma.announcement.count();
  if (annCount === 0 && admin) {
    await prisma.announcement.createMany({
      data: [
        {
          id: 'ann-neet-5k-live',
          title: 'NEET 5,000+ Qs Per Subject Now Live!',
          shortDescription: 'Practice Physics (5,041), Chemistry (5,018), Biology (6,549) & JEE Main banks anytime.',
          fullMessage: 'Full NEET UG, JEE Main & CBSE question banks are now published on AQZS Education.',
          actionLabel: 'Open NEET Mock',
          deepLinkRoute: 'aqzs://mock-test/mt-neet-ug-mock-01',
          targetAudienceJson: { allUsers: true, examIds: [] },
          status: 'PUBLISHED',
          publishAt: new Date(),
          sendPush: true,
          priority: 10,
          createdById: admin.id,
        },
      ],
      skipDuplicates: true,
    });
  }

  const [finalQs, finalTax, finalMts, finalAnns, neetPhy, neetChem, neetBio] = await Promise.all([
    prisma.question.count(),
    prisma.questionTaxonomy.count(),
    prisma.mockTest.count(),
    prisma.announcement.count(),
    prisma.questionTaxonomy.count({ where: { examOrBoardId: 'exam-neet-ug', subjectId: 'subject-physics' } }),
    prisma.questionTaxonomy.count({ where: { examOrBoardId: 'exam-neet-ug', subjectId: 'subject-chemistry' } }),
    prisma.questionTaxonomy.count({ where: { examOrBoardId: 'exam-neet-ug', subjectId: 'subject-biology' } }),
  ]);

  console.log(JSON.stringify({
    finalQs,
    finalTax,
    finalMts,
    finalAnns,
    neetPhy,
    neetChem,
    neetBio,
    fileCounts,
  }, null, 2));
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
