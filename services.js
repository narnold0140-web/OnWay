// Free public services. shortcut: OSRM's demo server and Photon are fair-use only; move to own/keyed servers before a public launch.
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const PHOTON = 'https://photon.komoot.io/api/';

export async function search(q, near, signal) {
  const params = new URLSearchParams({ q, limit: '6' });
  if (near) { params.set('lat', near.lat); params.set('lon', near.lng); }
  const res = await fetch(`${PHOTON}?${params}`, { signal });
  if (!res.ok) throw new Error(`search ${res.status}`);
  const data = await res.json();
  return (data.features || []).map((f) => {
    const p = f.properties || {};
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const name = p.name || street || p.city || 'Ismeretlen hely';
    const sub = [p.name ? street : '', p.city || p.town || p.village || '', p.country && p.country !== 'Magyarország' ? p.country : '']
      .filter(Boolean).join(', ');
    return { name: String(name), sub: String(sub), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
  });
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
