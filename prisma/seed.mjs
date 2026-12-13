import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'publisher@aqzseducation.in';
  const adminPass = process.env.SEED_ADMIN_PASSWORD;
  if (!adminPass) {
    throw new Error('Set SEED_ADMIN_PASSWORD in .env before running prisma:seed');
  }

  // 1. Seed Super Admin Publisher account
  const passwordHash = await bcrypt.hash(adminPass, 12);
  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    create: {
      email: adminEmail,
      passwordHash,
      displayName: 'AQZS Chief Publisher',
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
    },
    update: {},
  });

  // 2. Seed Subjects — collect ALL unique subject IDs from catalogue first
  const subjects = [
    { id: 'subject-physics',          key: 'physics',          name: 'Physics',                           displayOrder: 1 },
    { id: 'subject-chemistry',        key: 'chemistry',        name: 'Chemistry',                         displayOrder: 2 },
    { id: 'subject-mathematics',      key: 'mathematics',      name: 'Mathematics',                       displayOrder: 3 },
    { id: 'subject-biology',          key: 'biology',          name: 'Biology',                           displayOrder: 4 },
    { id: 'subject-science',          key: 'science',          name: 'Science',                           displayOrder: 5 },
    { id: 'subject-general-studies',  key: 'general-studies',  name: 'General Studies',                   displayOrder: 6 },
    { id: 'subject-general-tamil',    key: 'general-tamil',    name: 'General Tamil / General English',   displayOrder: 7 },
    { id: 'subject-aptitude',         key: 'aptitude',         name: 'Aptitude & Mental Ability',         displayOrder: 8 },
    { id: 'subject-coding-robotics',  key: 'coding-robotics',  name: 'Blockly & Robotics Logic',          displayOrder: 9 },
    { id: 'subj-upsc-gs',             key: 'upsc-gs',          name: 'General Studies (UPSC)',            displayOrder: 10 },
    { id: 'subj-upsc-csat',           key: 'upsc-csat',        name: 'CSAT — Paper II',                   displayOrder: 11 },
    { id: 'subj-ssc-reasoning',       key: 'ssc-reasoning',    name: 'General Intelligence & Reasoning',  displayOrder: 12 },
    { id: 'subj-ssc-quant',           key: 'ssc-quant',        name: 'Quantitative Aptitude (SSC)',       displayOrder: 13 },
    { id: 'subj-ssc-english',         key: 'ssc-english',      name: 'English Language (SSC)',            displayOrder: 14 },
    { id: 'subj-ssc-gk',              key: 'ssc-gk',           name: 'General Awareness (SSC)',           displayOrder: 15 },
    { id: 'subj-bank-reasoning',      key: 'bank-reasoning',   name: 'Reasoning Ability (Bank)',          displayOrder: 16 },
    { id: 'subj-bank-quant',          key: 'bank-quant',       name: 'Quantitative Aptitude (Bank)',      displayOrder: 17 },
    { id: 'subj-bank-english',        key: 'bank-english',     name: 'English Language (Bank)',           displayOrder: 18 },
    { id: 'subj-bank-ga',             key: 'bank-ga',          name: 'General Awareness (Banking)',       displayOrder: 19 },
    { id: 'subj-clat-english',        key: 'clat-english',     name: 'English Language (CLAT)',           displayOrder: 20 },
    { id: 'subj-clat-gk',             key: 'clat-gk',          name: 'General Knowledge & Current Affairs (CLAT)', displayOrder: 21 },
    { id: 'subj-clat-legal',          key: 'clat-legal',       name: 'Legal Reasoning',                   displayOrder: 22 },
    { id: 'subj-clat-logic',          key: 'clat-logic',       name: 'Logical Reasoning (CLAT)',          displayOrder: 23 },
    { id: 'subj-clat-quant',          key: 'clat-quant',       name: 'Quantitative Techniques (CLAT)',    displayOrder: 24 },
    { id: 'subj-imo-math',            key: 'imo-math',         name: 'Mathematics (IMO)',                 displayOrder: 25 },
    { id: 'subj-ipho-phy',            key: 'ipho-phy',         name: 'Physics (IPhO)',                    displayOrder: 26 },
    { id: 'subj-icho-chem',           key: 'icho-chem',        name: 'Chemistry (IChO)',                  displayOrder: 27 },
    { id: 'subj-ibo-bio',             key: 'ibo-bio',          name: 'Biology (IBO)',                     displayOrder: 28 },
    { id: 'subj-ioi-cs',              key: 'ioi-cs',           name: 'Computer Science (IOI)',             displayOrder: 29 },
    { id: 'subj-sofimo-math',         key: 'sofimo-math',      name: 'Mathematics (SOF IMO)',             displayOrder: 30 },
    { id: 'subj-sofnso-sci',          key: 'sofnso-sci',       name: 'Science (SOF NSO)',                 displayOrder: 31 },
    { id: 'subj-sofnco-it',           key: 'sofnco-it',        name: 'Computer Science & IT (SOF NCO)',   displayOrder: 32 },
  ];

  // Also harvest any subject IDs from catalogue that aren't in the list above
  const cataloguePath2 = path.join(ROOT, 'catalogue', 'sample_exam_catalogue.json');
  const catalogue2 = JSON.parse(fs.readFileSync(cataloguePath2, 'utf8'));
  const seenSubjectIds = new Set(subjects.map(s => s.id));
  let extraOrder = 33;
  for (const cat of catalogue2.categories) {
    for (const ex of cat.exams) {
      for (const grp of ex.classesOrGroups) {
        for (const sub of (grp.subjects || [])) {
          if (!seenSubjectIds.has(sub.id)) {
            subjects.push({ id: sub.id, key: sub.id, name: sub.name, displayOrder: extraOrder++ });
            seenSubjectIds.add(sub.id);
          }
        }
      }
    }
  }

  for (const s of subjects) {
    await prisma.subject.upsert({ where: { id: s.id }, create: s, update: { name: s.name } });
  }

  // 3. Seed Exam Catalogue from catalogue/sample_exam_catalogue.json
  const cataloguePath = path.join(ROOT, 'catalogue', 'sample_exam_catalogue.json');
  const catalogue = JSON.parse(fs.readFileSync(cataloguePath, 'utf8'));

  for (const cat of catalogue.categories) {
    await prisma.examCategory.upsert({
      where: { id: cat.id },
      create: {
        id: cat.id,
        slug: cat.slug,
        name: cat.name,
        kind: cat.kind,
        accentColor: cat.accentColor || null,
        displayOrder: cat.displayOrder || 0,
      },
      update: { name: cat.name, displayOrder: cat.displayOrder || 0 },
    });

    for (let eIdx = 0; eIdx < cat.exams.length; eIdx++) {
      const ex = cat.exams[eIdx];
      await prisma.examOrBoard.upsert({
        where: { id: ex.id },
        create: {
          id: ex.id,
          categoryId: cat.id,
          key: ex.key,
          name: ex.name,
          shortName: ex.shortName,
          stateCode: ex.stateCode || null,
          countryCode: ex.countryCode || 'IN',
          defaultMarking: ex.defaultMarking || {},
          displayOrder: eIdx,
        },
        update: { name: ex.name, defaultMarking: ex.defaultMarking || {} },
      });

      for (let gIdx = 0; gIdx < ex.classesOrGroups.length; gIdx++) {
        const grp = ex.classesOrGroups[gIdx];
        await prisma.classOrGroup.upsert({
          where: { id: grp.id },
          create: {
            id: grp.id,
            examOrBoardId: ex.id,
            key: grp.key,
            name: grp.name,
            code: grp.code,
            displayOrder: gIdx,
          },
          update: { name: grp.name },
        });

        for (const sub of grp.subjects) {
          const syllabus = await prisma.syllabusMapping.upsert({
            where: {
              examOrBoardId_classOrGroupId_subjectId: {
                examOrBoardId: ex.id,
                classOrGroupId: grp.id,
                subjectId: sub.id,
              },
            },
            create: {
              examOrBoardId: ex.id,
              classOrGroupId: grp.id,
              subjectId: sub.id,
            },
            update: {},
          });

          for (let uIdx = 0; uIdx < sub.units.length; uIdx++) {
            const unit = sub.units[uIdx];
            await prisma.unit.upsert({
              where: { id: unit.id },
              create: { id: unit.id, syllabusId: syllabus.id, name: unit.name, displayOrder: uIdx },
              update: { name: unit.name },
            });

            for (let cIdx = 0; cIdx < unit.chapters.length; cIdx++) {
              const chName = unit.chapters[cIdx];
              const chId = `${unit.id}-ch-${cIdx + 1}`;
              await prisma.chapter.upsert({
                where: { id: chId },
                create: {
                  id: chId,
                  unitId: unit.id,
                  chapterNo: cIdx + 1,
                  name: chName,
                  displayOrder: cIdx,
                },
                update: { name: chName },
              });
            }
          }
        }
      }
    }
  }

  // 4. Seed Subscription Plans
  const plans = [
    {
      id: 'plan-free',
      name: 'Free Starter',
      description: 'Free sample tests, daily practice questions, and What\'s New updates.',
      priceInr: 0,
      billingPeriodDays: 0,
      googlePlayProductId: null,
      includedExamIds: [],
      includesAllTests: false,
      displayOrder: 0,
    },
    {
      id: 'plan-neet-pro',
      name: 'NEET UG Pro',
      description: 'Complete NEET Physics, Chemistry & Biology banks + all NEET Mock Tests.',
      priceInr: 499,
      billingPeriodDays: 30,
      googlePlayProductId: 'aqzs_neet_monthly',
      includedExamIds: ['exam-neet-ug'],
      includesAllTests: false,
      trialDays: 7,
      displayOrder: 1,
    },
    {
      id: 'plan-boards-plus',
      name: 'School Boards Plus (X & XII)',
      description: 'CBSE, IB, IGCSE & State Boards chapter practice and board mock tests.',
      priceInr: 349,
      billingPeriodDays: 30,
      googlePlayProductId: 'aqzs_boards_monthly',
      includedExamIds: ['board-cbse', 'board-ib', 'board-igcse', 'board-tamil-nadu', 'board-maharashtra', 'board-karnataka'],
      includesAllTests: false,
      displayOrder: 2,
    },
    {
      id: 'plan-all-access',
      name: 'AQZS All-Access Pass',
      description: 'Unlimited access to NEET, JEE, School Boards, TNPSC & all upcoming exams.',
      priceInr: 2999,
      billingPeriodDays: 365,
      googlePlayProductId: 'aqzs_all_annual',
      includedExamIds: [],
      includesAllTests: true,
      trialDays: 7,
      displayOrder: 3,
    },
  ];
  for (const p of plans) {
    await prisma.subscriptionPlan.upsert({ where: { id: p.id }, create: p, update: p });
  }

  console.log(`Seeded AQZS Education catalogue, plans, and publisher admin (${admin.email}).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
