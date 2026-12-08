// Pothole detection from the phone's accelerometer.
// A sample whose total acceleration jumps far from its running average
// (gravity plus normal road vibration) counts as a hit, while moving.

export function createDetector({ threshold = 6, minSpeed = 4, cooldownMs = 2500, alpha = 0.05 } = {}) {
  let base = null;
  let last = -Infinity;
  return {
    setThreshold(v) { threshold = v; },
    // sample: { ax, ay, az } in m/s² with gravity, t in ms; speed in m/s (null if unknown)
    push({ ax, ay, az }, t, speed) {
      const mag = Math.hypot(ax, ay, az);
      if (!Number.isFinite(mag)) return null;
      if (base === null) { base = mag; return null; }
      const dev = Math.abs(mag - base);
      base += alpha * (mag - base);
      // shortcut: unknown speed means no hit, so walking or a phone in hand stays quiet
      if (speed == null || speed < minSpeed) return null;
      if (dev < threshold || t - last < cooldownMs) return null;
      last = t;
      return { strength: dev, severity: dev >= threshold * 1.6 ? 'high' : 'mid' };
    },
  };
}

// Distance in metres between two { lat, lng } points.
export function metres(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Adds a hit to the list, or bumps an existing pothole within `radius` metres.
export function addHit(list, hit, radius = 15) {
  const near = list.find((p) => metres(p, hit) <= radius);
  if (near) {
    near.count += 1;
    near.t = hit.t;
    if (hit.severity === 'high') near.severity = 'high';
    return list;
  }
  return [...list, { id: hit.id, lat: hit.lat, lng: hit.lng, t: hit.t, severity: hit.severity, source: hit.source, count: 1 }];
}
