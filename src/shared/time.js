export const defaultClock = () => new Date();

export function parseOpenHours(openHours) {
  const match = String(openHours || '').trim().match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!match) {
    return null;
  }
  const openStart = `${match[1]}:${match[2]}`;
  const openEnd = `${match[3]}:${match[4]}`;
  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const endMin = Number(match[3]) * 60 + Number(match[4]);
  if (
    Number(match[1]) > 23 ||
    Number(match[2]) > 59 ||
    Number(match[3]) > 23 ||
    Number(match[4]) > 59
  ) {
    return null;
  }
  return {
    openStart,
    openEnd,
    crossesMidnight: endMin <= startMin,
  };
}

export function hhmmToMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

export function getMinutesInDay(date, { useUtc = false } = {}) {
  if (useUtc) {
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
  return date.getHours() * 60 + date.getMinutes();
}

export function isRestaurantOpenAt(restaurant, now = new Date(), { useUtc = false } = {}) {
  if (!restaurant || !restaurant.is_open) return false;
  const openStart = restaurant.open_start;
  const openEnd = restaurant.open_end;
  if (!openStart || !openEnd) return Boolean(restaurant.is_open);

  const startMin = hhmmToMinutes(openStart);
  const endMin = hhmmToMinutes(openEnd);
  const nowMin = getMinutesInDay(now instanceof Date ? now : new Date(now), { useUtc });

  if (endMin <= startMin) {
    // Crosses midnight (e.g. 18:00-02:00)
    return nowMin >= startMin || nowMin < endMin;
  }
  return nowMin >= startMin && nowMin < endMin;
}
