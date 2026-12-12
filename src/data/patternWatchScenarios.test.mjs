// Pattern Watch — synthetic flight scenarios for the circling rule.
// Each case states what the track did and what the flag should do; no live
// feed is needed. Cases that flag a real-world false positive (holding
// patterns) assert the flag on purpose, so the behavior is documented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circlingAssessment, isCircling } from '../layers/patterns/circling.js';

const M_PER_DEG_LAT = 111320;

function toLatLon(centerLat, centerLon, eastM, northM) {
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((centerLat * Math.PI) / 180);
  return {
    lat: centerLat + northM / M_PER_DEG_LAT,
    lon: centerLon + eastM / mPerDegLon,
  };
}

/** Circle of radiusM, sampled `stepsPerTurn` times per revolution. */
function orbit({
  turns = 3,
  radiusM = 2000,
  stepsPerTurn = 16,
  stepMs = 15000,
  centerLat = 30,
  centerLon = -97,
  clockwise = false,
}) {
  const out = [];
  const total = Math.round(turns * stepsPerTurn);
  const dir = clockwise ? -1 : 1;
  for (let i = 0; i <= total; i += 1) {
    const a = (dir * 2 * Math.PI * i) / stepsPerTurn;
    const p = toLatLon(
      centerLat,
      centerLon,
      radiusM * Math.cos(a),
      radiusM * Math.sin(a),
    );
    out.push({ tMs: i * stepMs, ...p });
  }
  return out;
}

/** Straight course heading north at `speedMps`, one sample per `stepMs`. */
function straight({ minutes = 10, speedMps = 250, stepMs = 15000 }) {
  const out = [];
  const n = Math.round((minutes * 60000) / stepMs);
  for (let i = 0; i <= n; i += 1) {
    const dist = speedMps * ((i * stepMs) / 1000);
    out.push({
      tMs: i * stepMs,
      ...toLatLon(30, -97, 0, dist),
    });
  }
  return out;
}

/** Straight course with alternating ±lateralM sideways wobble. */
function wobblyStraight(lateralM = 400) {
  return straight({ minutes: 10 }).map((s, i) => {
    const side = i % 2 === 0 ? lateralM : -lateralM;
    const p = toLatLon(s.lat, s.lon, side, 0);
    return { tMs: s.tMs, lat: p.lat, lon: p.lon };
  });
}

test('straight flight at cruise is not flagged', () => {
  const a = circlingAssessment(straight({}));
  assert.equal(isCircling(a), false);
  assert.ok(Math.abs(a.totalTurnDeg) < 30, `turn ${a.totalTurnDeg}`);
});

test('a straight course with sideways wobble is not flagged', () => {
  // Left and right legs cancel, so the signed turn stays near zero.
  const a = circlingAssessment(wobblyStraight(400));
  assert.equal(isCircling(a), false);
  assert.ok(Math.abs(a.totalTurnDeg) < 60, `turn ${a.totalTurnDeg}`);
});

test('stationary aircraft with GPS jitter is not flagged', () => {
  // ~30 m jitter is below MIN_SEGMENT_M, so no bearings are formed.
  const jitter = [];
  for (let i = 0; i < 60; i += 1) {
    const e = 30 * Math.sin(i * 2.1);
    const n = 30 * Math.cos(i * 1.7);
    jitter.push({ tMs: i * 15000, ...toLatLon(30, -97, e, n) });
  }
  const a = circlingAssessment(jitter);
  assert.equal(isCircling(a), false);
  assert.equal(a.totalTurnDeg, 0);
});

test('less than one full revolution is not flagged', () => {
  const a = circlingAssessment(orbit({ turns: 0.9 }));
  assert.equal(isCircling(a), false);
});

test('a sustained orbit is flagged in either direction', () => {
  assert.equal(isCircling(circlingAssessment(orbit({ turns: 3 }))), true);
  assert.equal(
    isCircling(circlingAssessment(orbit({ turns: 3, clockwise: true }))),
    true,
  );
});

test('an orbit shorter than the minimum span is not flagged', () => {
  // 3 turns at 16 steps × 3 s = 144 s of track, below the 4 min span.
  const a = circlingAssessment(orbit({ turns: 3, stepMs: 3000 }));
  assert.equal(isCircling(a), false);
});

test('an orbit that departs on a straight leg is not flagged', () => {
  // Circles at 2 km for two turns, then flies out past the 8 km limit.
  const circles = orbit({ turns: 2 });
  const last = circles[circles.length - 1];
  const leave = [];
  for (let i = 1; i <= 20; i += 1) {
    leave.push({
      tMs: last.tMs + i * 15000,
      ...toLatLon(30, -97, 0, 2000 + i * 1000),
    });
  }
  const a = circlingAssessment([...circles, ...leave]);
  assert.ok(a.radiusM > 8000, `radius ${a.radiusM}`);
  assert.equal(isCircling(a), false);
});

test('an orbit across the antimeridian is flagged', () => {
  const a = circlingAssessment(
    orbit({ turns: 3, centerLon: 179.995, radiusM: 2000 }).map((s) => ({
      ...s,
      lon: s.lon > 180 ? s.lon - 360 : s.lon,
    })),
  );
  assert.equal(isCircling(a), true);
  assert.ok(a.radiusM < 3000, `radius ${a.radiusM}`);
});

test('a holding pattern near an airport is flagged (documented false positive)', () => {
  // Racetrack holds look like loitering to this rule. The layer's
  // description says so; this case pins the behavior.
  const hold = orbit({ turns: 3, radiusM: 5000 });
  assert.equal(isCircling(circlingAssessment(hold)), true);
});
