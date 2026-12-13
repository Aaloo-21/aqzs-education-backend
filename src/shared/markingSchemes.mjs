/**
 * AQZS Education Platform — Exam Marking & Scoring Rules
 * Adapted & extended from the read-only AQZS Physics `markingSchemes.js`
 * to support NEET, JEE Main, JEE Advanced, CBSE, IB, IGCSE, State Boards & TNPSC.
 */

export const EXAM_MARKING_DEFAULTS = Object.freeze({
  NEET: {
    label: 'NEET (UG)',
    marksCorrect: 4,
    marksWrong: -1,
    marksUnattempted: 0,
    numericalTolerance: 0,
    allowPartialCredit: false,
  },
  JEE_MAIN: {
    label: 'JEE Main',
    marksCorrect: 4,
    marksWrong: -1,
    marksUnattempted: 0,
    numericalTolerance: 0,
    allowPartialCredit: false,
  },
  JEE_ADVANCED: {
    label: 'JEE Advanced',
    marksCorrect: 4,
    marksWrong: -2,
    marksUnattempted: 0,
    marksPartial: 1,
    numericalTolerance: 0.01,
    allowPartialCredit: true,
  },
  CBSE: {
    label: 'CBSE Board (Class X / XII)',
    marksCorrect: 1,
    marksWrong: 0,
    marksUnattempted: 0,
    numericalTolerance: 0,
    allowPartialCredit: false,
  },
  IB: {
    label: 'International Baccalaureate (IB)',
    marksCorrect: 1,
    marksWrong: 0,
    marksUnattempted: 0,
    numericalTolerance: 0.01,
    allowPartialCredit: false,
  },
  IGCSE: {
    label: 'Cambridge IGCSE',
    marksCorrect: 1,
    marksWrong: 0,
    marksUnattempted: 0,
    numericalTolerance: 0.01,
    allowPartialCredit: false,
  },
  STATE_BOARD: {
    label: 'State Board (Configurable)',
    marksCorrect: 1,
    marksWrong: 0,
    marksUnattempted: 0,
    numericalTolerance: 0,
    allowPartialCredit: false,
  },
  TNPSC: {
    label: 'TNPSC (Group I / II / IIA / IV)',
    marksCorrect: 1.5,
    marksWrong: 0,
    marksUnattempted: 0,
    numericalTolerance: 0,
    allowPartialCredit: false,
  },
});

/**
 * Evaluate a single student response against a question & test marking rule.
 */
export function evaluateQuestionResponse(question, response, sectionRule = {}) {
  const marksCorrect = sectionRule.marksCorrect ?? question.defaultMarks ?? 4;
  const marksWrong = sectionRule.negativeEnabled === false ? 0 : (sectionRule.marksWrong ?? question.defaultNegMarks ?? -1);
  const marksPartial = sectionRule.marksPartial ?? null;

  if (question.format === 'NUMERICAL') {
    const val = response?.numericValue;
    if (val === null || val === undefined || Number.isNaN(Number(val))) {
      return { result: 'UNATTEMPTED', marksAwarded: 0 };
    }
    const tol = question.numericTolerance ?? 0;
    const target = Number(question.numericAnswer);
    if (Math.abs(Number(val) - target) <= tol) {
      return { result: 'CORRECT', marksAwarded: marksCorrect };
    }
    return { result: 'INCORRECT', marksAwarded: marksWrong };
  }

  if (question.format === 'ASSERTION_REASON') {
    const selected = response?.selectedOptionIds || [];
    if (!selected.length) return { result: 'UNATTEMPTED', marksAwarded: 0 };
    const correctIdx = question.assertionCorrectIdx;
    const expectedId = `ar-${correctIdx}`;
    if (selected[0] === expectedId || selected[0] === String(correctIdx)) {
      return { result: 'CORRECT', marksAwarded: marksCorrect };
    }
    return { result: 'INCORRECT', marksAwarded: marksWrong };
  }

  // SINGLE_CORRECT / MULTIPLE_CORRECT / MATCH_FOLLOWING / PASSAGE_BASED
  const selected = [...new Set(response?.selectedOptionIds || [])];
  if (selected.length === 0) {
    return { result: 'UNATTEMPTED', marksAwarded: 0 };
  }

  const correctIds = (question.options || []).filter((o) => o.isCorrect).map((o) => o.id);
  const correctSet = new Set(correctIds);

  if (question.format === 'MULTIPLE_CORRECT' && marksPartial && selected.length < correctIds.length) {
    const allChosenAreCorrect = selected.every((id) => correctSet.has(id));
    if (allChosenAreCorrect) {
      return { result: 'PARTIAL', marksAwarded: selected.length * marksPartial };
    }
    return { result: 'INCORRECT', marksAwarded: marksWrong };
  }

  const isExact = selected.length === correctIds.length && selected.every((id) => correctSet.has(id));
  return isExact
    ? { result: 'CORRECT', marksAwarded: marksCorrect }
    : { result: 'INCORRECT', marksAwarded: marksWrong };
}
