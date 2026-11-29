/**
 * Tests for one sex only, for the screens. [1.183.0] Mirrors backend/src/utils/sexLimit.js, and
 * tests/unit/sexLimit.test.js holds the two to the same answers. The server decides; this lets the
 * picker say why before a tick rather than after a refusal.
 */

/** The choices on Services Catalog. `''` is anyone, stored as NULL. */
export const SEX_LIMIT_OPTIONS = [
  { value: '', label: 'Anyone' },
  { value: 'Female', label: 'Female patients only' },
  { value: 'Male', label: 'Male patients only' },
];

/** True when a test limited to `limit` may not be done for a patient recorded as `sex`. */
export const blocks = (limit, sex) => Boolean(limit) && Boolean(sex) && limit !== sex;

/** The limit a package takes from its tests and its own limit [1.185.0]: `{ limit, mixed }`. */
export function packageSexLimit(tests = [], own = null) {
  const limits = new Set([...tests.map((t) => t.sexLimit ?? t.sex_limit), own].filter(Boolean));
  if (limits.size > 1) return { limit: null, mixed: true };
  return { limit: limits.size ? [...limits][0] : null, mixed: false };
}

/** "For female patients" — the chip beside a limited test or package. */
export const sexLimitLabel = (limit) => (limit ? `For ${String(limit).toLowerCase()} patients` : '');
