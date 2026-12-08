// Free public services. shortcut: OSRM's demo server and Photon are fair-use only; move to own/keyed servers before a public launch.
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const PHOTON = 'https://photon.komoot.io/api/';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

function timedFetch(url, signal, ms) {
  const c = new AbortController();
  const timer = setTimeout(() => c.abort(), ms);
  signal?.addEventListener('abort', () => c.abort(), { once: true });
  return fetch(url, { signal: c.signal })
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

export async function routes(from, to) {
  const url = `${OSRM}${from.lng},${from.lat};${to.lng},${to.lat}?alternatives=3&steps=true&geometries=geojson&overview=full`;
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
export async function trafficRoutes(from, to, key) {
  const params = new URLSearchParams({
    key, traffic: 'true', maxAlternatives: '2', instructionsType: 'text', language: 'hu-HU',
    routeRepresentation: 'polyline', computeTravelTimeFor: 'all', travelMode: 'car',
  });
  const res = await timedFetch(`https://api.tomtom.com/routing/1/calculateRoute/${from.lat},${from.lng}:${to.lat},${to.lng}/json?${params}`, null, 10000);
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 120);
    throw new Error(`${res.status === 403 || res.status === 401 ? 'key' : 'tomtom'} HTTP ${res.status} ${body}`);
  }
  const data = await res.json();
  if (!data.routes?.length) throw new Error('no route');
  return data.routes.map((r) => ({
    coords: r.legs.flatMap((l) => l.points.map((p) => [p.longitude, p.latitude])),
    duration: r.summary.travelTimeInSeconds,
    distance: r.summary.lengthInMeters,
    delay: r.summary.trafficDelayInSeconds || 0,
    steps: (r.guidance?.instructions || []).map((i) => ({
      maneuver: { type: /ROUNDABOUT/.test(i.maneuver) ? 'roundabout' : i.maneuver === 'ARRIVE' ? 'arrive' : i.maneuver === 'DEPART' ? 'depart' : 'turn', modifier: TT_MODIFIER(i.maneuver || ''), location: [i.point.longitude, i.point.latitude] },
      name: '',
      text: String(i.message || ''),
    })),
  }));
}
export const trafficTiles = (key) => `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${encodeURIComponent(key)}&tileSize=256`;
