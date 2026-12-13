const assert = require('node:assert/strict');
const test = require('node:test');
const {
  escapeHtml,
  removeFlight,
  removeAircraft,
  removeRoute,
  planCloudSync,
  getSchedulableAircraft,
  getAircraftServiceInfo,
  setAircraftStatus,
  completeAircraftService,
  getBookableFlights,
  findSeatConflict,
  isCancelSubmission,
  flightDurationMs,
  getFlightArrivalTime,
  advanceFlightStatus,
  setFlightStatus
} = require('../js/operations');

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

test('completing aircraft maintenance records service without resetting lifetime hours', () => {
  const aircraft = { status: 'Maintenance', hours: 21000, lastServiceHours: 0 };
  assert.deepEqual(getAircraftServiceInfo(aircraft), {
    hoursSinceService: 21000,
    hoursUntilService: 0,
    serviceDue: true
  });
  assert.deepEqual(completeAircraftService(aircraft), { from: 'Maintenance', to: 'Active' });
  assert.equal(aircraft.hours, 21000);
  assert.equal(aircraft.lastServiceHours, 21000);
  assert.deepEqual(getAircraftServiceInfo(aircraft), {
    hoursSinceService: 0,
    hoursUntilService: 20000,
    serviceDue: false
  });
  assert.deepEqual(getAircraftServiceInfo({ hours: 19999 }), {
    hoursSinceService: 19999,
    hoursUntilService: 1,
    serviceDue: false
  });
});

test('returning aircraft to active service resets the service interval', () => {
  const aircraft = { status: 'Grounded', hours: 9000, lastServiceHours: 0 };
  assert.deepEqual(setAircraftStatus(aircraft, 'Active'), { from: 'Grounded', to: 'Active' });
  assert.equal(aircraft.lastServiceHours, 9000);
  assert.equal(setAircraftStatus(aircraft, 'Active'), null);
});

test('booking options require a non-cancelled flight with active aircraft capacity', () => {
  const flights = [
    { id: 'f1', aircraft: 'a1', status: 'Scheduled' },
    { id: 'f2', aircraft: 'a2', status: 'Scheduled' },
    { id: 'f3', aircraft: 'a1', status: 'Cancelled' },
    { id: 'f4', aircraft: 'missing', status: 'Scheduled' },
    { id: 'f5', aircraft: 'a1', status: 'Arrived' },
    { id: 'f6', aircraft: 'a3', status: 'Scheduled' }
  ];
  const aircraft = [
    { id: 'a1', capacity: 100, status: 'Active' },
    { id: 'a2', capacity: 0, status: 'Active' },
    { id: 'a3', capacity: 100, status: 'Maintenance' }
  ];
  assert.deepEqual(getBookableFlights(flights, aircraft), [flights[0]]);
  assert.deepEqual(getBookableFlights(flights, []), []);
});

test('seat assignments are unique per flight and may be edited in place', () => {
  const bookings = [
    { id: 'b1', flight: 'f1', seat: '12A' },
    { id: 'b2', flight: 'f2', seat: '12A' }
  ];
  assert.equal(findSeatConflict(bookings, 'f1', ' 12a ').id, 'b1');
  assert.equal(findSeatConflict(bookings, 'f1', '12A', 'b1'), null);
  assert.equal(findSeatConflict(bookings, 'f2', '12A', 'b1').id, 'b2');
});

test('dialog cancel submissions are distinguishable from saves', () => {
  assert.equal(isCancelSubmission({ submitter: { value: 'cancel' } }), true);
  assert.equal(isCancelSubmission({ submitter: { value: 'default' } }), false);
  assert.equal(isCancelSubmission({}), false);
});

test('flight status advances from scheduled departure to arrival time', () => {
  const route = { distance: 850 };
  const flight = {
    status: 'Boarding',
    departure: '2026-12-13T10:00:00.000Z',
    arrival: '2026-12-13T11:00:00.000Z'
  };
  assert.deepEqual(advanceFlightStatus(flight, route, Date.parse('2026-12-13T10:00:00.000Z')), { from: 'Boarding', to: 'Departed' });
  assert.equal(flight.actualDeparture, '2026-12-13T10:00:00.000Z');
  assert.deepEqual(advanceFlightStatus(flight, route, Date.parse('2026-12-13T11:00:00.000Z')), { from: 'Departed', to: 'Arrived' });
  assert.equal(flight.actualArrival, '2026-12-13T11:00:00.000Z');
  assert.equal(advanceFlightStatus(flight, route, Date.parse('2026-12-13T12:00:00.000Z')), null);
});

test('a flight that is overdue records departure before arrival on the next status check', () => {
  const route = { distance: 850 };
  const flight = {
    status: 'Scheduled',
    departure: '2026-12-13T10:00:00.000Z',
    arrival: '2026-12-13T11:00:00.000Z'
  };
  const now = Date.parse('2026-12-13T12:00:00.000Z');
  assert.deepEqual(advanceFlightStatus(flight, route, now), { from: 'Scheduled', to: 'Departed' });
  assert.deepEqual(advanceFlightStatus(flight, route, now), { from: 'Departed', to: 'Arrived' });
});

test('delayed flights do not auto-depart or arrive from the old schedule', () => {
  const flight = {
    status: 'Delayed',
    departure: '2026-12-13T10:00:00.000Z',
    arrival: '2026-12-13T11:00:00.000Z'
  };
  assert.equal(advanceFlightStatus(flight, { distance: 850 }, Date.parse('2026-12-13T12:00:00.000Z')), null);
  assert.equal(flight.status, 'Delayed');
  assert.equal(flight.actualDeparture, undefined);
});

test('flights without a departure time are not auto-advanced', () => {
  const flight = { status: 'Scheduled', departure: null };
  assert.equal(advanceFlightStatus(flight, { distance: 850 }, Date.now()), null);
  assert.equal(flight.status, 'Scheduled');
});

test('flight arrival estimate uses entered arrival time or route duration', () => {
  const route = { distance: 1700 };
  const departure = Date.parse('2026-12-13T10:00:00.000Z');
  assert.equal(flightDurationMs(route), 7200000);
  assert.equal(getFlightArrivalTime({ departure: new Date(departure).toISOString() }, route), departure + 7200000);
  assert.equal(getFlightArrivalTime({ departure: new Date(departure).toISOString(), arrival: '2026-12-13T13:00:00.000Z' }, route), Date.parse('2026-12-13T13:00:00.000Z'));
});

test('manually marking a late flight departed moves its estimated arrival forward', () => {
  const route = { distance: 850 };
  const now = Date.parse('2026-12-13T12:00:00.000Z');
  const flight = { status: 'Delayed', departure: '2026-12-13T10:00:00.000Z', arrival: '2026-12-13T11:00:00.000Z' };
  assert.deepEqual(setFlightStatus(flight, 'Departed', route, now), { from: 'Delayed', to: 'Departed' });
  assert.equal(flight.actualDeparture, '2026-12-13T12:00:00.000Z');
  assert.equal(flight.arrival, '2026-12-13T13:00:00.000Z');
  assert.deepEqual(setFlightStatus(flight, 'Arrived', route, Date.parse('2026-12-13T13:01:00.000Z')), { from: 'Departed', to: 'Arrived' });
  assert.equal(flight.actualArrival, '2026-12-13T13:01:00.000Z');
});

test('manual departure keeps the arrival estimate long enough for the route', () => {
  const route = { distance: 1700 };
  const now = Date.parse('2026-12-13T12:00:00.000Z');
  const flight = { status: 'Boarding', departure: '2026-12-13T11:00:00.000Z', arrival: '2026-12-13T13:30:00.000Z' };
  setFlightStatus(flight, 'Departed', route, now);
  assert.equal(flight.arrival, '2026-12-13T14:00:00.000Z');
});
