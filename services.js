// Free public services. shortcut: OSRM's demo server and Photon are fair-use only; move to own/keyed servers before a public launch.
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const PHOTON = 'https://photon.komoot.io/api/';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

async function photon(q, near, signal) {
  const params = new URLSearchParams({ q, limit: '6' });
  if (near) { params.set('lat', String(near.lat)); params.set('lon', String(near.lng)); }
  const res = await fetch(`${PHOTON}?${params}`, { signal });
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
  const res = await fetch(`${NOMINATIM}?${params}`, { signal });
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

// Photon first; if it fails or finds nothing, Nominatim.
export async function search(q, near, signal) {
  try {
    const list = await photon(q, near, signal);
    if (list.length) return list;
  } catch (err) { if (err.name === 'AbortError') throw err; }
  return nominatim(q, near, signal);
}

export async function routes(from, to) {
  const url = `${OSRM}${from.lng},${from.lat};${to.lng},${to.lat}?alternatives=3&steps=true&geometries=geojson&overview=full`;
  const res = await fetch(url);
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
