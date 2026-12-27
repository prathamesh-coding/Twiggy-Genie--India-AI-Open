import fs from 'node:fs';
import path from 'node:path';

const EARTH_RADIUS_KM = 6371;
const AVERAGE_SPEED_KMH = 18;

let cachedCityCentres = null;

export function loadCityCentres(filePath = path.resolve('src/shared/city-centres.json')) {
  if (cachedCityCentres) return cachedCityCentres;
  try {
    cachedCityCentres = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    cachedCityCentres = {};
  }
  return cachedCityCentres;
}

export function resetCityCentresCache() {
  cachedCityCentres = null;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function travelMinutesFromCoords(lat1, lng1, lat2, lng2, speedKmh = AVERAGE_SPEED_KMH) {
  const km = haversineKm(lat1, lng1, lat2, lng2);
  if (km <= 0) return 0;
  return Math.ceil((km / speedKmh) * 60);
}

export function resolveUserPoint(user, cityCentres = loadCityCentres()) {
  if (user && user.lat !== null && user.lat !== undefined && user.lng !== null && user.lng !== undefined) {
    return { lat: Number(user.lat), lng: Number(user.lng) };
  }
  const city = user?.city;
  if (city && cityCentres[city]) {
    return cityCentres[city];
  }
  return null;
}

export function calculateEtaMinutes({ prepMinutes, restaurant, userPoint }) {
  const prep = Math.max(0, Math.round(Number(prepMinutes || 0)));
  if (!restaurant || !userPoint) {
    return prep;
  }
  const travel = travelMinutesFromCoords(
    Number(restaurant.lat),
    Number(restaurant.lng),
    Number(userPoint.lat),
    Number(userPoint.lng)
  );
  return prep + travel;
}
