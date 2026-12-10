import { metres } from './detect.js';
// Free public services. shortcut: OSRM's demo server and Photon are fair-use only; move to own/keyed servers before a public launch.
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const PHOTON = 'https://photon.komoot.io/api/';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

function timedFetch(url, signal, ms, init = {}) {
  const c = new AbortController();
  const timer = setTimeout(() => c.abort(), ms);
  signal?.addEventListener('abort', () => c.abort(), { once: true });
  return fetch(url, { ...init, signal: c.signal })
    .catch((err) => { throw signal?.aborted ? err : new Error(c.signal.aborted ? 'időtúllépés' : String(err.message || err)); })
    .finally(() => clearTimeout(timer));
}

async function photon(q, near, signal) {
  const params = new URLSearchParams({ q, limit: '6' });
  if (near) { params.set('lat', String(near.lat)); params.set('lon', String(near.lng)); }
  const res = await timedFetch(`${PHOTON}?${params}`, signal, 5000);
  if (!res.ok) throw new Error(`photon ${res.status}`);
  const data = await res.json();
  return (data.features || []).map((f) => {
    const p = f.properties || {};
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const name = p.name || street || p.city || 'Ismeretlen hely';
    const sub = [p.name ? street : '', p.city || p.town || p.village || '', p.country && p.country !== 'Magyarország' ? p.country : ''].filter(Boolean).join(', ');
    return { name: String(name), sub: String(sub), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
  });
}

async function nominatim(q, near, signal) {
  const params = new URLSearchParams({ q, format: 'jsonv2', limit: '6', 'accept-language': 'hu', addressdetails: '1' });
  if (near) params.set('viewbox', [near.lng - 0.6, near.lat + 0.4, near.lng + 0.6, near.lat - 0.4].join(','));
  const res = await timedFetch(`${NOMINATIM}?${params}`, signal, 7000);
  if (!res.ok) throw new Error(`nominatim ${res.status}`);
  const data = await res.json();
  return data.map((r) => {
    const a = r.address || {};
    const street = [a.road, a.house_number].filter(Boolean).join(' ');
    const name = r.name || street || String(r.display_name).split(',')[0];
    const sub = [r.name ? street : '', a.city || a.town || a.village || ''].filter(Boolean).join(', ');
    return { name: String(name), sub: String(sub), lat: Number(r.lat), lng: Number(r.lon) };
  });
}

async function tomtomSearch(q, near, signal, key) {
  const params = new URLSearchParams({ key, typeahead: 'true', limit: '7', language: 'hu-HU', idxSet: 'Geo,Str,PAD,Addr,POI' });
  if (near) { params.set('lat', String(near.lat)); params.set('lon', String(near.lng)); }
  const res = await timedFetch(`https://api.tomtom.com/search/2/search/${encodeURIComponent(q)}.json?${params}`, signal, 5000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).map((r) => {
    const a = r.address || {};
    const name = r.poi?.name || (a.streetName ? [a.streetName, a.streetNumber].filter(Boolean).join(' ') : a.municipality || a.freeformAddress || 'Ismeretlen hely');
    const sub = r.poi?.name || a.streetName ? [a.municipality, a.countryCode && a.countryCode !== 'HU' ? a.country : ''].filter(Boolean).join(', ') : [a.countrySubdivision, a.country].filter(Boolean).join(', ');
    return { name: String(name), sub: String(sub), lat: r.position.lat, lng: r.position.lon };
  });
}

// Suggestions as you type: TomTom and Photon at once (first useful answer wins), Nominatim if both fail.
export async function search(q, near, signal, key) {
  const nonEmpty = (p) => p.then((l) => (l.length ? l : Promise.reject(new Error('nincs találat'))));
  let first = null;
  try {
    return await Promise.any([...(key ? [nonEmpty(tomtomSearch(q, near, signal, key))] : []), nonEmpty(photon(q, near, signal))]);
  } catch (err) { if (signal?.aborted) throw new DOMException('aborted', 'AbortError'); first = err.errors?.[err.errors.length - 1] || err; }
  try { return await nominatim(q, near, signal); }
  catch (err) { if (signal?.aborted) throw err; throw new Error(`Photon: ${first?.message || 'nincs találat'}; Nominatim: ${err.message}`); }
}

export async function routes(from, to, via) {
  const pts = [from, ...(via ? [via] : []), to].map((p) => `${p.lng},${p.lat}`).join(';');
  const url = `${OSRM}${pts}?alternatives=${via ? 'false' : '3'}&steps=true&geometries=geojson&overview=full`;
  const res = await timedFetch(url, null, 10000);
  if (!res.ok) throw new Error(`route ${res.status}`);
  const data = await res.json();
  if (data.code !== 'Ok' || !data.routes?.length) throw new Error('no route');
  return data.routes.map((r) => ({
    coords: r.geometry.coordinates,
    duration: r.duration,
    distance: r.distance,
    steps: r.legs.flatMap((l) => l.steps),
  }));
}

// TomTom: routes with live traffic. Needs the user's own free API key.
const TT_MODIFIER = (m) => {
  if (/UTURN/.test(m)) return 'uturn';
  const side = /LEFT/.test(m) ? 'left' : /RIGHT/.test(m) ? 'right' : null;
  if (!side) return 'straight';
  if (/SHARP/.test(m)) return `sharp ${side}`;
  if (/BEAR|KEEP|SLIGHT/.test(m)) return `slight ${side}`;
  return side;
};
const TT = 'https://api.tomtom.com';
const ttError = async (res) => {
  const body = (await res.text().catch(() => '')).slice(0, 120);
  return new Error(`${res.status === 403 || res.status === 401 ? 'key' : 'tomtom'} HTTP ${res.status} ${body}`);
};

// opts: { via, avoid: ['unpavedRoads', ...], departAt: Date, travelMode: 'car' | 'motorcycle' | 'van' | 'truck' }
export async function trafficRoutes(from, to, key, opts = {}) {
  const params = new URLSearchParams({
    key, traffic: 'true', maxAlternatives: opts.via ? '0' : String(opts.alternatives ?? 2), instructionsType: 'text', language: 'hu-HU',
    routeRepresentation: 'polyline', computeTravelTimeFor: 'all', travelMode: opts.travelMode || 'car',
  });
  for (const a of opts.avoid || []) params.append('avoid', a);
  for (const t of ['speedLimit', 'lanes', 'unpaved', 'tollRoad', 'traffic']) params.append('sectionType', t);
  if (opts.departAt) params.set('departAt', opts.departAt.toISOString());
  const stops = [from, ...(opts.via ? [opts.via] : []), to].map((p) => `${p.lat},${p.lng}`).join(':');
  const res = await timedFetch(`${TT}/routing/1/calculateRoute/${stops}/json?${params}`, null, opts.timeout || 10000);
  if (!res.ok) throw await ttError(res);
  const data = await res.json();
  if (!data.routes?.length) throw new Error('no route');
  return data.routes.map((r) => {
    const sections = r.sections || [];
    const byType = (t) => sections.filter((s) => s.sectionType === t);
    return {
      coords: r.legs.flatMap((l) => l.points.map((p) => [p.longitude, p.latitude])),
      duration: r.summary.travelTimeInSeconds,
      distance: r.summary.lengthInMeters,
      delay: r.summary.trafficDelayInSeconds || 0,
      speed: byType('SPEED_LIMIT').map((s) => ({ from: s.startPointIndex, to: s.endPointIndex, kmh: s.maxSpeedLimitInKmh })).filter((s) => s.kmh),
      lanes: byType('LANES').map((s) => ({ from: s.startPointIndex, to: s.endPointIndex, lanes: (s.lanes || []).map((l) => ({ dirs: l.directions || [], follow: l.follow || null })) })),
      jams: byType('TRAFFIC').map((s) => ({ from: s.startPointIndex, to: s.endPointIndex, mag: s.magnitudeOfDelay || 1 })),
      unpaved: byType('UNPAVED').length > 0,
      toll: byType('TOLL_ROAD').length > 0,
      steps: (r.guidance?.instructions || []).map((i) => ({
        maneuver: { type: /ROUNDABOUT/.test(i.maneuver) ? 'roundabout' : i.maneuver === 'ARRIVE' ? 'arrive' : i.maneuver === 'DEPART' ? 'depart' : 'turn', modifier: TT_MODIFIER(i.maneuver || ''), location: [i.point.longitude, i.point.latitude] },
        name: '',
        text: String(i.message || ''),
      })),
    };
  });
}

const INCIDENT_NAMES = { 1: 'Baleset', 2: 'Köd', 3: 'Veszélyes útviszonyok', 4: 'Eső', 5: 'Jegesedés', 6: 'Torlódás', 7: 'Sávlezárás', 8: 'Útlezárás', 9: 'Útépítés', 10: 'Erős szél', 11: 'Elöntött út', 14: 'Lerobbant jármű' };
export const incidentName = (cat) => INCIDENT_NAMES[cat] || 'Közlekedési esemény';

// Accidents, closures, roadworks and more inside a box [minLng, minLat, maxLng, maxLat].
export async function incidents(box, key, future = false) {
  const fields = '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description},from,to,delay,startTime,endTime}}}';
  const params = new URLSearchParams({ key, bbox: box.join(','), fields, language: 'hu-HU', timeValidityFilter: future ? 'present,future' : 'present' });
  const res = await timedFetch(`${TT}/traffic/services/5/incidentDetails?${params}`, null, 8000);
  if (!res.ok) throw await ttError(res);
  const data = await res.json();
  return (data.incidents || []).map((f) => {
    const p = f.properties || {};
    const g = f.geometry || {};
    const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates || [];
    return {
      id: String(p.id), cat: p.iconCategory, name: incidentName(p.iconCategory),
      text: String(p.events?.[0]?.description || ''), road: [p.from, p.to].filter(Boolean).map(String).join(' – '),
      delay: p.delay || 0, pts, line: g.type === 'LineString' ? g.coordinates : null,
    };
  });
}

// Petrol stations, parking or chargers near a route. points: [[lng, lat], ...]
export const PLACE_TYPES = { fuel: { name: 'Benzinkút', q: 'petrol station', cat: '7311' }, parking: { name: 'Parkoló', q: 'parking', cat: '7369,7313' }, ev: { name: 'Elektromos töltő', q: 'electric vehicle station', cat: '7309' } };
async function nearby(p, type, key, radius) {
  const params = new URLSearchParams({ key, lat: String(p.lat), lon: String(p.lon), radius: String(radius), limit: '10', categorySet: PLACE_TYPES[type].cat, language: 'hu-HU' });
  const res = await timedFetch(`${TT}/search/2/nearbySearch/.json?${params}`, null, 8000);
  if (!res.ok) throw await ttError(res);
  const data = await res.json();
  return (data.results || []).map((r) => ({
    name: String(r.poi?.name || PLACE_TYPES[type].name), sub: String(r.address?.freeformAddress || ''),
    lat: r.position.lat, lng: r.position.lon, detour: null, dist: r.dist ?? null,
  }));
}

// Petrol stations, parking or chargers along the route ahead. points: [[lng, lat], ...] starting at the car.
// TomTom's along-route search returns only its top picks, so nearby searches every few km fill the gaps.
export async function alongRoute(points, type, key) {
  const step = Math.max(1, Math.ceil(points.length / 400));
  const route = { points: points.filter((_, i) => i % step === 0 || i === points.length - 1).map(([lon, lat]) => ({ lat, lon })) };
  const along = (async () => {
    const params = new URLSearchParams({ key, maxDetourTime: '600', limit: '20', categorySet: PLACE_TYPES[type].cat, language: 'hu-HU' });
    const res = await timedFetch(`${TT}/search/2/searchAlongRoute/${encodeURIComponent(PLACE_TYPES[type].q)}.json?${params}`, null, 8000, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ route }),
    });
    if (!res.ok) throw await ttError(res);
    const data = await res.json();
    return (data.results || []).map((r) => ({
      name: String(r.poi?.name || PLACE_TYPES[type].name), sub: String(r.address?.freeformAddress || ''),
      lat: r.position.lat, lng: r.position.lon, detour: r.detourTime ?? null,
    }));
  })();
  // sample points about every 4 km, at most 12 of them
  const samples = [route.points[0]];
  let acc = 0;
  for (let i = 1; i < route.points.length && samples.length < 12; i++) {
    const a = route.points[i - 1], b = route.points[i];
    acc += metres({ lat: a.lat, lng: a.lon }, { lat: b.lat, lng: b.lon });
    if (acc >= 4000) { samples.push(b); acc = 0; }
  }
  const found = await Promise.allSettled([along, ...samples.map((p) => nearby(p, type, key, 2500))]);
  const all = found.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  if (!all.length && found.every((r) => r.status === 'rejected')) throw found[0].reason;
  // keep one entry per station, preferring the one that knows the detour time
  const out = [];
  for (const r of all.sort((x, y) => (x.detour == null) - (y.detour == null))) {
    if (!out.some((o) => metres(o, r) < 60)) out.push(r);
  }
  return out;
}
export const trafficTiles = (key) => `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${encodeURIComponent(key)}&tileSize=256`;

// ---------- shared pothole map (Supabase)
// The anon key is public by design: the database only allows reading and the two report/vote functions.
const SB_URL = 'https://jgbztxplygotlnalmasg.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpnYnp0eHBseWdvdGxuYWxtYXNnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4NjAwOTgsImV4cCI6MjExMjQzNjA5OH0.Tq27piL3g-1FEU1St6dPOV4xGmDvQas930j1JxBCnCg';
const sbHeaders = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' };
const fromRow = (r) => ({ id: r.id, lat: r.lat, lng: r.lng, severity: r.severity, count: r.count, t: Date.parse(r.updated_at) || Date.now(), source: r.source, shared: true });

// Live potholes inside [minLng, minLat, maxLng, maxLat].
export async function sharedPotholes(box) {
  const q = `select=id,lat,lng,severity,count,source,updated_at&lat=gte.${box[1]}&lat=lte.${box[3]}&lng=gte.${box[0]}&lng=lte.${box[2]}&limit=5000`;
  const res = await timedFetch(`${SB_URL}/rest/v1/potholes?${q}`, null, 10000, { headers: sbHeaders });
  if (!res.ok) throw new Error(`supabase HTTP ${res.status}`);
  return (await res.json()).map(fromRow);
}
async function rpc(name, body) {
  const res = await timedFetch(`${SB_URL}/rest/v1/rpc/${name}`, null, 10000, { method: 'POST', headers: sbHeaders, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`supabase HTTP ${res.status}`);
  return res.json();
}
export const reportShared = (p) => rpc('report_pothole', { p_lat: p.lat, p_lng: p.lng, p_severity: p.severity, p_source: p.source }).then((r) => (r && r.id ? fromRow(r) : null));
export const voteShared = (id, still) => rpc('vote_pothole', { p_id: id, p_still: still });
// Other OnWay drivers: send our position, and get the others within `km`.
export const pingDriver = (id, p, heading, speed) => rpc('drivers_ping', { p_id: id, p_lat: p.lat, p_lng: p.lng, p_heading: heading ?? -1, p_speed: Math.max(0, Math.min(90, speed ?? 0)) }).catch(() => {});
export const nearDrivers = (id, p, km) => rpc('drivers_near', { p_id: id, p_lat: p.lat, p_lng: p.lng, p_km: km });
