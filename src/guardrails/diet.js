import { JAIN_EXCLUDED_TERMS } from '../shared/enums.js';

const JAIN_EXCLUDED_REGEX = new RegExp(
  `\\b(${JAIN_EXCLUDED_TERMS.map((t) => t.replace(/\s+/g, '\\s+')).join('|')})s?\\b`,
  'i'
);

export function findJainExcludedTerm(dishName = '') {
  const match = String(dishName).match(JAIN_EXCLUDED_REGEX);
  return match ? match[1].toLowerCase() : null;
}

export function checkDietConflict(userDiet, dish) {
  const diet = String(userDiet || 'nonveg').toLowerCase();
  const vegType = String(dish?.veg_type ?? dish?.vegType ?? '').toLowerCase();
  const jainFriendly = Boolean(dish?.jain_friendly ?? dish?.jainFriendly);
  const dishName = dish?.name || '';

  if (diet === 'nonveg') {
    return { allowed: true, reason: null };
  }

  if (diet === 'eggetarian') {
    if (vegType === 'veg' || vegType === 'egg') {
      return { allowed: true, reason: null };
    }
    return { allowed: false, reason: 'Eggetarian diet allows only veg and egg dishes.' };
  }

  if (diet === 'veg') {
    if (vegType === 'veg') {
      return { allowed: true, reason: null };
    }
    return { allowed: false, reason: `Vegetarian diet does not allow ${vegType || 'non-veg'} dishes.` };
  }

  if (diet === 'jain') {
    if (vegType !== 'veg') {
      return { allowed: false, reason: `Jain diet does not allow ${vegType || 'non-veg'} dishes.` };
    }
    if (!jainFriendly) {
      return { allowed: false, reason: 'Dish is not marked Jain-friendly.' };
    }
    const excluded = findJainExcludedTerm(dishName);
    if (excluded) {
      return {
        allowed: false,
        reason: `Jain diet excludes onion, garlic, and root vegetables (matched "${excluded}").`,
      };
    }
    return { allowed: true, reason: null };
  }

  return { allowed: false, reason: `Unknown diet profile: ${diet}` };
}
