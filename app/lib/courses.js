'use strict';

/**
 * Course registry for multi-course CBT delivery.
 */

const DEFAULT_COURSE_ID = 'che101';

const COURSES = {
  che101: {
    id: 'che101',
    group: 'che101',
    code: 'CHE 101',
    title: 'Chemistry 101',
    paperTitle: 'Mid-semester CBT',
    mode: null,
    modeLabel: null,
    modeHint: null,
    durationMinutes: 15,
    paperLength: 40,
    refPrefix: 'CH101',
    placeholder: 'NIF/CHE/00000',
    topics: [
      'atomic-structure',
      'electronic-structure',
      'stoichiometry',
      'equilibrium',
      'kinetics',
    ],
    topicLabels: {
      'atomic-structure': 'Atomic structure',
      'electronic-structure': 'Electronic structure',
      stoichiometry: 'Stoichiometry',
      equilibrium: 'Equilibrium',
      kinetics: 'Kinetics',
    },
  },
  'mth101-test': {
    id: 'mth101-test',
    group: 'mth101',
    code: 'MTH 101',
    title: 'Elementary Mathematics I',
    paperTitle: 'Mock Test',
    mode: 'test',
    modeLabel: 'Mock Test',
    modeHint: 'Set theory, quadratics & partial fractions',
    durationMinutes: 10,
    paperLength: 20,
    refPrefix: 'MT101T',
    placeholder: 'NIF/MTH/00000',
    sourcePdf: 'MTH 101 Mock Test with asterisk.pdf',
    topics: [
      'set-theory-induction',
      'quadratics-polynomials',
      'partial-fractions',
    ],
    topicLabels: {
      'set-theory-induction': 'Set theory, real numbers & induction',
      'quadratics-polynomials': 'Quadratic equations & polynomials',
      'partial-fractions': 'Partial fractions',
    },
  },
  'mth101-exam': {
    id: 'mth101-exam',
    group: 'mth101',
    code: 'MTH 101',
    title: 'Elementary Mathematics I',
    paperTitle: 'Mock Exam',
    mode: 'exam',
    modeLabel: 'Mock Exam',
    modeHint: 'Trigonometry, sequences & binomial theorem',
    durationMinutes: 20,
    paperLength: 30,
    refPrefix: 'MT101E',
    placeholder: 'NIF/MTH/00000',
    sourcePdf: 'MTH 101 Mock Exam Question (with test questions).pdf',
    topics: [
      'trigonometry',
      'sequences-series',
      'binomial-theorem',
    ],
    topicLabels: {
      trigonometry: 'Circular measure & trigonometry',
      'sequences-series': 'Sequences & series',
      'binomial-theorem': 'Binomial theorem & expansion',
    },
  },
  mth101: {
    id: 'mth101',
    group: 'mth101',
    legacy: true,
    code: 'MTH 101',
    title: 'Elementary Mathematics I',
    paperTitle: 'Mid-semester CBT',
    mode: null,
    modeLabel: null,
    modeHint: null,
    durationMinutes: 20,
    paperLength: 40,
    refPrefix: 'MT101',
    placeholder: 'NIF/MTH/00000',
    topics: [
      'set-theory-induction',
      'quadratics-polynomials',
      'partial-fractions',
      'trigonometry',
      'sequences-series',
      'binomial-theorem',
    ],
    topicLabels: {
      'set-theory-induction': 'Set theory, real numbers & induction',
      'quadratics-polynomials': 'Quadratic equations & polynomials',
      'partial-fractions': 'Partial fractions',
      trigonometry: 'Circular measure & trigonometry',
      'sequences-series': 'Sequences & series',
      'binomial-theorem': 'Binomial theorem & expansion',
    },
  },
};

const COURSE_LIST = Object.values(COURSES).filter((course) => !course.legacy);

function getCourse(id) {
  const key = String(id || DEFAULT_COURSE_ID).trim().toLowerCase();
  return COURSES[key] || null;
}

module.exports = {
  DEFAULT_COURSE_ID,
  COURSES,
  COURSE_LIST,
  getCourse,
};
