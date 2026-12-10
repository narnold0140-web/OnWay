// Run with: node nav.test.mjs
import assert from 'node:assert/strict';
import { cumulative, project, scoreRoute, labelRoutes, instruction, formatDist, formatDur, qualityColor } from './nav.js';

// a straight east-west line of about 1.4 km near Szeged
const line = [[20.13, 46.25], [20.14, 46.25], [20.148, 46.25]];
const cum = cumulative(line);
assert.ok(Math.abs(cum[2] - 1400) < 30, `length ${cum[2]}`);

{ // projection: a point 11 m north of the middle
  const p = project(line, cum, { lat: 46.2501, lng: 20.14 });
  assert.ok(p.off > 9 && p.off < 13, `off ${p.off}`);
  assert.ok(Math.abs(p.along - cum[1]) < 5);
}
{ // scoring: potholes on the road lower the score, far ones do not count
  const on = { id: 'a', lat: 46.25, lng: 20.135, severity: 'high' };
  const far = { id: 'b', lat: 46.26, lng: 20.135, severity: 'high' };
  assert.equal(scoreRoute(line, []).score, 100);
  const r = scoreRoute(line, [on, far]);
  assert.equal(r.hits.length, 1);
  assert.ok(r.score < 100 && r.score > 50, `score ${r.score}`);
  assert.equal(qualityColor(100), '#5FD39A');
}
{ // labels: gentle first and recommended, fastest last
  const out = labelRoutes([{ duration: 600, score: 40 }, { duration: 700, score: 95 }, { duration: 650, score: 70 }]);
  assert.deepEqual(out.map((o) => o.label), ['Kíméletes', 'Kiegyensúlyozott', 'Leggyorsabb']);
  assert.deepEqual(out.map((o) => o.i), [1, 2, 0]);
  assert.ok(out[0].recommended);
  const one = labelRoutes([{ duration: 600, score: 100 }]);
  assert.equal(one.length, 1);
  assert.equal(one[0].label, 'Gyors és kíméletes');
}
{ // instructions
  assert.equal(instruction({ maneuver: { type: 'turn', modifier: 'right' } }).text, 'Fordulj jobbra');
  assert.equal(instruction({ maneuver: { type: 'turn', modifier: 'slight left' } }).text, 'Tarts enyhén balra');
  assert.equal(instruction({ maneuver: { type: 'roundabout', exit: 2 } }).text, 'A körforgalomból a 2. kijáraton hajts ki');
  assert.equal(instruction({ maneuver: { type: 'arrive' } }).text, 'Megérkeztél');
}
{ // formatting
  assert.equal(formatDist(304), '300 m');
  assert.equal(formatDist(1240), '1,2 km');
  assert.equal(formatDur(1440), '24 perc');
  assert.equal(formatDur(3900), '1 óra 5 perc');
}
console.log('nav: all checks passed');

{ // odometer: standing still with GPS noise adds nothing, driving adds the real distance
  const { createOdometer } = await import('./nav.js');
  const o = createOdometer();
  let total = 0, t = 0, seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  for (let i = 0; i < 600; i++) total += o.step({ lat: 46.25 + rnd() * 0.00012, lng: 20.14 + rnd() * 0.00012, t: (t += 1000), accuracy: 10, speed: 0.3 });
  assert.equal(total, 0, `parked ${total}`);
  for (let i = 1; i <= 100; i++) total += o.step({ lat: 46.25, lng: 20.14 + i * 0.00013, t: (t += 1000), accuracy: 8, speed: 10 }); // ~10 m/s east
  assert.ok(Math.abs(total - 1000) < 60, `driven ${total}`);
  assert.equal(o.step({ lat: 46.30, lng: 20.20, t: (t += 1000), accuracy: 8 }), 0); // GPS jump
  assert.equal(o.step({ lat: 46.30, lng: 20.21, t: (t += 1000), accuracy: 80 }), 0); // poor fix
  console.log('odometer: checks passed');
}

{ // sun times for Szeged, and navigation zoom
  const { sunTimes, isDaylight, navZoom } = await import('./nav.js');
  const hm = (d) => d.getUTCHours() * 60 + d.getUTCMinutes();
  const dec = sunTimes(new Date(Date.UTC(2026, 11, 8, 12)), 46.253, 20.141); // about 06:12 and 14:55 UTC
  assert.ok(Math.abs(hm(dec.rise) - (6 * 60 + 12)) < 15 && Math.abs(hm(dec.set) - (14 * 60 + 55)) < 15, `${dec.rise.toISOString()} ${dec.set.toISOString()}`);
  const jun = sunTimes(new Date(Date.UTC(2026, 5, 21, 12)), 46.253, 20.141); // about 02:45 and 18:30 UTC
  assert.ok(Math.abs(hm(jun.rise) - (2 * 60 + 45)) < 15 && Math.abs(hm(jun.set) - (18 * 60 + 30)) < 15, `${jun.rise.toISOString()} ${jun.set.toISOString()}`);
  assert.equal(isDaylight(new Date(Date.UTC(2026, 11, 8, 21)), 46.253, 20.141), false);
  assert.equal(isDaylight(new Date(Date.UTC(2026, 11, 8, 11)), 46.253, 20.141), true);
  assert.equal(navZoom(20, null), 17.5);
  assert.equal(navZoom(130, null), 14.5);
  assert.equal(navZoom(130, 150), 14.5);
  assert.equal(navZoom(40, 100), 17.3);
  console.log('sun + zoom: checks passed');
}
