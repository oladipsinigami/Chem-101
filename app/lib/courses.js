'use strict';

/**
 * Course registry for multi-course CBT delivery.
 */

const DEFAULT_COURSE_ID = 'che101';

const COURSES = {
  che101: {
    id: 'che101',
    code: 'CHE 101',
    title: 'Chemistry 101',
    paperTitle: 'Mid-semester CBT',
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
  mth101: {
    id: 'mth101',
    code: 'MTH 101',
    title: 'Elementary Mathematics I',
    paperTitle: 'Mid-semester CBT',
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

const COURSE_LIST = Object.values(COURSES);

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
