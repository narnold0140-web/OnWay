// Run with: node detect.test.mjs
import assert from 'node:assert/strict';
import { createDetector, metres, addHit } from './detect.js';

const g = { ax: 0, ay: 0, az: 9.81 };
const bump = { ax: 0, ay: 0, az: 19 };

{ // steady driving gives no hit; a big jolt gives one
  const d = createDetector();
  for (let i = 0; i < 50; i++) assert.equal(d.push(g, i * 20, 10), null);
  const hit = d.push(bump, 1000, 10);
  assert.ok(hit && hit.severity === 'mid');
}
{ // standing still or unknown speed: no hit
  const d = createDetector();
  d.push(g, 0, 0);
  assert.equal(d.push(bump, 100, 0), null);
  assert.equal(d.push(bump, 5000, null), null);
}
{ // cooldown stops one pothole from counting twice
  const d = createDetector();
  d.push(g, 0, 10);
  assert.ok(d.push(bump, 100, 10));
  assert.equal(d.push(bump, 300, 10), null);
}
{ // hits close together merge
  const a = { lat: 46.253, lng: 20.141 };
  assert.ok(metres(a, { lat: 46.2531, lng: 20.141 }) < 15);
  let list = addHit([], { id: '1', ...a, t: 1, severity: 'mid', source: 'auto' });
  list = addHit(list, { id: '2', lat: 46.25305, lng: 20.141, t: 2, severity: 'high', source: 'auto' });
  assert.equal(list.length, 1);
  assert.equal(list[0].count, 2);
  assert.equal(list[0].severity, 'high');
}
console.log('detect: all checks passed');
