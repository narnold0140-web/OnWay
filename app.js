import { createDetector, metres, addHit } from './detect.js';

const KEY = 'onway.potholes.v1';
const SENS_KEY = 'onway.sensitivity.v1';
const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const FALLBACK_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const SZEGED = [20.1414, 46.253];

const $ = (id) => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('Nem sikerült menteni a telefonra.'); } };

let potholes = load(KEY, []);
let sensitivity = load(SENS_KEY, 7); // slider 3–10, higher = more sensitive
const detector = createDetector({ threshold: 13 - sensitivity });

let running = false, watchId = null, wakeLock = null;
let pos = null, speed = null, distance = 0, lastFix = null;

// --- greeting by time of day
{
  const h = new Date().getHours();
  $('greeting').textContent = h >= 5 && h < 9 ? 'Jó reggelt!' : h >= 9 && h < 18 ? 'Jó napot!' : 'Jó estét!';
}

// --- toast
let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

// --- map
const map = new maplibregl.Map({ container: 'map', style: STYLE, center: SZEGED, zoom: 13, attributionControl: { compact: true } });
let styleFailed = false;
map.on('error', (e) => {
  if (!styleFailed && !map.isStyleLoaded() && String(e?.error?.message || '').match(/style|404|fetch/i)) {
    styleFailed = true;
    map.setStyle(FALLBACK_STYLE);
  }
});

const geo = () => ({
  type: 'FeatureCollection',
  features: potholes.map((p) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    properties: { id: p.id, severity: p.severity, count: p.count },
  })),
});

function addLayers() {
  if (map.getSource('potholes')) return;
  map.addSource('potholes', { type: 'geojson', data: geo() });
  map.addLayer({ id: 'pothole-halo', type: 'circle', source: 'potholes', paint: {
    'circle-radius': ['case', ['==', ['get', 'severity'], 'high'], 16, 12],
    'circle-color': ['case', ['==', ['get', 'severity'], 'high'], '#FF5F57', '#F2C14E'],
    'circle-opacity': 0.18,
  } });
  map.addLayer({ id: 'pothole', type: 'circle', source: 'potholes', paint: {
    'circle-radius': ['case', ['==', ['get', 'severity'], 'high'], 7, 5.5],
    'circle-color': ['case', ['==', ['get', 'severity'], 'high'], '#FF5F57', '#F2C14E'],
    'circle-stroke-color': '#0F1B26', 'circle-stroke-width': 2,
  } });
}
map.on('style.load', addLayers);

function refresh() {
  map.getSource('potholes')?.setData(geo());
  const today = new Date().toDateString();
  $('s-today').textContent = potholes.filter((p) => new Date(p.t).toDateString() === today).length;
  $('s-total').textContent = potholes.length;
  $('s-dist').textContent = (distance / 1000).toFixed(1).replace('.', ',') + ' km';
}
refresh();

map.on('click', 'pothole', (e) => {
  const id = e.features[0].properties.id;
  const p = potholes.find((x) => x.id === id);
  if (!p) return;
  const box = document.createElement('div');
  const title = document.createElement('b');
  title.textContent = p.severity === 'high' ? 'Mély kátyú' : 'Kátyú';
  const info = document.createElement('div');
  info.style.cssText = 'color:#9FB2C1;font-size:13px;margin-top:2px';
  info.textContent = `${p.count}× észlelve, utoljára ${new Date(p.t).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  const del = document.createElement('button');
  del.textContent = 'Törlés';
  box.append(title, info, del);
  const popup = new maplibregl.Popup({ closeButton: false, offset: 12 }).setLngLat(e.lngLat).setDOMContent(box).addTo(map);
  del.addEventListener('click', () => {
    potholes = potholes.filter((x) => x.id !== id);
    save(KEY, potholes);
    refresh();
    popup.remove();
    toast('Kátyú törölve.');
  });
});
map.on('mouseenter', 'pothole', () => { map.getCanvas().style.cursor = 'pointer'; });
map.on('mouseleave', 'pothole', () => { map.getCanvas().style.cursor = ''; });

// --- my position
const puckEl = document.createElement('div');
puckEl.className = 'puck';
const puck = new maplibregl.Marker({ element: puckEl });
let followed = false;

function onFix(f) {
  const next = { lat: f.coords.latitude, lng: f.coords.longitude, t: f.timestamp };
  if (lastFix) {
    const d = metres(lastFix, next);
    const dt = (next.t - lastFix.t) / 1000;
    if (d < 200) distance += d; // ignore GPS jumps
    speed = Number.isFinite(f.coords.speed) && f.coords.speed !== null ? f.coords.speed : dt > 0 ? d / dt : null;
  }
  lastFix = next;
  pos = next;
  puck.setLngLat([next.lng, next.lat]).addTo(map);
  if (!followed) { map.easeTo({ center: [next.lng, next.lat], zoom: 16 }); followed = true; }
  else if (running) map.easeTo({ center: [next.lng, next.lat], duration: 600 });
  $('report').disabled = false;
  refresh();
  if (running) $('status-text').textContent = speed != null ? `${Math.round(speed * 3.6)} km/h, figyelem az utat` : 'Figyelem az utat';
}
function onGeoError(err) {
  toast(err.code === 1 ? 'A helyadat engedélye nélkül nem működik. Engedélyezd a böngésző beállításaiban.' : 'Nem találom a helyed. Menj szabad ég alá, vagy próbáld újra.');
}
function watchGps() {
  if (!('geolocation' in navigator)) { toast('Ez a böngésző nem ad helyadatot.'); return; }
  if (watchId === null) watchId = navigator.geolocation.watchPosition(onFix, onGeoError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
}
$('locate').addEventListener('click', () => {
  watchGps();
  if (pos) map.easeTo({ center: [pos.lng, pos.lat], zoom: 16 });
});

// --- motion
function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || !pos) return;
  const hit = detector.push({ ax: a.x, ay: a.y, az: a.z }, performance.now(), speed);
  if (!hit) return;
  const before = potholes.length;
  potholes = addHit(potholes, { id: crypto.randomUUID(), lat: pos.lat, lng: pos.lng, t: Date.now(), severity: hit.severity, source: 'auto' });
  save(KEY, potholes);
  refresh();
  if (navigator.vibrate) navigator.vibrate(60);
  toast(potholes.length > before ? (hit.severity === 'high' ? 'Mély kátyút rögzítettem.' : 'Kátyút rögzítettem.') : 'Ismert kátyú, megerősítve.');
}

async function start() {
  // iPhone asks for motion permission, and only from a tap
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      if (await DeviceMotionEvent.requestPermission() !== 'granted') { toast('A rázkódásérzékelő engedélye nélkül csak kézzel tudsz kátyút jelezni.'); }
    } catch { toast('Nem sikerült engedélyt kérni a rázkódásérzékelőhöz.'); }
  }
  window.addEventListener('devicemotion', onMotion);
  watchGps();
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* screen may dim; detection still works while open */ }
  running = true;
  $('go').setAttribute('aria-pressed', 'true');
  $('go-label').textContent = 'Állj';
  $('status-title').textContent = 'Kátyúfigyelés bekapcsolva';
  $('status-text').textContent = 'Keresem a helyed…';
}
function stop() {
  window.removeEventListener('devicemotion', onMotion);
  wakeLock?.release?.();
  wakeLock = null;
  running = false;
  $('go').setAttribute('aria-pressed', 'false');
  $('go-label').textContent = 'Indulás';
  $('status-title').textContent = 'Kátyúfigyelés kikapcsolva';
  $('status-text').textContent = `Ezen az úton ${(distance / 1000).toFixed(1).replace('.', ',')} km-t tettél meg.`;
}
$('go').addEventListener('click', () => (running ? stop() : start()));
document.addEventListener('visibilitychange', async () => {
  if (running && document.visibilityState === 'visible' && !wakeLock) {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* ignore */ }
  }
});

// --- manual report
$('report').addEventListener('click', () => {
  if (!pos) { toast('Még nem tudom, hol vagy.'); return; }
  potholes = addHit(potholes, { id: crypto.randomUUID(), lat: pos.lat, lng: pos.lng, t: Date.now(), severity: 'high', source: 'manual' });
  save(KEY, potholes);
  refresh();
  toast('Köszönöm, rögzítettem a kátyút.');
});

// --- settings
const sensWord = (v) => (v >= 8 ? 'magas' : v >= 5.5 ? 'közepes' : 'alacsony');
$('sens').value = sensitivity;
$('sens-label').textContent = sensWord(sensitivity);
$('sens').addEventListener('input', (e) => {
  sensitivity = Number(e.target.value);
  detector.setThreshold(13 - sensitivity);
  $('sens-label').textContent = sensWord(sensitivity);
  save(SENS_KEY, sensitivity);
});
$('settings').addEventListener('click', () => $('dlg').showModal());
$('close').addEventListener('click', () => $('dlg').close());
let confirmClear = false;
$('clear').addEventListener('click', () => {
  if (!confirmClear) { confirmClear = true; $('clear').textContent = 'Biztos? Koppints újra'; return; }
  potholes = [];
  save(KEY, potholes);
  refresh();
  confirmClear = false;
  $('clear').textContent = 'Minden kátyú törlése';
  $('dlg').close();
  toast('Minden kátyú törölve.');
});

// --- offline shell
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
