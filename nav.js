// Route geometry, road-quality scoring and Hungarian turn instructions. No DOM here.
import { metres } from './detect.js';

// Cumulative distance (m) at each coordinate of a [lng, lat] line.
export function cumulative(coords) {
  const out = [0];
  for (let i = 1; i < coords.length; i++) {
    out.push(out[i - 1] + metres({ lat: coords[i - 1][1], lng: coords[i - 1][0] }, { lat: coords[i][1], lng: coords[i][0] }));
  }
  return out;
}

// Nearest point of the line to p: distance off the line and distance along it (m).
export function project(coords, cum, p) {
  const kx = Math.cos(p.lat * Math.PI / 180) * 111320, ky = 110540;
  let best = { off: Infinity, along: 0, i: 1, t: 0 };
  for (let i = 1; i < coords.length; i++) {
    const ax = (coords[i - 1][0] - p.lng) * kx, ay = (coords[i - 1][1] - p.lat) * ky;
    const bx = (coords[i][0] - p.lng) * kx, by = (coords[i][1] - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) best = { off, along: cum[i - 1] + t * (cum[i] - cum[i - 1]), i, t };
  }
  return best;
}

// Potholes on a route (within `near` m of it) and a 0–100 quality score.
export function scoreRoute(coords, potholes, near = 20) {
  const cum = cumulative(coords);
  const km = Math.max(cum[cum.length - 1] / 1000, 0.1);
  const hits = [];
  let weight = 0;
  for (const p of potholes) {
    const { off, along } = project(coords, cum, p);
    if (off <= near) { hits.push({ id: p.id, along }); weight += p.severity === 'high' ? 2 : 1; }
  }
  return { cum, hits, score: Math.round(100 - Math.min(100, (weight / km) * 25)) };
}

export const qualityColor = (score) => (score >= 80 ? '#5FD39A' : score >= 60 ? '#F2C14E' : '#FF5F57');
export const qualityWord = (score) => (score >= 80 ? 'jó' : score >= 60 ? 'közepes' : 'rossz');

// Labels the routes: gentlest, fastest, and a balanced one if there is a third. Gentlest first.
export function labelRoutes(routes) {
  if (!routes.length) return [];
  const idx = routes.map((_, i) => i);
  const fastest = idx.reduce((a, b) => (routes[b].duration < routes[a].duration ? b : a));
  const gentle = idx.reduce((a, b) => (routes[b].score > routes[a].score || (routes[b].score === routes[a].score && routes[b].duration < routes[a].duration) ? b : a));
  const cost = (i) => routes[i].duration * (1 + (100 - routes[i].score) / 100);
  const rest = idx.filter((i) => i !== fastest && i !== gentle);
  const balanced = rest.length ? rest.reduce((a, b) => (cost(b) < cost(a) ? b : a)) : null;
  const out = [{ i: gentle, label: gentle === fastest ? 'Gyors és kíméletes' : 'Kíméletes' }];
  if (balanced !== null) out.push({ i: balanced, label: 'Kiegyensúlyozott' });
  if (fastest !== gentle) out.push({ i: fastest, label: 'Leggyorsabb' });
  return out.map((o) => ({ ...o, recommended: o.i === gentle }));
}

const SIDE = { left: 'balra', right: 'jobbra', 'slight left': 'enyhén balra', 'slight right': 'enyhén jobbra', 'sharp left': 'élesen balra', 'sharp right': 'élesen jobbra' };
const ANGLE = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180, 'sharp left': -135, left: -90, 'slight left': -45 };

// Hungarian instruction for an OSRM step, plus an arrow angle (null = roundabout icon).
export function instruction(step) {
  const m = step.maneuver || {};
  const mod = m.modifier || 'straight';
  const side = SIDE[mod];
  const angle = ANGLE[mod] ?? 0;
  if (step.text) return { text: step.text, angle: m.type === 'roundabout' ? null : angle };
  switch (m.type) {
    case 'depart': return { text: 'Indulj el', angle: 0 };
    case 'arrive': return { text: 'Megérkeztél', angle: 0 };
    case 'roundabout': case 'rotary': case 'exit roundabout': case 'exit rotary':
      return { text: m.exit ? `A körforgalomból a ${m.exit}. kijáraton hajts ki` : 'Hajts be a körforgalomba', angle: null };
    case 'fork': return { text: side ? `Az elágazásnál tarts ${side}` : 'Az elágazásnál haladj egyenesen', angle };
    case 'merge': return { text: 'Sorolj be', angle };
    case 'on ramp': return { text: side ? `Hajts fel a felhajtón ${side}` : 'Hajts fel a felhajtón', angle };
    case 'off ramp': return { text: side ? `Hajts le a lehajtón ${side}` : 'Hajts le a lehajtón', angle };
    case 'end of road': return { text: side ? `Az út végén fordulj ${side}` : 'Az út végén fordulj', angle };
    default:
      if (mod === 'uturn') return { text: 'Fordulj vissza', angle };
      if (!side) return { text: 'Haladj tovább egyenesen', angle: 0 };
      return { text: mod.startsWith('slight') ? `Tarts ${side}` : `Fordulj ${side}`, angle };
  }
}

export function formatDist(m) {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
}
export function formatDur(s) {
  const min = Math.max(1, Math.round(s / 60));
  return min < 60 ? `${min} perc` : `${Math.floor(min / 60)} óra ${min % 60} perc`;
}

// Odometer that ignores GPS noise: it measures from a fixed reference point and only counts
// once you have clearly moved away from it, so standing still adds nothing.
export function createOdometer({ maxAccuracy = 35, maxSpeed = 70 } = {}) {
  let ref = null;
  return {
    reset() { ref = null; },
    // fix: { lat, lng, t (ms), accuracy (m), speed (m/s from the GPS, null if unknown) }; returns metres to add
    step(fix) {
      if (fix.accuracy > maxAccuracy) return 0;
      if (!ref) { ref = fix; return 0; }
      const d = metresBetween(ref, fix);
      const dt = Math.max(0.001, (fix.t - ref.t) / 1000);
      if (d / dt > maxSpeed) { ref = fix; return 0; } // a jump, not driving
      if (d < Math.max(12, fix.accuracy * 1.2)) return 0;
      // standing still the position still wanders; only count it while the GPS reports movement
      if (fix.speed != null ? fix.speed < 1 : d / dt < 1.5) return 0;
      ref = fix;
      return d;
    },
  };
}
const metresBetween = (a, b) => metres(a, b);

// Sunrise and sunset (standard sunrise equation), as Date objects for the day of `date`.
export function sunTimes(date, lat, lng) {
  const rad = Math.PI / 180;
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = Math.round(jd - 2451545.0 + 0.0008);
  const jStar = n - lng / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const transit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lambda * rad);
  const dec = Math.asin(Math.sin(lambda * rad) * Math.sin(23.4397 * rad));
  const cosW = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  const w = Math.acos(Math.max(-1, Math.min(1, cosW))) / rad;
  const toDate = (j) => new Date((j - 2440587.5) * 86400000);
  return { rise: toDate(transit - w / 360), set: toDate(transit + w / 360) };
}
export const isDaylight = (date, lat, lng) => { const { rise, set } = sunTimes(date, lat, lng); return date >= rise && date < set; };

// Navigation zoom: closer in town, further out at speed, and close again just before a turn.
export function navZoom(kmh, toManeuver) {
  const z = Math.max(14.5, Math.min(17.5, 17.5 - ((kmh || 0) - 20) / 33));
  return toManeuver != null && toManeuver < 150 && kmh < 70 ? Math.max(z, 17.3) : z;
}
