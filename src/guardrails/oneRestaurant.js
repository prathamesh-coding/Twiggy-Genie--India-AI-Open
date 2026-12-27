export function checkOneRestaurant(cartRestaurantId, dishRestaurantId) {
  if (!cartRestaurantId || cartRestaurantId === dishRestaurantId) {
    return { allowed: true, reason: null };
  }
  return {
    allowed: false,
    reason: 'Cart can contain items from only one restaurant. Clear or place the current cart first.',
  };
}
