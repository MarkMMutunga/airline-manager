const assert = require('node:assert/strict');
const test = require('node:test');
const { escapeHtml, removeFlight, removeAircraft, removeRoute, planCloudSync, getSchedulableAircraft, getBookableFlights, isCancelSubmission } = require('../js/operations');

function flightWindow(flight, routes) {
  const route = routes.find(item => item.id === flight.route);
  const start = new Date(flight.departure).getTime();
  if (!route || !Number.isFinite(start)) return null;
  const duration = Math.max(3600000, (Number(route.distance) || 1000) / 850 * 3600000);
  return { start, end: start + duration };
}

function hasOverlap(first, second) {
  return first.start < second.end && first.end > second.start;
}

function loadFactor(bookings, capacity) {
  return capacity ? Math.min(100, Math.round((bookings / capacity) * 100)) : 0;
}

test('calculates a route flight window from departure and distance', () => {
  const routes = [{ id: 'r1', distance: 850 }];
  const window = flightWindow({ route: 'r1', departure: '2026-11-02T10:00:00Z' }, routes);
  assert.equal(window.end - window.start, 3600000);
});

test('detects overlapping aircraft or crew windows', () => {
  assert.equal(hasOverlap({ start: 0, end: 100 }, { start: 99, end: 200 }), true);
  assert.equal(hasOverlap({ start: 0, end: 100 }, { start: 100, end: 200 }), false);
});

test('caps route load factor at 100 percent', () => {
  assert.equal(loadFactor(80, 60), 100);
  assert.equal(loadFactor(3, 10), 30);
  assert.equal(loadFactor(3, 0), 0);
});

test('escapes every HTML-sensitive character in stored user content', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')">&`), '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;');
  assert.equal(escapeHtml(null), '');
});

test('removing a flight also removes bookings and clears crew assignments', () => {
  const state = {
    flights: [{ id: 'f1' }, { id: 'f2' }],
    bookings: [{ id: 'b1', flight: 'f1' }, { id: 'b2', flight: 'f2' }],
    crew: [{ id: 'c1', flight: 'f1' }, { id: 'c2', flight: 'f2' }]
  };
  assert.equal(removeFlight(state, 'f1').id, 'f1');
  assert.deepEqual(state.flights.map(item => item.id), ['f2']);
  assert.deepEqual(state.bookings.map(item => item.id), ['b2']);
  assert.equal(state.crew[0].flight, null);
  assert.equal(state.crew[1].flight, 'f2');
});

test('removing aircraft and routes preserves flights but clears deleted references', () => {
  const state = {
    aircraft: [{ id: 'a1' }],
    routes: [{ id: 'r1' }],
    flights: [{ id: 'f1', aircraft: 'a1', route: 'r1' }]
  };
  removeAircraft(state, 'a1');
  removeRoute(state, 'r1');
  assert.equal(state.flights.length, 1);
  assert.equal(state.flights[0].aircraft, null);
  assert.equal(state.flights[0].route, null);
});

test('cloud sync plans deletions as well as upserts', () => {
  const plan = planCloudSync([{ id: 'keep', text: 'updated' }, { id: 'new', text: 'new' }], [{ id: 'keep' }, { id: 'deleted' }], 'user-1');
  assert.deepEqual(plan.rows, [
    { id: 'keep', text: 'updated', user_id: 'user-1' },
    { id: 'new', text: 'new', user_id: 'user-1' }
  ]);
  assert.deepEqual(plan.staleIds, ['deleted']);
});

test('only active aircraft can be assigned to new flights', () => {
  const aircraft = [{ id: 'a1', status: 'Active' }, { id: 'a2', status: 'Maintenance' }];
  assert.deepEqual(getSchedulableAircraft(aircraft), [aircraft[0]]);
  assert.deepEqual(getSchedulableAircraft([]), []);
});

test('booking options require a non-cancelled flight with positive aircraft capacity', () => {
  const flights = [
    { id: 'f1', aircraft: 'a1', status: 'Scheduled' },
    { id: 'f2', aircraft: 'a2', status: 'Scheduled' },
    { id: 'f3', aircraft: 'a1', status: 'Cancelled' },
    { id: 'f4', aircraft: 'missing', status: 'Scheduled' }
  ];
  const aircraft = [{ id: 'a1', capacity: 100 }, { id: 'a2', capacity: 0 }];
  assert.deepEqual(getBookableFlights(flights, aircraft), [flights[0]]);
  assert.deepEqual(getBookableFlights(flights, []), []);
});

test('dialog cancel submissions are distinguishable from saves', () => {
  assert.equal(isCancelSubmission({ submitter: { value: 'cancel' } }), true);
  assert.equal(isCancelSubmission({ submitter: { value: 'default' } }), false);
  assert.equal(isCancelSubmission({}), false);
});
