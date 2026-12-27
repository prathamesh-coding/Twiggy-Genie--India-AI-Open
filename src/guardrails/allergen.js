import { normaliseAllergens } from '../shared/allergens.js';

export function checkAllergenConflict(userAllergens = [], dishAllergens = []) {
  const userNorm = new Set(normaliseAllergens(userAllergens));
  if (userNorm.size === 0) {
    return { allowed: true, conflictingAllergens: [] };
  }
  const dishNorm = normaliseAllergens(dishAllergens);
  const conflicting = dishNorm.filter((a) => userNorm.has(a));
  return {
    allowed: conflicting.length === 0,
    conflictingAllergens: conflicting,
  };
}
