// Open-Meteo hourly weather for many points at once (72 h back + 72 h ahead).
import { fetchJSON, cached } from '../http.js';

const HOURLY = 'precipitation,weather_code,visibility,wind_gusts_10m,temperature_2m';

// Points snap to a 0.25° grid (the resolution of the global forecast models) so samples share data
// and we stay well inside Open-Meteo's free request budget.
const CELL = 0.25;
const snap = (v) => (Math.round(v / CELL) * CELL).toFixed(2);
export const gridKey = (lon, lat) => `${snap(lat)},${snap(lon)}`;
const cellCache = new Map(); // key → {exp, series}
const TTL = 30 * 60e3;

/**
 * Fetch hourly weather (72 h back, 72 h ahead) for many points.
 * Returns { lookup(lon,lat) → series } where
 * series: { t0 (ms, first hour UTC), precip[], code[], vis[], gust[], temp[] }
 */
export async function weatherForPoints(points) {
  const now = Date.now();
  const keys = [...new Set(points.map(([lon, lat]) => gridKey(lon, lat)))];
  const missing = keys.filter((k) => !(cellCache.get(k)?.exp > now));
  const chunks = [];
  for (let i = 0; i < missing.length; i += 60) chunks.push(missing.slice(i, i + 60));
  await Promise.all(chunks.map(async (chunk) => {
    const res = await cached(`wx:${chunk.join('|')}`, 60e3, async () => {
      const lat = chunk.map((k) => k.split(',')[0]).join(',');
      const lon = chunk.map((k) => k.split(',')[1]).join(',');
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=${HOURLY}&past_days=3&forecast_days=3&timezone=GMT`;
      const d = await fetchJSON(url, { timeout: 15000, retries: 1 });
      return Array.isArray(d) ? d : [d];
    });
    res.forEach((loc, j) => {
      const h = loc.hourly;
      cellCache.set(chunk[j], {
        exp: now + TTL,
        series: {
          t0: Date.parse(h.time[0] + 'Z'),
          precip: h.precipitation.map((v) => v ?? 0),
          code: h.weather_code, vis: h.visibility, gust: h.wind_gusts_10m, temp: h.temperature_2m,
        },
      });
    });
  }));
  if (cellCache.size > 4000) for (const [k, v] of cellCache) if (v.exp < now) cellCache.delete(k);
  return { lookup: (lon, lat) => cellCache.get(gridKey(lon, lat))?.series };
}

/** Hour index of a timestamp within a series (clamped). */
export function hourIndex(series, timeMs) {
  const i = Math.floor((timeMs - series.t0) / 3600e3);
  return Math.max(0, Math.min(series.precip.length - 1, i));
}

/** Weather at the moment a vehicle passes. */
export function weatherAt(series, timeMs) {
  if (!series) return null;
  const i = hourIndex(series, timeMs);
  const from = Math.max(0, i - 71);
  const hourly = series.precip.slice(from, i + 1);
  let rain24 = 0;
  for (let k = Math.max(0, i - 23); k <= i; k++) rain24 += series.precip[k];
  // look-ahead peak intensity within ±2 h of passage
  let intensity = 0;
  for (let k = Math.max(0, i - 2); k <= Math.min(series.precip.length - 1, i + 2); k++) intensity = Math.max(intensity, series.precip[k]);
  return {
    hourly,
    rain24,
    intensity,
    visibility: series.vis?.[i] ?? null,
    gust: series.gust?.[i] ?? null,
    code: series.code?.[i] ?? null,
    temp: series.temp?.[i] ?? null,
  };
}

/** Sum of precipitation over the next n hours from a time. */
export function rainNext(series, timeMs, n = 24) {
  if (!series) return 0;
  const i = hourIndex(series, timeMs);
  let s = 0;
  for (let k = i; k < Math.min(series.precip.length, i + n); k++) s += series.precip[k];
  return s;
}
export function rainPast(series, timeMs, n = 72) {
  if (!series) return 0;
  const i = hourIndex(series, timeMs);
  let s = 0;
  for (let k = Math.max(0, i - n + 1); k <= i; k++) s += series.precip[k];
  return s;
}

export const WMO = {
  0: 'Clear', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Dense drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Rain showers', 81: 'Rain showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail',
};
