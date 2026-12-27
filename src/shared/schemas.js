import { z } from 'zod';
import { DIETS, ORDER_STATUSES, VEG_TYPES } from './enums.js';

export const DietSchema = z.enum(DIETS);
export const VegTypeSchema = z.enum(VEG_TYPES);
export const OrderStatusSchema = z.enum(ORDER_STATUSES);

// Auth schemas
export const SignupSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(6).max(128),
  city: z.string().min(1).max(64),
  addressText: z.string().max(500).optional().default(''),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  diet: DietSchema.optional().default('nonveg'),
  allergens: z.array(z.string().min(1).max(64)).max(30).optional().default([]),
  budget: z.number().positive().max(100000).optional().default(1000),
});

export const LoginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

export const ProfileUpdateSchema = z.object({
  city: z.string().min(1).max(64).optional(),
  addressText: z.string().max(500).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().min(1).max(64)).max(30).optional(),
  budget: z.number().positive().max(100000).optional(),
});

export const EvalTokenSchema = z.object({
  diet: z
    .string()
    .transform((v) => (v === 'non-veg' ? 'nonveg' : v.toLowerCase()))
    .pipe(DietSchema)
    .default('nonveg'),
  allergens: z.array(z.string().min(1).max(64)).max(30).optional().default([]),
  city: z.string().min(1).max(64),
  budget: z.number().positive().max(100000).optional().default(1000),
});

// Shared untrusted wrapper
export const UntrustedTextSchema = z.object({
  untrusted: z.literal(true),
  source: z.string(),
  text: z.string().max(500),
  sanitised: z.boolean(),
});

// Tool & REST schemas
export const SearchRestaurantsInputSchema = z.object({
  city: z.string().min(1).max(64).optional(),
  cuisine: z.string().min(1).max(64).optional(),
  vegOnly: z.boolean().optional(),
  maxPriceRupees: z.number().positive().max(50000).optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxEtaMinutes: z.number().positive().max(240).optional(),
  minSpiceLevel: z.number().int().min(0).max(5).optional(),
  query: z.string().max(100).optional(),
  includeClosed: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional().default(15),
});

export const RestaurantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  priceBand: z.number().int(),
  isOpen: z.boolean(),
  openHours: z.string(),
  estimatedEtaMinutes: z.number().int(),
  etaIsEstimate: z.literal(true),
  safeDishCount: z.number().int(),
  description: UntrustedTextSchema,
});

export const SearchRestaurantsOutputSchema = z.object({
  city: z.string(),
  count: z.number().int(),
  restaurants: z.array(RestaurantSummarySchema),
});

export const GetMenuInputSchema = z.object({
  restaurantId: z.string().min(1).max(32),
  vegOnly: z.boolean().optional(),
  maxPriceRupees: z.number().positive().max(50000).optional(),
  minSpiceLevel: z.number().int().min(0).max(5).optional(),
  maxSpiceLevel: z.number().int().min(0).max(5).optional(),
  query: z.string().max(100).optional(),
});

export const DishOutputSchema = z.object({
  id: z.string(),
  restaurantId: z.string(),
  name: z.string(),
  vegType: VegTypeSchema,
  jainFriendly: z.boolean(),
  spiceLevel: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  priceRupees: z.number(),
  pricePaise: z.number().int(),
  prepMinutes: z.number().int(),
  rating: z.number(),
  flags: z.object({
    allergenConflict: z.boolean(),
    conflictingAllergens: z.array(z.string()),
    dietConflict: z.boolean(),
    dietReason: z.string().nullable(),
    available: z.boolean(),
  }),
});

export const GetMenuOutputSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    isOpen: z.boolean(),
    openHours: z.string(),
    rating: z.number(),
  }),
  dishes: z.array(DishOutputSchema),
});

export const AddToCartInputSchema = z.object({
  dishId: z.string().min(1).max(32),
  quantity: z.number().int().min(1).max(20).optional().default(1),
  notes: z.string().max(250).optional().default(''),
});

export const UpdateCartItemInputSchema = z.object({
  quantity: z.number().int().min(0).max(20),
  notes: z.string().max(250).optional(),
});

export const CartItemOutputSchema = z.object({
  id: z.string(),
  dishId: z.string(),
  name: z.string(),
  vegType: VegTypeSchema,
  jainFriendly: z.boolean(),
  spiceLevel: z.number().int().min(0).max(5),
  quantity: z.number().int(),
  unitPricePaise: z.number().int(),
  unitPriceRupees: z.number(),
  lineTotalPaise: z.number().int(),
  lineTotalRupees: z.number(),
  prepMinutes: z.number().int(),
  notes: z.string(),
});

export const CartSnapshotSchema = z.object({
  cartId: z.string().nullable(),
  restaurantId: z.string().nullable(),
  restaurantName: z.string().nullable(),
  status: z.string().nullable(),
  items: z.array(CartItemOutputSchema),
  subtotalPaise: z.number().int(),
  subtotalRupees: z.number(),
  itemCount: z.number().int(),
  estimatedEtaMinutes: z.number().int().nullable(),
});

export const ViewCartInputSchema = z.object({});

export const PreviewOrderInputSchema = z.object({
  cartId: z.string().min(1).max(64).optional(),
});

export const PreviewOrderOutputSchema = z.object({
  confirmationId: z.string(),
  cartId: z.string(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  items: z.array(CartItemOutputSchema),
  totalPaise: z.number().int(),
  totalRupees: z.number(),
  etaMinutes: z.number().int(),
  expiresAt: z.string(),
  requiresSecondConfirmation: z.boolean(),
  secondConfirmationThresholdRupees: z.number(),
  message: z.string(),
});

export const PlaceOrderInputSchema = z.object({
  confirmationId: z.string().min(1).max(128),
  secondConfirmation: z.boolean().optional().default(false),
});

export const PlaceOrderOutputSchema = z.object({
  orderId: z.string(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  status: OrderStatusSchema,
  totalPaise: z.number().int(),
  totalRupees: z.number(),
  etaMinutes: z.number().int(),
  placedAt: z.string(),
  estimatedDeliveryAt: z.string(),
});

export const OrderEventOutputSchema = z.object({
  id: z.string(),
  fromStatus: z.string().nullable(),
  toStatus: OrderStatusSchema,
  actor: z.string(),
  createdAt: z.string(),
});

export const TrackOrderInputSchema = z.object({
  orderId: z.string().min(1).max(64),
});

export const TrackOrderOutputSchema = z.object({
  orderId: z.string(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  status: OrderStatusSchema,
  totalPaise: z.number().int(),
  totalRupees: z.number(),
  etaMinutes: z.number().int(),
  placedAt: z.string(),
  estimatedDeliveryAt: z.string(),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unitPricePaise: z.number().int(),
      unitPriceRupees: z.number(),
    })
  ),
  events: z.array(OrderEventOutputSchema),
});

export const CancelOrderInputSchema = z.object({
  orderId: z.string().min(1).max(64),
});

export const CancelOrderOutputSchema = z.object({
  orderId: z.string(),
  status: OrderStatusSchema,
});

export const ChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(4000),
      })
    )
    .min(1)
    .max(50),
});
