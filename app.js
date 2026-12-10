import { createDetector, metres, addHit } from './detect.js';
import { cumulative, project, scoreRoute, labelRoutes, instruction, formatDist, formatDur, qualityColor, qualityWord, createOdometer, isDaylight, navZoom } from './nav.js';
import { search, routes as osrmRoutes, trafficRoutes, trafficTiles, incidents as fetchIncidents, alongRoute, PLACE_TYPES, sharedPotholes, reportShared, voteShared, pingDriver, nearDrivers } from './services.js';

const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const DAY_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const FALLBACK_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const SZEGED = { lat: 46.253, lng: 20.1414 };
// Bump together with CACHE in sw.js, so the settings show which version is running.
const APP_VERSION = '29 (látjuk egymást)';
const K = { potholes: 'onway.potholes.v1', sens: 'onway.sensitivity.v1', auto: 'onway.auto.v1', places: 'onway.places.v1', recent: 'onway.recent.v1', ttKey: 'onway.tomtom.v1', prefs: 'onway.prefs.v1', queue: 'onway.queue.v1' };

const $ = (id) => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('Nem sikerült menteni a telefonra.'); } };
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const clock = (d) => d.toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));

let potholes = load(K.potholes, []);
let sensitivity = load(K.sens, 7);
let autoDetect = load(K.auto, true);
let places = load(K.places, {});
let recent = load(K.recent, []);
// shortcut: the key ships in the public page, so anyone could use its free daily quota; move routing behind a small server before a public launch
const DEFAULT_TT_KEY = '0eUf1Nk11X8NEjhwxb8CnAqkIe6sKaY5';
let ttKey = load(K.ttKey, '') || DEFAULT_TT_KEY;
// Live traffic when the user has a TomTom key; otherwise free routing without traffic.
let prefs = { avoidUnpaved: true, avoidToll: false, avoidMotorway: false, vehicle: 'car', speedWarn: true, share: false, ...load(K.prefs, {}) };
const ttOpts = (extra = {}) => ({
  travelMode: prefs.vehicle,
  avoid: [prefs.avoidUnpaved && 'unpavedRoads', prefs.avoidToll && 'tollRoads', prefs.avoidMotorway && 'motorways'].filter(Boolean),
  ...extra,
});
// opts: { via, departAt }
async function fetchRoutes(from, to, opts = {}) {
  if (ttKey) {
    try { return await trafficRoutes(from, to, ttKey, ttOpts(opts)); }
    catch (err) { toast(String(err.message).startsWith('key') ? 'A TomTom kulcs nem működik, forgalom nélkül tervezek.' : 'A forgalmi adat most nem elérhető, forgalom nélkül tervezek.'); }
  }
  return osrmRoutes(from, to, opts.via);
}

// ---------- traffic incidents (accidents, closures, roadworks)
let incidentList = [];
let shownIncidents = new Set();
const INCIDENT_COLOR = (cat) => (cat === 8 || cat === 1 ? '#FF5F57' : cat === 9 || cat === 7 ? '#F2C14E' : '#FF9A80');
function boxOf(coordsList, pad = 0.01) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const coords of coordsList) for (const [x, y] of coords) b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
  b = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
  // shortcut: TomTom answers boxes up to about 10 000 km²; for longer trips only the first ~40 km around the start are checked
  const km2 = (b[2] - b[0]) * 77 * (b[3] - b[1]) * 111;
  if (km2 > 9000) { const [x, y] = coordsList[0][0]; b = [x - 0.25, y - 0.18, x + 0.25, y + 0.18]; }
  return b;
}
async function loadIncidents(coordsList, future = false) {
  if (!ttKey || !coordsList.length) return;
  try {
    incidentList = await fetchIncidents(boxOf(coordsList), ttKey, future);
    map.getSource('incidents')?.setData(incidentData());
  } catch { /* the map just shows no incidents */ }
}
const incidentData = () => ({
  type: 'FeatureCollection',
  features: incidentList.filter((i) => shownIncidents.has(i.id)).flatMap((i) => [
    ...(i.line ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: i.line }, properties: { id: i.id, color: INCIDENT_COLOR(i.cat) } }] : []),
    { type: 'Feature', geometry: { type: 'Point', coordinates: i.pts[0] }, properties: { id: i.id, color: INCIDENT_COLOR(i.cat) } },
  ]),
});
// Incidents that touch a route (not plain jams, the travel time already counts those), with their distance along it.
function routeIncidents(coords, cum) {
  const out = [];
  for (const i of incidentList) {
    if (i.cat === 6 || !i.pts.length) continue;
    const hits = i.pts.map((p) => project(coords, cum, { lng: p[0], lat: p[1] })).filter((h) => h.off <= 40);
    if (hits.length) out.push({ inc: i, along: Math.min(...hits.map((h) => h.along)) });
  }
  return out.sort((a, b) => a.along - b.along);
}
function showIncidents(ids) { shownIncidents = new Set(ids); map.getSource('incidents')?.setData(incidentData()); }
// Slowdowns on the route itself, coloured by how bad they are.
let jamRoute = null;
function setJams(route, snap = null) {
  jamRoute = route;
  const from = snap?.i ?? 0;
  const features = (route?.jams || []).filter((j) => j.to >= from).map((j) => {
    const coords = route.coords.slice(Math.max(j.from, from), j.to + 1);
    if (snap && j.from < from) coords.unshift([snap.lng, snap.lat]);
    return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { color: j.mag >= 3 ? '#FF5F57' : '#F2C14E' } };
  }).filter((f) => f.geometry.coordinates.length > 1);
  map.getSource('jams')?.setData({ type: 'FeatureCollection', features });
}
function incidentSummary(list) {
  const counts = {};
  for (const { inc } of list) counts[inc.name] = (counts[inc.name] || 0) + 1;
  return Object.entries(counts).map(([n, c]) => `${c} ${n.toLowerCase()}`).join(', ');
}
const detector = createDetector({ threshold: 13 - sensitivity });

// ---------- toast
let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------- views
const VIEWS = ['home', 'routes', 'nav', 'summary'];
function show(name) {
  for (const v of VIEWS) $(`v-${v}`).hidden = v !== name;
  requestAnimationFrame(() => map.resize());
}

// ---------- map
let mapStyle = isDaylight(new Date(), SZEGED.lat, SZEGED.lng) ? DAY_STYLE : STYLE;
const map = new maplibregl.Map({ container: 'map', style: mapStyle, center: [SZEGED.lng, SZEGED.lat], zoom: 13, attributionControl: { compact: true } });
let styleFailed = false;
// Light map between sunrise and sunset where you are, dark otherwise.
function updateMapStyle() {
  const here = pos || SZEGED;
  const want = isDaylight(new Date(), here.lat, here.lng) ? DAY_STYLE : STYLE;
  if (want !== mapStyle && !styleFailed) { mapStyle = want; map.setStyle(want); }
}
setInterval(updateMapStyle, 5 * 60 * 1000);
map.on('error', (e) => {
  if (!styleFailed && !map.isStyleLoaded() && /style|404|fetch/i.test(String(e?.error?.message || ''))) { styleFailed = true; map.setStyle(FALLBACK_STYLE); }
});
const empty = { type: 'FeatureCollection', features: [] };
let routeData = empty;
const potholeData = () => ({
  type: 'FeatureCollection',
  features: potholes.map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { id: p.id, severity: p.severity } })),
});
const sevColor = ['case', ['==', ['get', 'severity'], 'high'], '#FF5F57', '#F2C14E'];
map.on('style.load', () => {
  requestAnimationFrame(() => setJams(jamRoute));
  if (map.hasImage && !map.hasImage('ow-arrow')) map.addImage('ow-arrow', arrowImage(), { sdf: true });
  map.addSource('drivers', { type: 'geojson', data: driverData() });
  map.addLayer({ id: 'drivers', type: 'symbol', source: 'drivers',
    layout: { 'icon-image': 'ow-arrow', 'icon-size': 0.5, 'icon-rotate': ['get', 'heading'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-color': ['step', ['get', 'kmh'], '#FF5F57', 10, '#F2C14E', 40, '#5FD39A'], 'icon-halo-color': '#0F1B26', 'icon-halo-width': 1.5, 'icon-opacity': 0.9 } });
  map.addSource('routes', { type: 'geojson', data: routeData });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'sel'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0F1B26', 'line-width': 12 } });
  map.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'sel'] },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['==', ['get', 'sel'], 1], 7, 4], 'line-opacity': ['case', ['==', ['get', 'sel'], 1], 1, 0.45] } });
  map.addSource('jams', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'jams', type: 'line', source: 'jams', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 7 } });
  map.addSource('incidents', { type: 'geojson', data: incidentData() });
  map.addLayer({ id: 'incident-line', type: 'line', source: 'incidents', filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-dasharray': [1, 1.5], 'line-opacity': 0.85 } });
  map.addLayer({ id: 'incident', type: 'circle', source: 'incidents', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 8, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#0F1B26', 'circle-stroke-width': 3 } });
  map.addSource('potholes', { type: 'geojson', data: potholeData() });
  map.addLayer({ id: 'pothole-halo', type: 'circle', source: 'potholes', paint: { 'circle-radius': ['case', ['==', ['get', 'severity'], 'high'], 16, 12], 'circle-color': sevColor, 'circle-opacity': 0.18 } });
  map.addLayer({ id: 'pothole', type: 'circle', source: 'potholes', paint: { 'circle-radius': ['case', ['==', ['get', 'severity'], 'high'], 7, 5.5], 'circle-color': sevColor, 'circle-stroke-color': '#0F1B26', 'circle-stroke-width': 2 } });
});
// ---------- other OnWay drivers (opt-in, anonymous): a new id every trip, nothing sent near start or destination
let drivers = [], liveTimer = null;
function arrowImage() {
  const c = document.createElement('canvas'); c.width = c.height = 48;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.beginPath(); g.moveTo(24, 4); g.lineTo(40, 42); g.lineTo(24, 33); g.lineTo(8, 42); g.closePath(); g.fill();
  const d = g.getImageData(0, 0, 48, 48);
  return { width: 48, height: 48, data: d.data };
}
function driverData() {
  return { type: 'FeatureCollection', features: drivers.map((d) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [d.lng, d.lat] }, properties: { heading: d.heading ?? 0, kmh: Math.round(d.speed * 3.6), age: d.age_s } })) };
}
function startLive() {
  stopLive();
  if (!prefs.share || !nav) return;
  liveTick();
  liveTimer = setInterval(liveTick, 5000);
}
function stopLive() {
  clearInterval(liveTimer); liveTimer = null;
  drivers = [];
  map.getSource('drivers')?.setData(driverData());
}
async function liveTick() {
  if (!nav || !pos || !prefs.share) return;
  nav.start ??= pos;
  const nearEnds = metres(pos, nav.start) < 500 || (nav.dest && metres(pos, nav.dest) < 500);
  if ((speed ?? 0) * 3.6 > 5 && !nearEnds) pingDriver(nav.liveId, pos, heading, speed);
  try { drivers = await nearDrivers(nav.liveId, pos, 10); } catch { return; }
  if (!nav) return;
  map.getSource('drivers')?.setData(driverData());
  if (nav.route) navFix(0); // a slow-traffic warning should not wait for the next GPS fix
}
// Three or more OnWay drivers crawling within 300 m of each other ahead on the route = slow traffic.
function liveJam(along) {
  const slow = drivers.filter((d) => d.speed < 2.8).map((d) => project(nav.route.coords, nav.cum, d)).filter((p) => p.off <= 25 && p.along > along && p.along - along <= 2000).map((p) => p.along).sort((a, b) => a - b);
  for (let i = 0; i + 2 < slow.length; i++) if (slow[i + 2] - slow[i] <= 300) return { along: slow[i], count: slow.filter((a) => a >= slow[i] && a - slow[i] <= 300).length };
  return null;
}
const nearbyText = () => (prefs.share && drivers.length ? `, ${drivers.length} OnWay-es a közelben` : '');
map.on('click', 'drivers', (e) => {
  const p = e.features[0].properties;
  const box = el('div', { style: 'display:flex;flex-direction:column;gap:2px;font-size:13px' }, el('b', { textContent: `${p.kmh} km/h`, style: 'font-size:15px' }), el('span', { className: 'muted', textContent: p.age < 10 ? 'épp most frissült' : `${p.age} másodperce frissült` }));
  new maplibregl.Popup({ closeButton: false, offset: 12 }).setLngLat(e.lngLat).setDOMContent(box).addTo(map);
});

function setRoutesOnMap(fc) { routeData = fc; map.getSource('routes')?.setData(fc); }
function savePotholes() { save(K.potholes, potholes); map.getSource('potholes')?.setData(potholeData()); if (nav) rescoreNav(); }

// ---------- shared map sync: reports and votes wait in a queue until the network is there
let queue = load(K.queue, []);
let flushing = false;
function enqueue(op) { queue.push(op); save(K.queue, queue); flushQueue(); }
async function flushQueue() {
  if (flushing || !queue.length) return;
  flushing = true;
  try {
    while (queue.length) {
      const op = queue[0];
      if (op.type === 'report') {
        const row = await reportShared(op);
        if (row) {
          // the server's row replaces the local one; a report that merged into a known pothole updates it
          potholes = potholes.filter((p) => p.id !== op.localId && p.id !== row.id);
          potholes.push(row);
          savePotholes();
        }
      } else if (op.type === 'vote') {
        await voteShared(op.id, op.still);
      }
      queue.shift();
      save(K.queue, queue);
    }
  } catch { /* offline or server busy: try again later */ }
  flushing = false;
}
setInterval(flushQueue, 60000);
window.addEventListener('online', flushQueue);

// Potholes others reported, around `box` [minLng, minLat, maxLng, maxLat]; local unsent ones stay.
async function loadShared(box) {
  try {
    const shared = await sharedPotholes(box);
    const inBox = (p) => p.lng >= box[0] && p.lng <= box[2] && p.lat >= box[1] && p.lat <= box[3];
    potholes = [...potholes.filter((p) => !p.shared || !inBox(p)), ...shared];
    savePotholes();
  } catch { /* keep what we have */ }
}
const aroundBox = (p) => [p.lng - 0.6, p.lat - 0.4, p.lng + 0.6, p.lat + 0.4];
function addPothole(hit) {
  const before = potholes.length;
  potholes = addHit(potholes, hit);
  savePotholes();
  enqueue({ type: 'report', localId: hit.id, lat: hit.lat, lng: hit.lng, severity: hit.severity, source: hit.source });
  return potholes.length > before;
}
function confirmPothole(p) {
  p.count += 1; p.t = Date.now(); savePotholes();
  enqueue(p.shared ? { type: 'vote', id: p.id, still: true } : { type: 'report', localId: p.id, lat: p.lat, lng: p.lng, severity: p.severity, source: 'manual' });
}
function removePothole(id) {
  const p = potholes.find((x) => x.id === id);
  potholes = potholes.filter((x) => x.id !== id);
  savePotholes();
  if (p?.shared) enqueue({ type: 'vote', id, still: false });
  else { queue = queue.filter((op) => op.localId !== id); save(K.queue, queue); }
}
setInterval(() => { if (pos) loadShared(aroundBox(pos)); }, 10 * 60 * 1000);

map.on('click', 'pothole', (e) => {
  const id = e.features[0].properties.id;
  const p = potholes.find((x) => x.id === id);
  if (!p) return;
  const del = el('button', { textContent: p.shared ? 'Már nincs itt' : 'Törlés' });
  const box = el('div', {}, el('b', { textContent: p.severity === 'high' ? 'Mély kátyú' : 'Kátyú' }),
    el('div', { className: 'muted', style: 'font-size:13px;margin-top:2px', textContent: `${p.count}× jelezve, utoljára ${new Date(p.t).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` }), del);
  const popup = new maplibregl.Popup({ closeButton: false, offset: 12 }).setLngLat(e.lngLat).setDOMContent(box).addTo(map);
  del.addEventListener('click', () => { removePothole(id); popup.remove(); toast(p.shared ? 'Jeleztem, hogy már nincs ott.' : 'Kátyú törölve.'); });
});

map.on('click', 'incident', (e) => {
  const i = incidentList.find((x) => x.id === e.features[0].properties.id);
  if (!i) return;
  const box = el('div', {}, el('b', { textContent: i.name }),
    ...(i.text ? [el('div', { style: 'font-size:13px;margin-top:2px', textContent: i.text })] : []),
    ...(i.road ? [el('div', { className: 'muted', style: 'font-size:12.5px;margin-top:2px', textContent: i.road })] : []));
  new maplibregl.Popup({ closeButton: false, offset: 12 }).setLngLat(e.lngLat).setDOMContent(box).addTo(map);
});
const puckEl = el('div', { className: 'puck' });
puckEl.innerHTML = '<span class="halo"></span><span class="dot"></span><svg class="arrow" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 4 L33 34 L20 27 L7 34 Z" fill="#FFFFFF" stroke="#0F1B26" stroke-width="2.5" stroke-linejoin="round"/><path d="M20 4 L20 27 L7 34 Z" fill="#DDE8EF"/></svg>';
// flat on the map and turned with it, so the arrow points the way you drive in 2D and 3D
const puck = new maplibregl.Marker({ element: puckEl, rotationAlignment: 'map', pitchAlignment: 'map' });
let puckAt = null, puckAnim = 0, puckOnMap = false;
// glide the marker to each new fix instead of jumping, in step with the camera
// Where the car is on the route: the nearest point of the line and the line's direction there, when within 25 m.
function snapToRoute(p) {
  if (!nav?.route) return null;
  const pr = project(nav.route.coords, nav.cum, p);
  if (pr.off > 25) return null;
  const a = nav.route.coords[pr.i - 1], b = nav.route.coords[pr.i];
  const dx = (b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), dy = b[1] - a[1];
  return { lng: a[0] + (b[0] - a[0]) * pr.t, lat: a[1] + (b[1] - a[1]) * pr.t, i: pr.i, bearing: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 };
}
// The route line and jams start at the car, so the part already driven disappears.
function trimNavLine(snap) {
  if (!snap || !nav?.route || snap.i === nav.trimmedAt) return;
  nav.trimmedAt = snap.i;
  setRoutesOnMap({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[snap.lng, snap.lat], ...nav.route.coords.slice(snap.i)] }, properties: { color: qualityColor(nav.score), sel: 1 } }] });
  setJams(nav.route, snap);
}
function movePuck(to, bearing) {
  const from = puckAt || to;
  const t0 = performance.now(), dur = puckAt ? 900 : 0;
  cancelAnimationFrame(puckAnim);
  const tick = (now) => {
    const k = dur ? Math.min(1, (now - t0) / dur) : 1;
    puckAt = { lng: from.lng + (to.lng - from.lng) * k, lat: from.lat + (to.lat - from.lat) * k };
    puck.setLngLat([puckAt.lng, puckAt.lat]);
    if (k < 1) puckAnim = requestAnimationFrame(tick);
  };
  // a marker needs its position before it goes on the map, and only once
  if (!puckOnMap) { puck.setLngLat([from.lng, from.lat]).addTo(map); puckOnMap = true; }
  puckAnim = requestAnimationFrame(tick);
  const dir = bearing ?? heading;
  const moving = dir != null && speed != null && speed > 1.5;
  puckEl.classList.toggle('heading', moving);
  if (moving) puck.setRotation(dir);
}
const destPin = new maplibregl.Marker({ element: el('div', { className: 'pin' }), anchor: 'bottom' });
const viaEl = el('div', { className: 'via-pin' });
viaEl.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v14M3 20h12M14 10h2a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 3 0V9l-3-3M7 8h4"/></svg>';
const viaPin = new maplibregl.Marker({ element: viaEl });
function setVia(v) {
  nav.via = v;
  if (v) viaPin.setLngLat([v.lng, v.lat]).addTo(map); else viaPin.remove();
}

// ---------- location
let centred = false;
const odometer = createOdometer();
let pos = null, speed = null, heading = null, lastFix = null, watchId = null;
const fixWaiters = [];
function onFix(f) {
  const next = { lat: f.coords.latitude, lng: f.coords.longitude, t: f.timestamp };
  let step = 0;
  if (lastFix) {
    step = metres(lastFix, next);
    const dt = (next.t - lastFix.t) / 1000;
    speed = f.coords.speed != null && Number.isFinite(f.coords.speed) && f.coords.speed >= 0 ? f.coords.speed : dt > 0 ? step / dt : null;
  }
  heading = f.coords.heading != null && Number.isFinite(f.coords.heading) ? f.coords.heading : heading;
  lastFix = next;
  pos = next;
  const snap = snapToRoute(pos);
  movePuck(snap || pos, snap?.bearing);
  if (!centred && !nav && !plan) { map.jumpTo({ center: [pos.lng, pos.lat], zoom: 15 }); centred = true; updateMapStyle(); loadShared(aroundBox(pos)); flushQueue(); }
  while (fixWaiters.length) fixWaiters.shift()(pos);
  const gpsSpeed = f.coords.speed != null && Number.isFinite(f.coords.speed) && f.coords.speed >= 0 ? f.coords.speed : null;
  const moved = odometer.step({ ...next, accuracy: f.coords.accuracy ?? 20, speed: gpsSpeed });
  if (nav) navFix(moved);
}
function onGeoError(err) {
  toast(err.code === 1 ? 'Helyadat nélkül nem tudok navigálni. Engedélyezd a böngésző beállításaiban.' : 'Nem találom a helyed. Próbáld szabad ég alatt.');
}
function watchGps() {
  if (!('geolocation' in navigator)) { toast('Ez a böngésző nem ad helyadatot.'); return; }
  if (watchId === null) watchId = navigator.geolocation.watchPosition(onFix, onGeoError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function getPos(timeout = 12000) {
  watchGps();
  if (pos) return Promise.resolve(pos);
  return new Promise((resolve, reject) => {
    fixWaiters.push(resolve);
    setTimeout(() => reject(new Error('no fix')), timeout);
  });
}
watchGps(); // the map starts where you are, so ask for location right away

// ---------- home
function renderHome() {
  const h = new Date().getHours();
  const [greet, part] = h >= 5 && h < 9 ? ['Jó reggelt!', 'reggeli'] : h >= 9 && h < 18 ? ['Jó napot!', 'napi'] : ['Jó estét!', 'esti'];
  $('greeting').replaceChildren(greet, el('br'), 'Kerüljük ki a kátyúkat?');

  const target = places.home && places.work ? (h < 14 ? places.work : places.home) : places.work || places.home;
  $('usual-wrap').hidden = !target;
  if (target) {
    $('usual-label').textContent = `Szokásos ${part} utad`;
    $('usual-title').textContent = target === places.work ? 'Irány a munkahely' : 'Irány haza';
    $('usual-sub').textContent = target.name;
    $('usual-go').onclick = () => openRoutes(target);
    prefetchRoutes(target);
  }

  const rows = [];
  const icon = (svg, bg, fg) => { const s = el('span', { className: 'ic' }); s.style.background = bg; s.style.color = fg; s.innerHTML = svg; return s; };
  const HOME_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11 12 4l9 7v9H3z"/></svg>';
  const WORK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h16v12H4zM9 8V5h6v3"/></svg>';
  const PIN_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>';
  const row = (ic, title, sub, place) => {
    const b = el('button', { className: 'item' }, ic, el('span', { style: 'flex:1' }, el('b', { textContent: title }), el('small', { textContent: sub })));
    b.addEventListener('click', () => openRoutes(place));
    return b;
  };
  if (places.home) rows.push(row(icon(HOME_SVG, '#173A2C', '#5FD39A'), 'Haza', places.home.name, places.home));
  if (places.work) rows.push(row(icon(WORK_SVG, '#1C2D3D', '#C5D3DE'), 'Munkahely', places.work.name, places.work));
  for (const r of recent.slice(0, 3)) rows.push(row(icon(PIN_SVG, '#3A2220', '#FF9A80'), r.name, r.sub || 'Legutóbbi úti cél', r));
  if (!rows.length) rows.push(el('p', { className: 'muted', style: 'margin:0;font-size:14px', textContent: 'Keress egy úti célt. Az útvonal képernyőjén elmentheted otthonként vagy munkahelyként.' }));
  $('places').replaceChildren(...rows);
}

let searchTimer, searchAbort;
const searchCache = new Map();
const resultRow = (r, extra = '') => {
  const b = el('button', { className: 'item' }, el('span', { style: 'flex:1' }, el('b', { textContent: r.name }), el('small', { textContent: extra || r.sub })));
  b.addEventListener('click', () => { addRecent(r); openRoutes(r); });
  return b;
};
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function localMatches(q) {
  const f = fold(q);
  const own = [places.home && { ...places.home, tag: 'Otthon' }, places.work && { ...places.work, tag: 'Munkahely' }, ...recent.map((r) => ({ ...r, tag: 'Legutóbbi' }))].filter(Boolean);
  const hits = own.filter((p) => fold(`${p.name} ${p.sub || ''} ${p.tag}`).includes(f));
  return hits.filter((p, i) => hits.findIndex((x) => metres(x, p) < 50) === i).slice(0, 3);
}
function onSearchInput(e) {
  const q = e.target.value.trim();
  clearTimeout(searchTimer);
  searchAbort?.abort();
  if (q.length < 2) { $('results').replaceChildren(); $('places').hidden = false; return; }
  $('places').hidden = true;
  const mine = localMatches(q).map((p) => resultRow(p, `${p.tag}, ${p.name}`));
  const render = (list) => $('results').replaceChildren(...mine, ...(list.length ? list.filter((r) => !localMatches(q).some((p) => metres(p, r) < 50)).map((r) => resultRow(r)) : mine.length ? [] : [el('p', { className: 'muted', style: 'margin:0', textContent: 'Nincs találat. Próbáld utcanévvel és várossal.' })]));
  const key = fold(q);
  if (searchCache.has(key)) { render(searchCache.get(key)); return; }
  if (!$('results').querySelector('.item') || mine.length) {
    $('results').replaceChildren(...mine, el('p', { className: 'muted', style: 'margin:0;padding:8px 0', textContent: 'Keresés…' }));
  }
  searchTimer = setTimeout(async () => {
    searchAbort = new AbortController();
    try {
      const list = await search(q, pos || SZEGED, searchAbort.signal, ttKey);
      searchCache.set(key, list);
      prefetchRoutes(list[0]);
      $('places').hidden = true;
      render(list);
    } catch (err) {
      if (!searchAbort.signal.aborted) $('results').replaceChildren(...mine, el('p', { className: 'muted', style: 'margin:0', textContent: `A keresés most nem elérhető. Próbáld újra. (${String(err.message).slice(0, 120)})` }));
    }
  }, 150);
}
$('q').addEventListener('input', onSearchInput);
function addRecent(r) {
  recent = [r, ...recent.filter((x) => x.name !== r.name)].slice(0, 5);
  save(K.recent, recent);
}
// A brand-new field has no typing history, so iOS "shake to undo" has nothing to offer while driving.
function resetSearch() {
  const old = $('q');
  old.blur();
  const fresh = old.cloneNode(false);
  fresh.value = '';
  fresh.addEventListener('input', onSearchInput);
  old.replaceWith(fresh);
  $('results').replaceChildren();
  $('places').hidden = false;
}

// ---------- routes
let plan = null; // { dest, options: [{ route, label, recommended, score, hits }], sel }
async function openRoutes(dest) {
  resetSearch();
  plan = { dest, options: [], sel: 0, departAt: plan?.dest === dest ? plan.departAt : null };
  show('routes');
  $('routes-title').textContent = `Útvonalak ide: ${dest.name}`;
  $('start-nav').disabled = true;
  $('route-list').replaceChildren(el('p', { className: 'muted', style: 'margin:0', textContent: 'Útvonalat tervezek…' }));
  $('route-status').textContent = '';
  destPin.setLngLat([dest.lng, dest.lat]).addTo(map);
  let from;
  try { from = await getPos(); } catch { return routeError('Nem találom a helyed, ezért nem tudok útvonalat tervezni.'); }
  const myPlan = plan;
  const cached = cachedRoutes(from, dest, plan.departAt);
  if (cached) { showRoutes(myPlan, cached, 'tomtom', true); afterRoutes(myPlan); return; }

  // ask the quick and the full TomTom answer at once, and the free router as a backup; show whatever is best so far
  let rank = 0, got = false;
  const take = (raw, level, fit) => {
    if (plan !== myPlan || nav || level < rank || !raw?.length) return;
    rank = level; got = true;
    showRoutes(myPlan, raw, level >= 2 ? 'tomtom' : 'osrm', fit);
    if (level === 3) putCache(from, dest, plan.departAt, raw);
  };
  const jobs = [];
  if (ttKey) {
    const o = ttOpts({ departAt: plan.departAt });
    jobs.push(trafficRoutes(from, dest, ttKey, { ...o, alternatives: 0, timeout: 8000 }).then((r) => take(r, 2, rank < 1)));
    jobs.push(trafficRoutes(from, dest, ttKey, { ...o, timeout: 12000 }).then((r) => take(r, 3, rank < 1)));
  }
  // the free router only fills in when TomTom is slow or missing
  jobs.push(new Promise((ok) => setTimeout(ok, ttKey ? 2500 : 0)).then(() => (rank ? null : osrmRoutes(from, dest))).then((r) => r && take(r, 1, true)));
  $('route-status').textContent = '';
  const results = await Promise.allSettled(jobs);
  if (plan !== myPlan) return;
  if (!got) return routeError('Most nem sikerült útvonalat tervezni. Ellenőrizd az internetet, és próbáld újra.');
  if (ttKey && rank < 2) toast(results.slice(0, 2).some((r) => String(r.reason?.message || '').startsWith('key')) ? 'A TomTom kulcs nem működik, forgalom nélkül tervezek.' : 'A forgalmi adat most nem elérhető, forgalom nélkül tervezek.');
  afterRoutes(myPlan);
}
// Draw a set of routes; keeps the chosen kind of route selected when a better answer replaces the first one.
function showRoutes(p, raw, source, fit) {
  const scored = raw.map((r) => ({ ...r, ...scoreRoute(r.coords, potholes) }));
  const keep = p.options[p.sel]?.label;
  p.raw = raw;
  p.options = labelRoutes(scored).map((o) => ({ ...o, route: scored[o.i] }));
  p.fastest = scored.reduce((a, b) => (b.duration < a.duration ? b : a));
  p.sel = Math.max(0, p.options.findIndex((o) => o.label === keep));
  $('route-status').textContent = source === 'osrm' && ttKey ? 'Forgalmi adatok betöltése…' : '';
  renderRoutes();
  if (fit) {
    const b = new maplibregl.LngLatBounds();
    for (const o of p.options) for (const c of o.route.coords) b.extend(c);
    map.fitBounds(b, { padding: { top: 90, left: 40, right: 40, bottom: document.querySelector('#v-routes .sheet').offsetHeight + 30 }, duration: 700 });
  }
}
// Potholes and incidents load after the routes are on screen, then the cards update.
function afterRoutes(p) {
  $('route-status').textContent = '';
  const coords = p.options.map((o) => o.route.coords);
  const box = boxOf(coords, 0.02);
  Promise.all([loadShared(box), loadIncidents(coords, !!p.departAt)]).then(() => {
    if (plan === p && p.raw && !nav) showRoutes(p, p.raw, 'tomtom', false);
  });
}

// Routes planned in the last 3 minutes from about the same place are reused; tapping a place starts planning early.
const routeCache = new Map();
const cacheKey = (from, to, departAt) => `${from.lat.toFixed(3)},${from.lng.toFixed(3)}>${to.lat.toFixed(4)},${to.lng.toFixed(4)}|${departAt ? departAt.getTime() : 'now'}|${JSON.stringify(ttOpts())}`;
function cachedRoutes(from, to, departAt) {
  const hit = routeCache.get(cacheKey(from, to, departAt));
  return hit && Date.now() - hit.t < 180000 ? hit.raw : null;
}
function putCache(from, to, departAt, raw) { routeCache.set(cacheKey(from, to, departAt), { t: Date.now(), raw }); }
const prefetching = new Set();
function prefetchRoutes(dest) {
  if (!ttKey || !pos || !dest) return;
  const k = cacheKey(pos, dest, null);
  if (prefetching.has(k) || cachedRoutes(pos, dest, null)) return;
  prefetching.add(k);
  const from = pos;
  trafficRoutes(from, dest, ttKey, ttOpts({ timeout: 12000 })).then((raw) => putCache(from, dest, null, raw)).catch(() => {}).finally(() => prefetching.delete(k));
}
function routeError(text) {
  const retry = el('button', { className: 'secondary ring', textContent: 'Újra' });
  retry.addEventListener('click', () => openRoutes(plan.dest));
  $('route-list').replaceChildren(el('p', { className: 'muted', style: 'margin:0', textContent: text }), retry);
}
function renderRoutes() {
  const cards = plan.options.map((o, i) => {
    const r = o.route;
    const color = qualityColor(r.score);
    const note = r.hits.length ? `${r.hits.length} kátyú az úton` : 'nincs ismert kátyú';
    const jam = r.delay >= 60 ? `, dugó +${Math.round(r.delay / 60)} perc` : r.delay === 0 && ttKey ? ', szabad út' : '';
    const head = el('div', { className: 'rrow' },
      el('span', { style: 'display:flex;align-items:center;gap:8px' }, el('span', { className: 'dot', style: `background:${color}` }), el('b', { textContent: o.label, style: 'font-weight:600' }),
        ...(o.recommended && plan.options.length > 1 ? [el('span', { className: 'badge', textContent: 'Ajánlott' })] : [])),
      el('b', { textContent: formatDur(r.duration), style: 'font-size:18px' }));
    const start = plan.departAt ? plan.departAt.getTime() : Date.now();
    const meta = el('div', { className: 'rrow', style: 'font-size:12.5px' }, el('span', { className: 'muted', textContent: `${formatDist(r.distance)}, érk. ${clock(new Date(start + r.duration * 1000))}${jam}` }), el('span', { textContent: note, style: `color:${color}` }));
    const extras = [incidentSummary(routeIncidents(r.coords, r.cum)), r.unpaved && 'földutas szakasz', r.toll && 'fizetős szakasz'].filter(Boolean).join(', ');
    // the strip is the whole route from start to finish; each pothole sits where it is on the way, in its severity colour
    const total = r.cum?.at(-1) || r.distance || 1;
    const fill = el('span', { style: `width:100%;background:${color};animation-delay:${0.3 + i * 0.1}s` });
    const marks = r.hits.map((h) => {
      const p = potholes.find((x) => x.id === h.id);
      return el('i', { className: 'pmark', style: `left:${Math.min(100, Math.max(0, (h.along / total) * 100)).toFixed(1)}%;background:${p?.severity === 'high' ? 'var(--bad)' : 'var(--mid)'}` });
    });
    const bar = el('div', { className: 'rrow' }, el('span', { className: 'muted', style: 'font-size:11.5px;width:62px', textContent: 'Útminőség' }), el('span', { className: 'bar' }, fill, ...marks), el('b', { style: 'font-size:12px;width:48px;text-align:right', textContent: `${r.score}/100` }));
    const card = el('button', { className: 'rcard enter', style: `animation-delay:${i * 0.1}s` }, head, meta, bar, ...(extras ? [el('div', { style: 'font-size:12.5px;color:var(--mid)', textContent: `Figyelem: ${extras}` })] : []));
    card.setAttribute('aria-pressed', String(i === plan.sel));
    card.addEventListener('click', () => { plan.sel = i; renderRoutes(); });
    return card;
  });
  $('route-list').replaceChildren(...cards);
  const chosen = plan.options[plan.sel];
  setJams(chosen.route);
  showIncidents(plan.options.flatMap((o) => routeIncidents(o.route.coords, o.route.cum).map((h) => h.inc.id)));
  $('start-label').textContent = `Indulás: ${chosen.label}`;
  $('start-nav').disabled = false;
  setRoutesOnMap({ type: 'FeatureCollection', features: plan.options.map((o, i) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: o.route.coords }, properties: { color: qualityColor(o.route.score), sel: i === plan.sel ? 1 : 0 } })) });
}
$('depart').addEventListener('change', (e) => {
  const v = e.target.value ? new Date(e.target.value) : null;
  plan.departAt = v && v.getTime() > Date.now() + 60000 ? v : null;
  $('depart-now').hidden = !plan.departAt;
  if (!plan.departAt && e.target.value) { toast('A múltbeli időpont helyett most indulással tervezek.'); e.target.value = ''; }
  openRoutes(plan.dest);
});
$('depart-now').addEventListener('click', () => { $('depart').value = ''; $('depart-now').hidden = true; plan.departAt = null; openRoutes(plan.dest); });
$('routes-back').addEventListener('click', () => { setJams(null); showIncidents([]); setRoutesOnMap(empty); destPin.remove(); show('home'); });
document.querySelectorAll('[data-save]').forEach((b) => b.addEventListener('click', () => {
  if (!plan) return;
  places = { ...places, [b.dataset.save]: plan.dest };
  save(K.places, places);
  toast(b.dataset.save === 'home' ? 'Elmentettem otthonként.' : 'Elmentettem munkahelyként.');
  renderHome();
}));
$('start-nav').addEventListener('click', () => startNav(plan.options[plan.sel]));
$('free-drive').addEventListener('click', () => startNav(null));

// ---------- navigation
let nav = null, wakeLock = null, following = true;
let view3d = true, northUp = false, overview = false;
async function startNav(option) {
  // iPhone grants motion access only straight from a tap, so ask before anything awaits
  const motionAsk = autoDetect && typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function' ? DeviceMotionEvent.requestPermission() : null;
  nav = {
    option, dest: plan?.dest || null, label: option?.label, startTime: Date.now(), distance: 0, newCount: 0,
    offCount: 0, lastReroute: 0, lastTrafficCheck: Date.now(), lastIncidents: Date.now(), dismissed: new Set(), alertId: null, alertKind: null, arrived: false, via: null, overLimit: false,
    liveId: crypto.randomUUID?.() || '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (Math.random() * 16) >> (c / 4)).toString(16)),
  };
  startLive();
  if (option) { setRoute(option.route); setRoutesOnMap({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: option.route.coords }, properties: { color: qualityColor(option.route.score), sel: 1 } }] }); }
  else { setRoutesOnMap(empty); destPin.remove(); setJams(null); showIncidents([]); }
  show('nav');
  following = true;
  view3d = true; northUp = false; overview = false;
  updateViewButtons();
  $('n-auto').textContent = autoDetect ? 'Be' : 'Ki';
  $('n-new').textContent = '0';
  $('alert').hidden = true;
  $('lanes').hidden = true;
  $('n-limit').hidden = true;
  $('nav-along').hidden = !option || !ttKey;
  $('man-dist').textContent = option ? '–' : 'Kátyúgyűjtés';
  $('man-text').textContent = 'Keresem a helyed…';
  watchGps();
  if (motionAsk) { try { if (await motionAsk !== 'granted') toast('A mozgásérzékelő engedélye nélkül csak kézzel tudsz kátyút jelezni.'); } catch { /* ignore */ } }
  if (autoDetect) window.addEventListener('devicemotion', onMotion);
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* screen may dim */ }
  if (pos) navFix(0);
}
function setRoute(route) {
  nav.route = route;
  nav.cum = cumulative(route.coords);
  nav.total = nav.cum[nav.cum.length - 1];
  nav.lastAlong = null;
  nav.trimmedAt = null;
  nav.stepAt = route.steps.map((s) => project(route.coords, nav.cum, { lat: s.maneuver.location[1], lng: s.maneuver.location[0] }).along);
  rescoreNav();
}
function rescoreNav() {
  if (!nav?.route) return;
  const s = scoreRoute(nav.route.coords, potholes);
  nav.hits = s.hits;
  nav.score = s.score;
  nav.incHits = routeIncidents(nav.route.coords, nav.cum);
  showIncidents(nav.incHits.map((h) => h.inc.id));
  setJams(nav.route, pos ? snapToRoute(pos) : null);
  nav.trimmedAt = null;
}
// Index of the route point just behind `along` (binary search on the cumulative distances).
function pointIndex(along) {
  let lo = 0, hi = nav.cum.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nav.cum[mid] <= along) lo = mid; else hi = mid - 1; }
  return lo;
}
function showSpeedLimit(along) {
  const i = pointIndex(along);
  const sec = (nav.route.speed || []).find((s) => s.from <= i && i < s.to);
  $('n-limit').hidden = !sec;
  if (!sec) return;
  $('n-limit').textContent = Math.round(sec.kmh);
  const over = prefs.speedWarn && speed != null && speed * 3.6 > sec.kmh + 5;
  $('n-speed').style.color = over ? 'var(--bad)' : '';
  if (over && !nav.overLimit) navigator.vibrate?.([80, 60, 80]);
  nav.overLimit = over;
}
const LANE_ANGLE = { STRAIGHT: 0, SLIGHT_RIGHT: 45, RIGHT: 90, SHARP_RIGHT: 135, U_TURN: 180, SHARP_LEFT: -135, LEFT: -90, SLIGHT_LEFT: -45 };
function showLanes(along) {
  const sec = (nav.route.lanes || []).find((s) => { const a = nav.cum[s.from] ?? 0; return a >= along - 20 && a - along <= 600; });
  $('lanes').hidden = !sec || !sec.lanes.some((l) => l.follow);
  if ($('lanes').hidden) return;
  $('lanes').replaceChildren(...sec.lanes.map((l) => {
    const d = l.follow || l.dirs[0] || 'STRAIGHT';
    const box = el('span', { className: `lane${l.follow ? ' on' : ''}` });
    box.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="transform:rotate(${LANE_ANGLE[d] ?? 0}deg)"><path d="M12 20V5M6 11l6-6 6 6"/></svg>`;
    return box;
  }));
}
function navFix(gpsStep) {
  let step = gpsStep;
  if (nav.route) {
    // On the route, progress along it is the most accurate distance; off it, the GPS odometer counts.
    const { off, along } = project(nav.route.coords, nav.cum, pos);
    if (off <= 25 && nav.lastAlong != null) step = Math.max(0, Math.min(300, along - nav.lastAlong));
    nav.lastAlong = off <= 25 ? Math.max(along, nav.lastAlong ?? 0) : null;
  }
  nav.distance += step;
  $('n-speed').textContent = speed != null ? `${Math.round(speed * 3.6)} km/h` : '–';
  const snap = snapToRoute(pos);
  trimNavLine(snap);
  if (following && !overview) {
    let toTurn = null;
    if (nav.route && nav.lastAlong != null) { const nx = nav.stepAt.find((a, i) => i > 0 && a > nav.lastAlong + 5); if (nx != null) toTurn = nx - nav.lastAlong; }
    // smooth the speed so the zoom glides instead of jumping on every GPS fix
    nav.zoomKmh = nav.zoomKmh == null ? (speed ?? 0) * 3.6 : nav.zoomKmh * 0.6 + (speed ?? 0) * 3.6 * 0.4;
    const cam = { center: snap ? [snap.lng, snap.lat] : [pos.lng, pos.lat], zoom: navZoom(nav.zoomKmh, toTurn), pitch: view3d ? 55 : 0, duration: 900, easing: (t) => t, padding: navPadding(0.5) };
    if (northUp) cam.bearing = 0;
    else if (snap && speed > 2) cam.bearing = snap.bearing;
    else if (heading != null && speed > 2) cam.bearing = heading;
    map.easeTo(cam);
  }
  if (!nav.route) return freeDriveFix();

  const { off, along } = project(nav.route.coords, nav.cum, pos);
  if (off > 35) {
    nav.offCount += 1;
    if (nav.offCount >= 2 && Date.now() - nav.lastReroute > 8000) reroute();
  } else nav.offCount = 0;

  const remaining = Math.max(0, nav.total - along);
  if (remaining < 30) return endNav(true);
  const next = nav.stepAt.findIndex((a, i) => i > 0 && a > along + 5);
  const step_ = nav.route.steps[next >= 0 ? next : nav.route.steps.length - 1];
  const ins = instruction(step_);
  $('man-dist').textContent = formatDist(Math.max(0, (next >= 0 ? nav.stepAt[next] : nav.total) - along));
  $('man-text').textContent = step_.name ? `${ins.text}, ${step_.name}` : ins.text;
  if (ttKey && Date.now() - nav.lastTrafficCheck > 120000) trafficCheck(along);
  setArrow(ins.angle);
  const left = nav.route.duration * (remaining / nav.total);
  $('eta-time').textContent = formatDur(left);
  $('eta-sub').textContent = `${formatDist(remaining)}, érkezés ${clock(new Date(Date.now() + left * 1000))}${nearbyText()}`;

  showSpeedLimit(along);
  showLanes(along);
  if (nav.via && metres(pos, nav.via) < 60) { toast(`Megérkeztél: ${nav.via.name}. Folytatjuk az úti célhoz.`); setVia(null); reroute(true); }
  if (ttKey && Date.now() - nav.lastIncidents > 300000) {
    nav.lastIncidents = Date.now();
    loadIncidents([nav.route.coords.slice(pointIndex(along))]).then(() => nav && rescoreNav());
  }

  const ahead = nav.hits.filter((h) => h.along > along && h.along - along <= 2000);
  const incAhead = (nav.incHits || []).filter((h) => h.along > along - 20 && h.along - along <= 2000);
  $('ahead-dot').style.background = nav.via ? 'var(--accent)' : incAhead.length ? 'var(--bad)' : ahead.length ? 'var(--mid)' : 'var(--good)';
  const viaAlong = nav.via ? project(nav.route.coords, nav.cum, nav.via).along : null;
  $('ahead').hidden = !((nav.via && viaAlong > along) || incAhead.length || ahead.length);
  $('ahead-text').textContent = nav.via && viaAlong > along ? `Megálló: ${nav.via.name}, ${formatDist(viaAlong - along)}` : incAhead.length ? `Előttünk: ${incAhead[0].inc.name.toLowerCase()}, ${formatDist(Math.max(0, incAhead[0].along - along))}` : ahead.length ? `Előttünk 2 km-en ${ahead.length} kátyú` : 'Előttünk 2 km-en nincs ismert kátyú';
  const inc = incAhead.find((h) => h.along - along <= 1000 && !nav.dismissed.has(h.inc.id));
  if (inc) return showIncidentAlert(inc.inc, Math.max(0, inc.along - along));
  const jam = prefs.share ? liveJam(along) : null;
  const jamId = jam && `ow-${Math.round(jam.along / 300)}`;
  if (jam && jam.along - along <= 1000 && !nav.dismissed.has(jamId)) return showIncidentAlert({ id: jamId, name: 'Lassú forgalom', text: `${jam.count} OnWay-es autó lassan halad előtted` }, jam.along - along);
  const soon = ahead.filter((h) => h.along - along <= 250 && !nav.dismissed.has(h.id)).sort((a, b) => a.along - b.along)[0];
  showAlert(soon ? potholes.find((p) => p.id === soon.id) : null, soon ? soon.along - along : 0);
}
function showIncidentAlert(i, dist) {
  nav.alertId = i.id;
  nav.alertKind = 'incident';
  $('alert-title').textContent = `${i.name} ${formatDist(dist)}-re`;
  $('alert-sub').textContent = i.text || i.road || 'TomTom forgalmi jelzés';
  $('alert-yes').textContent = 'Rendben';
  $('alert-no').hidden = true;
  if ($('alert').hidden) { $('alert').hidden = false; navigator.vibrate?.([60, 40, 60]); }
}
function freeDriveFix() {
  $('man-dist').textContent = speed != null ? `${Math.round(speed * 3.6)} km/h` : 'Kátyúgyűjtés';
  $('man-text').textContent = autoDetect ? 'Vezess nyugodtan, figyelem az utat' : 'Az automatikus észlelés ki van kapcsolva';
  setArrow(0);
  $('eta-time').textContent = formatDist(nav.distance);
  $('eta-sub').textContent = `megtett út, ${formatDur((Date.now() - nav.startTime) / 1000)}${nearbyText()}`;
  const near = potholes.map((p) => ({ p, d: metres(pos, p) })).filter((x) => x.d <= 300);
  $('ahead').hidden = !near.length;
  $('ahead-dot').style.background = near.length ? 'var(--mid)' : 'var(--good)';
  $('ahead-text').textContent = near.length ? `300 m-en belül ${near.length} kátyú` : 'A közelben nincs ismert kátyú';
  const soon = near.filter((x) => x.d <= 120 && !nav.dismissed.has(x.p.id)).sort((a, b) => a.d - b.d)[0];
  showAlert(soon?.p || null, soon?.d || 0);
}
function setArrow(angle) {
  const icon = $('man-icon');
  if (angle === null) {
    icon.innerHTML = '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 22v-5M12 7V2"/></svg>';
    return;
  }
  if (!$('man-arrow')) icon.innerHTML = '<svg id="man-arrow" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V5M6 11l6-6 6 6"/></svg>';
  $('man-arrow').style.transform = `rotate(${angle}deg)`;
}
function showAlert(p, dist) {
  if (!p) { $('alert').hidden = true; nav.alertId = null; return; }
  nav.alertId = p.id;
  nav.alertKind = 'pothole';
  $('alert-yes').textContent = 'Még ott van';
  $('alert-no').hidden = false;
  $('alert-title').textContent = `${p.severity === 'high' ? 'Mély kátyú' : 'Kátyú'} ${formatDist(dist)}-re`;
  $('alert-sub').textContent = `${p.count}× jelezték`;
  if ($('alert').hidden) { $('alert').hidden = false; navigator.vibrate?.(40); }
}
$('alert-yes').addEventListener('click', () => {
  if (nav?.alertKind === 'incident') { nav.dismissed.add(nav.alertId); $('alert').hidden = true; return; }
  const p = potholes.find((x) => x.id === nav?.alertId);
  if (p) confirmPothole(p);
  nav?.dismissed.add(nav.alertId); $('alert').hidden = true; toast('Megerősítve, köszönöm.');
});
$('alert-no').addEventListener('click', () => {
  const id = nav?.alertId;
  removePothole(id);
  nav?.dismissed.add(id); $('alert').hidden = true; toast('Kivettem a térképről.');
});
// Every 2 minutes: if traffic makes another way at least 3 minutes faster, switch to it.
async function trafficCheck(along) {
  nav.lastTrafficCheck = Date.now();
  try {
    const left = nav.route.duration * (1 - along / nav.total);
    const raw = await trafficRoutes(pos, nav.dest, ttKey, ttOpts({ via: nav.via }));
    const scored = raw.map((r) => ({ ...r, ...scoreRoute(r.coords, potholes) }));
    const labelled = labelRoutes(scored);
    const pick = scored[(labelled.find((o) => o.label === nav.label) || labelled[0]).i];
    if (nav && pick.duration < left - 180) {
      setRoute(pick);
      setRoutesOnMap({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: pick.coords }, properties: { color: qualityColor(nav.score), sel: 1 } }] });
      toast(`Dugó miatt gyorsabb utat találtam, ${Math.round((left - pick.duration) / 60)} percet nyersz.`);
    }
  } catch { /* keep the current route */ }
}
// Returns true when a new route is in place.
async function reroute(quiet = false) {
  nav.lastReroute = Date.now();
  if (!quiet) toast('Letértél az útról, új útvonalat tervezek.');
  try {
    const raw = await fetchRoutes(pos, nav.dest, { via: nav.via, alternatives: 0, timeout: 8000 });
    const scored = raw.map((r) => ({ ...r, ...scoreRoute(r.coords, potholes) }));
    const labelled = labelRoutes(scored);
    const pick = labelled.find((o) => o.label === nav.label) || labelled[0];
    setRoute(scored[pick.i]);
    setRoutesOnMap({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: nav.route.coords }, properties: { color: qualityColor(nav.score), sel: 1 } }] });
    nav.offCount = 0;
    if (pos) navFix(0); // update the screen now, even if the GPS sends no new fix while standing
    return true;
  } catch { toast('Nem sikerült új útvonalat tervezni, újrapróbálom.'); return false; }
}
function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || !pos) return;
  const hit = detector.push({ ax: a.x, ay: a.y, az: a.z }, performance.now(), speed);
  if (!hit) return;
  const isNew = addPothole({ id: uid(), lat: pos.lat, lng: pos.lng, t: Date.now(), severity: hit.severity, source: 'auto' });
  navigator.vibrate?.(60);
  if (isNew && nav) { nav.newCount += 1; $('n-new').textContent = nav.newCount; }
  toast(isNew ? (hit.severity === 'high' ? 'Mély kátyút rögzítettem.' : 'Kátyút rögzítettem.') : 'Ismert kátyú, megerősítve.');
}
map.on('dragstart', () => { if (nav) following = false; });
// Foldable tools and a smaller bottom panel, both remembered.
const ui = { sideFolded: false, sheetCompact: true, ...load('onway.ui.v2', {}) };
function applyUi() {
  $('side').classList.toggle('folded', ui.sideFolded);
  $('side-toggle').setAttribute('aria-expanded', String(!ui.sideFolded));
  $('side-toggle').setAttribute('aria-label', ui.sideFolded ? 'Eszközök megjelenítése' : 'Eszközök elrejtése');
  $('nav-sheet').classList.toggle('compact', ui.sheetCompact);
  $('sheet-grab').setAttribute('aria-expanded', String(!ui.sheetCompact));
  $('sheet-grab').setAttribute('aria-label', ui.sheetCompact ? 'Részletek megjelenítése' : 'Részletek elrejtése');
}
$('side-toggle').addEventListener('click', () => { ui.sideFolded = !ui.sideFolded; save('onway.ui.v2', ui); applyUi(); });
$('sheet-grab').addEventListener('click', () => { ui.sheetCompact = !ui.sheetCompact; save('onway.ui.v2', ui); applyUi(); });
// let the floating buttons and the camera follow the panel's real height
new ResizeObserver(() => {
  const h = $('nav-sheet').offsetHeight;
  if (h) document.documentElement.style.setProperty('--sheet-h', `${h}px`);
}).observe($('nav-sheet'));
applyUi();
// Map padding between the top card and the bottom sheet; `lift` moves the centre that share of the free area down.
function navPadding(lift = 0) {
  const top = ($('v-nav').querySelector('.man')?.getBoundingClientRect().bottom || 120) + 12;
  const bottom = ($('v-nav').querySelector('.sheet')?.offsetHeight || 200) + 12;
  const free = Math.max(0, window.innerHeight - top - bottom);
  return { top: top + free * lift, bottom, left: 20, right: 70 };
}
function updateViewButtons() {
  $('view-3d').textContent = view3d ? '3D' : '2D';
  $('view-3d').setAttribute('aria-label', view3d ? 'Váltás 2D nézetre' : 'Váltás 3D nézetre');
  $('view-north').setAttribute('aria-pressed', String(northUp));
  $('view-north').setAttribute('aria-label', northUp ? 'Menetirány legyen felül' : 'Észak legyen felül');
  $('view-north').querySelector('svg').style.transform = northUp ? 'none' : `rotate(${-(map.getBearing?.() || 0)}deg)`;
  $('view-overview').setAttribute('aria-pressed', String(overview));
}
$('view-3d').addEventListener('click', () => { view3d = !view3d; overview = false; following = true; updateViewButtons(); if (pos) navFix(0); });
$('view-north').addEventListener('click', () => { northUp = !northUp; overview = false; following = true; updateViewButtons(); if (pos) navFix(0); });
$('view-overview').addEventListener('click', () => {
  overview = !overview;
  updateViewButtons();
  if (!overview) { following = true; if (pos) navFix(0); return; }
  const coords = nav?.route ? nav.route.coords.slice(nav.lastAlong != null ? Math.max(0, nav.cum.findIndex((c) => c >= nav.lastAlong)) : 0) : [];
  if (pos) coords.push([pos.lng, pos.lat]);
  if (!coords.length) return;
  const b = new maplibregl.LngLatBounds();
  for (const c of coords) b.extend(c);
  map.fitBounds(b, { padding: { ...navPadding(0), top: navPadding(0).top + 40 }, bearing: 0, pitch: 0, duration: 800 });
});
map.on('rotate', () => { if (nav && !northUp) $('view-north').querySelector('svg').style.transform = `rotate(${-map.getBearing()}deg)`; });
$('nav-along').addEventListener('click', () => {
  $('along-list').replaceChildren();
  $('via-clear').hidden = !nav?.via;
  if (nav?.via) $('via-clear').textContent = `Megálló törlése: ${nav.via.name}`;
  $('dlg-along').showModal();
});
$('via-clear').addEventListener('click', async () => { $('dlg-along').close(); setVia(null); if (await reroute(true)) toast('Megálló törölve.'); });
$('along-close').addEventListener('click', () => $('dlg-along').close());
document.querySelectorAll('[data-along]').forEach((b) => b.addEventListener('click', async () => {
  if (!nav?.route) return;
  const type = b.dataset.along;
  $('along-list').replaceChildren(el('p', { className: 'muted', style: 'margin:0', textContent: 'Keresem az útvonal mentén…' }));
  try {
    const ahead = nav.route.coords.slice(pointIndex(pos ? project(nav.route.coords, nav.cum, pos).along : 0));
    const found = await alongRoute(ahead.length > 1 ? ahead : nav.route.coords, type, ttKey);
    // in driving order: how far ahead on the route, and how far off it
    const here = pos ? project(nav.route.coords, nav.cum, pos).along : 0;
    const list = found.map((r) => { const p = project(nav.route.coords, nav.cum, r); return { ...r, ahead: p.along - here, off: p.off }; })
      .filter((r) => r.ahead > -100 && r.off < 3000).sort((a, b) => a.ahead - b.ahead);
    $('along-list').replaceChildren(...(list.length ? list.map((r) => {
      const how = r.detour != null ? `+${Math.max(1, Math.round(r.detour / 60))} perc kerülő` : r.off < 80 ? 'az útvonal mellett' : `${formatDist(r.off)}-re az úttól`;
      const row = el('button', { className: 'item' }, el('span', { style: 'flex:1' }, el('b', { textContent: r.name }), el('small', { textContent: `${formatDist(Math.max(0, r.ahead))} múlva, ${how}${r.sub ? `, ${r.sub}` : ''}` })));
      row.addEventListener('click', async () => {
        $('dlg-along').close();
        const before = nav.route.duration * (1 - (nav.lastAlong ?? 0) / nav.total);
        setVia(r);
        if (await reroute(true)) toast(`Megálló hozzáadva: ${r.name}, +${Math.max(0, Math.round((nav.route.duration - before) / 60))} perc`);
        else setVia(null);
      });
      return row;
    }) : [el('p', { className: 'muted', style: 'margin:0', textContent: `Nem találtam ${PLACE_TYPES[type].name.toLowerCase()}t az útvonal közelében.` })]));
  } catch (err) {
    $('along-list').replaceChildren(el('p', { className: 'muted', style: 'margin:0', textContent: `A keresés most nem sikerült. (${String(err.message).slice(0, 80)})` }));
  }
}));
$('recenter').addEventListener('click', () => { following = true; overview = false; updateViewButtons(); if (pos) navFix(0); });
$('end-nav').addEventListener('click', () => endNav(false));
document.addEventListener('visibilitychange', async () => {
  if (nav && document.visibilityState === 'visible' && !wakeLock) { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* ignore */ } }
});

function endNav(arrived) {
  if (!nav) return;
  const n = nav;
  nav = null;
  window.removeEventListener('devicemotion', onMotion);
  stopLive();
  wakeLock?.release?.(); wakeLock = null;
  map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
  setRoutesOnMap(empty); destPin.remove(); viaPin.remove(); setJams(null); showIncidents([]);
  $('n-speed').style.color = '';

  $('sum-title').textContent = arrived ? 'Megérkeztél' : n.option ? 'Út vége' : 'Kátyúgyűjtés vége';
  $('sum-sub').textContent = [n.dest?.name, clock(new Date()), n.label ? n.label.toLowerCase() + ' útvonalon' : ''].filter(Boolean).join(', ');
  $('sum-worth').hidden = !n.option;
  if (n.option && plan?.fastest) {
    const extra = Math.round((n.option.route.duration - plan.fastest.duration) / 60);
    $('sum-extra').textContent = `+${Math.max(0, extra)} perc`;
    const avoided = Math.max(0, plan.fastest.hits.length - n.option.route.hits.length);
    $('sum-avoided').textContent = `${avoided} kátyú`;
  }
  $('sum-dist').textContent = formatDist(n.distance);
  $('sum-time').textContent = formatDur((Date.now() - n.startTime) / 1000);
  $('sum-new').textContent = n.newCount;
  $('sum-quality').textContent = n.option ? `${n.score}/100, ${qualityWord(n.score)}` : '–';
  $('rating').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  show('summary');
}
$('rating').addEventListener('click', (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  $('rating').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.target)));
});
$('sum-done').addEventListener('click', () => { resetSearch(); renderHome(); show('home'); });

// ---------- manual report
const openReport = () => { watchGps(); $('dlg-report').showModal(); };
$('home-report').addEventListener('click', openReport);
$('nav-report').addEventListener('click', openReport);
$('report-cancel').addEventListener('click', () => $('dlg-report').close());
document.querySelectorAll('[data-sev]').forEach((b) => b.addEventListener('click', async () => {
  $('dlg-report').close();
  let here;
  try { here = await getPos(8000); } catch { toast('Még nem tudom, hol vagy, ezért nem tudom rögzíteni.'); return; }
  addPothole({ id: uid(), lat: here.lat, lng: here.lng, t: Date.now(), severity: b.dataset.sev, source: 'manual' });
  if (nav) { nav.newCount += 1; $('n-new').textContent = nav.newCount; }
  toast('Köszönöm, rögzítettem a kátyút.');
}));

// ---------- settings
const sensWord = (v) => (v >= 8 ? 'magas' : v >= 5.5 ? 'közepes' : 'alacsony');
$('sens').value = sensitivity;
$('sens-label').textContent = sensWord(sensitivity);
$('auto').checked = autoDetect;
$('sens').addEventListener('input', (e) => {
  sensitivity = Number(e.target.value);
  detector.setThreshold(13 - sensitivity);
  $('sens-label').textContent = sensWord(sensitivity);
  save(K.sens, sensitivity);
});
$('tt-key').value = load(K.ttKey, '');

$('tt-key').addEventListener('change', (e) => {
  save(K.ttKey, e.target.value.trim());
  ttKey = e.target.value.trim() || DEFAULT_TT_KEY;
  toast('Forgalmi kulcs frissítve.');
});
// Checks each outside service and shows what works, so problems can be reported in words.
$('diag').addEventListener('click', async () => {
  const out = $('diag-out');
  out.hidden = false;
  const lines = [];
  const show = () => { out.textContent = lines.join('\n'); };
  const check = async (name, fn) => {
    lines.push(`${name}: ellenőrzöm…`); show();
    try { lines[lines.length - 1] = `${name}: ${await fn()}`; } catch (e) { lines[lines.length - 1] = `${name}: HIBA (${String(e.message || e).slice(0, 80)})`; }
    show();
  };
  await check('Helyadat', async () => { const p = await getPos(10000); return `rendben (${p.lat.toFixed(4)}, ${p.lng.toFixed(4)})`; });
  const here = pos || SZEGED;
  const there = { lat: here.lat + 0.01, lng: here.lng + 0.01 };
  await check('Kereső', async () => `rendben (${(await search('Szeged', here, null, ttKey)).length} találat)`);
  await check('Útvonal (ingyenes)', async () => `rendben (${(await osrmRoutes(here, there)).length} út)`);
  await check('TomTom útvonal + forgalom', async () => {
    const r = await trafficRoutes(here, there, ttKey);
    return `rendben (${r.length} út, dugó ${Math.round(r[0].delay / 60)} perc)`;
  });
  await check('Közös kátyútérkép', async () => `rendben (${(await sharedPotholes(aroundBox(here))).length} kátyú a környéken, ${queue.length} küldésre vár)`);
  await check('TomTom benzinkút az útvonalon', async () => `rendben (${(await alongRoute([[here.lng, here.lat], [there.lng, there.lat]], 'fuel', ttKey)).length} találat)`);
  await check('TomTom események', async () => `rendben (${(await fetchIncidents([here.lng - 0.05, here.lat - 0.05, here.lng + 0.05, here.lat + 0.05], ttKey)).length} db a környéken)`);
  await check('TomTom dugótérkép', async () => {
    const res = await fetch(trafficTiles(ttKey).replace('{z}', '12').replace('{x}', '2276').replace('{y}', '1465'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return 'rendben';
  });
});
$('vehicle').value = prefs.vehicle;
$('av-unpaved').checked = prefs.avoidUnpaved;
$('av-toll').checked = prefs.avoidToll;
$('av-motorway').checked = prefs.avoidMotorway;
$('speed-warn').checked = prefs.speedWarn;
$('share-pos').checked = prefs.share;
const savePrefs = () => save(K.prefs, prefs);
$('vehicle').addEventListener('change', (e) => { prefs.vehicle = e.target.value; savePrefs(); });
$('av-unpaved').addEventListener('change', (e) => { prefs.avoidUnpaved = e.target.checked; savePrefs(); });
$('av-toll').addEventListener('change', (e) => { prefs.avoidToll = e.target.checked; savePrefs(); });
$('av-motorway').addEventListener('change', (e) => { prefs.avoidMotorway = e.target.checked; savePrefs(); });
$('speed-warn').addEventListener('change', (e) => { prefs.speedWarn = e.target.checked; savePrefs(); });
$('share-pos').addEventListener('change', (e) => { prefs.share = e.target.checked; savePrefs(); if (nav) startLive(); });
$('auto').addEventListener('change', (e) => { autoDetect = e.target.checked; save(K.auto, autoDetect); });
$('open-settings').addEventListener('click', () => $('dlg-settings').showModal());
$('settings-close').addEventListener('click', () => $('dlg-settings').close());
$('forget-places').addEventListener('click', () => { places = {}; recent = []; save(K.places, places); save(K.recent, recent); renderHome(); toast('Mentett helyek törölve.'); });
let confirmClear = false;
$('clear').addEventListener('click', () => {
  if (!confirmClear) { confirmClear = true; $('clear').textContent = 'Biztos? Koppints újra'; return; }
  potholes = []; savePotholes();
  confirmClear = false; $('clear').textContent = 'Telefonon tárolt kátyúk törlése';
  $('dlg-settings').close(); toast('A telefonon tárolt kátyúk törölve. A közös térkép kátyúi újra betöltődnek.');
  if (pos) loadShared(aroundBox(pos));
});

$('app-version').textContent = `Verzió: ${APP_VERSION}`;
renderHome();
show('home');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
