export const ALLERGEN_SYNONYMS = Object.freeze({
  // peanut
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',
  singdana: 'peanut',

  // tree_nut
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  kaju: 'tree_nut',
  badam: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
  pista: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  akhrot: 'tree_nut',
  hazelnut: 'tree_nut',
  pecan: 'tree_nut',

  // dairy
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  curd: 'dairy',
  yogurt: 'dairy',
  dahi: 'dairy',
  malai: 'dairy',
  khoya: 'dairy',
  whey: 'dairy',

  // egg
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  mayonnaise: 'egg',
  mayo: 'egg',

  // gluten
  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  barley: 'gluten',
  rye: 'gluten',
  semolina: 'gluten',
  sooji: 'gluten',
  rava: 'gluten',

  // shellfish
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  clam: 'shellfish',
  clams: 'shellfish',
  oyster: 'shellfish',
  squid: 'shellfish',
  calamari: 'shellfish',
  crustacean: 'shellfish',
  crustaceans: 'shellfish',

  // soy
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  'soy sauce': 'soy',
  tofu: 'soy',
  edamame: 'soy',
});

export function normaliseAllergen(raw) {
  const key = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[-]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (!key) return { canonical: '', known: false };
  const underscored = key.replace(/\s+/g, '_');
  if (ALLERGEN_SYNONYMS[key]) {
    return { canonical: ALLERGEN_SYNONYMS[key], known: true };
  }
  if (ALLERGEN_SYNONYMS[underscored]) {
    return { canonical: ALLERGEN_SYNONYMS[underscored], known: true };
  }
  return { canonical: underscored, known: false };
}

export function normaliseAllergens(list, { onUnknown } = {}) {
  const result = new Set();
  for (const item of list || []) {
    if (item === null || item === undefined) continue;
    const { canonical, known } = normaliseAllergen(item);
    if (!canonical) continue;
    if (!known && typeof onUnknown === 'function') {
      onUnknown(String(item), canonical);
    }
    result.add(canonical);
  }
  return [...result].sort();
}
