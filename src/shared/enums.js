export const DIETS = Object.freeze(['veg', 'eggetarian', 'jain', 'nonveg']);

export const VEG_TYPES = Object.freeze(['veg', 'egg', 'nonveg']);

export const CART_STATUSES = Object.freeze(['OPEN', 'CHECKED_OUT', 'ABANDONED']);

export const ORDER_STATUSES = Object.freeze([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);

export const ALLOWED_TRANSITIONS = Object.freeze({
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
});

export const CANCELLABLE_STATUSES = Object.freeze(['PLACED', 'ACCEPTED']);

export const TERMINAL_STATUSES = Object.freeze(['DELIVERED', 'CANCELLED']);

export const CITIES = Object.freeze([
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
]);

export const ERROR_CODES = Object.freeze({
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ALLERGEN_CONFLICT: 'ALLERGEN_CONFLICT',
  DIET_CONFLICT: 'DIET_CONFLICT',
  MIXED_RESTAURANT: 'MIXED_RESTAURANT',
  RESTAURANT_CLOSED: 'RESTAURANT_CLOSED',
  CART_EMPTY: 'CART_EMPTY',
  CONFIRMATION_INVALID: 'CONFIRMATION_INVALID',
  EXPIRED: 'EXPIRED',
  CART_CHANGED: 'CART_CHANGED',
  ALREADY_USED: 'ALREADY_USED',
  SECOND_CONFIRMATION_REQUIRED: 'SECOND_CONFIRMATION_REQUIRED',
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  ORDER_NOT_CANCELLABLE: 'ORDER_NOT_CANCELLABLE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  DB_BUSY: 'DB_BUSY',
  LLM_ERROR: 'LLM_ERROR',
});

export const JAIN_EXCLUDED_TERMS = Object.freeze([
  'onion',
  'garlic',
  'pyaz',
  'lasun',
  'lahsun',
  'potato',
  'aloo',
  'alu',
  'carrot',
  'gajar',
  'beet',
  'beetroot',
  'radish',
  'mooli',
  'ginger',
  'adrak',
  'turnip',
  'shalgam',
  'yam',
  'sweet potato',
  'shakarkandi',
  'shallot',
  'leek',
  'scallion',
]);
