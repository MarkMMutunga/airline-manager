const assert = require('node:assert/strict');
const test = require('node:test');
const {
  escapeHtml,
  removeFlight,
  removeAircraft,
  removeRoute,
  planCloudSync,
  getSchedulableAircraft,
  getAircraftCapacity,
  validateAircraftConfiguration,
  getAircraftBookingConflict,
  normalizeAircraftConfiguration,
  getAircraftServiceInfo,
  setAircraftStatus,
  completeAircraftService,
  getBookableFlights,
  getConfiguredBookingPrice,
  getSeatIds,
  getBookingSeatCount,
  getSeatDisplayLabel,
  getSeatMapSeats,
  getCrewAssignmentError,
  getRouteAnalytics,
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

test('legacy aircraft receive cabin defaults that preserve their total seat capacity', () => {
  const aircraft = normalizeAircraftConfiguration({ id: 'a1', tail: 'N123', capacity: 100, status: 'Active', hours: 10 });
  assert.equal(aircraft.aircraftType, 'Commercial');
  assert.equal(getAircraftCapacity(aircraft.seatConfiguration), 100);
  assert.deepEqual(aircraft.seatConfiguration, {
    Economy: { seats: 75, price: 450 },
    Business: { seats: 20, price: 1200 },
    First: { seats: 5, price: 2500 }
  });
  assert.equal(validateAircraftConfiguration('Private', { Private: { seats: 8, price: 1500 } }, 12000), null);
});

test('aircraft seat configuration cannot invalidate existing bookings', () => {
  const flights = [{ id: 'f1', aircraft: 'a1' }];
  const bookings = [
    { id: 'b1', flight: 'f1', cls: 'Economy', bookingType: 'Seat' },
    { id: 'b2', flight: 'f1', cls: 'Economy', bookingType: 'Seat' }
  ];
  assert.equal(getAircraftBookingConflict('a1', 'Commercial', { Economy: { seats: 1 } }, flights, bookings).id, 'f1');
  assert.equal(getAircraftBookingConflict('a1', 'Commercial', { Economy: { seats: 2 } }, flights, bookings), null);
  assert.equal(getAircraftBookingConflict('a1', 'Private', { Private: { seats: 2 } }, flights, bookings).id, 'f1');
  const charter = [{ id: 'charter', flight: 'f1', bookingType: 'Charter' }];
  assert.equal(getAircraftBookingConflict('a1', 'Private', { Private: { seats: 2 } }, flights, charter), null);
  assert.equal(getAircraftBookingConflict('a1', 'Commercial', { Economy: { seats: 2 } }, flights, charter).id, 'f1');
  const groupBooking = [{ id: 'group', flight: 'f1', cls: 'Economy', seat: 'E-1A,E-1B' }];
  assert.equal(getAircraftBookingConflict('a1', 'Commercial', { Economy: { seats: 1 } }, flights, groupBooking).id, 'f1');
  assert.equal(getAircraftBookingConflict('a1', 'Commercial', { Economy: { seats: 2 } }, flights, groupBooking), null);
});

test('configured fares are authoritative and charters remove flights from seat sales', () => {
  const aircraft = normalizeAircraftConfiguration({
    id: 'a1',
    capacity: 20,
    status: 'Active',
    aircraftType: 'Private',
    seatConfiguration: { Private: { seats: 20, price: 1800 } },
    charterPrice: 15000
  });
  assert.equal(getConfiguredBookingPrice(aircraft, 'Seat', 'Private'), 1800);
  assert.equal(getConfiguredBookingPrice(aircraft, 'Charter', 'Private'), 15000);
  assert.equal(getConfiguredBookingPrice(aircraft, 'Seat', 'Economy'), null);
  const flights = [{ id: 'f1', aircraft: 'a1', status: 'Scheduled' }];
  assert.deepEqual(getBookableFlights(flights, [aircraft], [{ flight: 'f1', bookingType: 'Charter' }]), []);
});

test('seat map matches configured cabin capacity and recognizes legacy seat labels', () => {
  const bookings = [{ id: 'b1', cls: 'Economy', seat: '12A', bookingType: 'Seat' }];
  const map = getSeatMapSeats(80, 'Economy', 'Commercial', bookings);
  const occupiedSeat = map.find(seat => seat.label === '12A');
  assert.equal(map.length, 80);
  assert.equal(occupiedSeat.id, '12A');
  assert.equal(occupiedSeat.occupied, true);
  const editingMap = getSeatMapSeats(80, 'Economy', 'Commercial', bookings, 'b1', '12A');
  assert.equal(editingMap.find(seat => seat.id === '12A').occupied, false);
  assert.equal(editingMap.find(seat => seat.id === '12A').selected, true);
  const changingSeatMap = getSeatMapSeats(80, 'Economy', 'Commercial', bookings, 'b1', 'E-1B');
  assert.equal(changingSeatMap.find(seat => seat.id === '12A').selected, false);
  assert.equal(changingSeatMap.find(seat => seat.id === 'E-1B').selected, true);
  const privateMap = getSeatMapSeats(3, 'Private', 'Private');
  assert.deepEqual(privateMap.map(seat => seat.label), ['1A', '1C', '2A']);
  const groupMap = getSeatMapSeats(3, 'Economy', 'Commercial', [
    { id: 'group', cls: 'Economy', seat: 'E-1A,E-1B' }
  ], 'group', 'E-1A,E-1B');
  assert.deepEqual(groupMap.filter(seat => seat.selected).map(seat => seat.id), ['E-1A', 'E-1B']);
  assert.deepEqual(groupMap.filter(seat => seat.occupied), []);
  assert.deepEqual(getSeatIds(' e-1a, E-1B, e-1a '), ['E-1A', 'E-1B']);
  assert.equal(getBookingSeatCount({ seat: 'E-1A,E-1B' }), 2);
  assert.equal(getBookingSeatCount({ seat: '12A' }), 1);
  assert.equal(getBookingSeatCount({ bookingType: 'Charter', seat: 'Whole aircraft' }), 0);
  assert.equal(getSeatDisplayLabel('E-1A,E-1B'), '1A, 1B');
  assert.equal(getSeatDisplayLabel('B-1A'), '1A');
  assert.equal(getSeatDisplayLabel('12A'), '12A');
});

test('route analytics exclude cancelled flights and inactive unflown capacity', () => {
  const flights = [
    { id: 'f1', route: 'r1', aircraft: 'a1', status: 'Scheduled' },
    { id: 'f2', route: 'r1', aircraft: 'a2', status: 'Arrived' },
    { id: 'f3', route: 'r1', aircraft: 'a3', status: 'Cancelled' }
  ];
  const aircraft = [
    { id: 'a1', status: 'Grounded', capacity: 100, aircraftType: 'Commercial', seatConfiguration: { Economy: { seats: 100, price: 200 } } },
    { id: 'a2', status: 'Maintenance', capacity: 50, aircraftType: 'Commercial', seatConfiguration: { Economy: { seats: 50, price: 300 } } },
    { id: 'a3', status: 'Active', capacity: 20, aircraftType: 'Commercial', seatConfiguration: { Economy: { seats: 20, price: 100 } } }
  ];
  const bookings = [
    { id: 'b1', flight: 'f1', price: 200 },
    { id: 'b2', flight: 'f2', price: 300 },
    { id: 'b3', flight: 'f3', price: 100 }
  ];
  assert.deepEqual(getRouteAnalytics('r1', flights, aircraft, bookings), {
    flights: 2,
    bookings: 2,
    revenue: 500,
    capacity: 50,
    loadFactor: 2,
    forecast: 0
  });
  const groupedBookings = getRouteAnalytics(
    'r1',
    [{ id: 'group-flight', route: 'r1', aircraft: 'group-aircraft', status: 'Arrived' }],
    [{ id: 'group-aircraft', status: 'Active', capacity: 10 }],
    [{ id: 'group-booking', flight: 'group-flight', seat: 'E-1A,E-1B', price: 900 }]
  );
  assert.equal(groupedBookings.bookings, 1);
  assert.equal(groupedBookings.loadFactor, 20);
  assert.equal(groupedBookings.revenue, 900);
});

test('route forecasts use configured fares for active unflown aircraft', () => {
  const flights = [
    { id: 'f1', route: 'r1', aircraft: 'a1', status: 'Scheduled' },
    { id: 'f2', route: 'r1', aircraft: 'a2', status: 'Scheduled' },
    { id: 'f3', route: 'r1', aircraft: 'a3', status: 'Departed' }
  ];
  const aircraft = [
    { id: 'a1', status: 'Active', capacity: 3, aircraftType: 'Commercial', seatConfiguration: { Economy: { seats: 2, price: 100 }, First: { seats: 1, price: 500 } } },
    { id: 'a2', status: 'Active', capacity: 3, aircraftType: 'Private', seatConfiguration: { Private: { seats: 3, price: 300 } }, charterPrice: 2000 },
    { id: 'a3', status: 'Grounded', capacity: 10, aircraftType: 'Commercial', seatConfiguration: { Economy: { seats: 10, price: 100 } } }
  ];
  assert.equal(getRouteAnalytics('r1', flights, aircraft, []).forecast, 2700);
});

test('off-duty crew can be unassigned but not assigned to a flight', () => {
  const crew = { id: 'c1', name: 'Taylor', status: 'Off Duty' };
  assert.equal(getCrewAssignmentError(crew, 'f1'), 'Off Duty crew members cannot be assigned to flights.');
  assert.equal(getCrewAssignmentError(crew, ''), null);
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
  const groupBookings = [{ id: 'group', flight: 'f1', seat: 'E-1A,E-1B' }];
  assert.equal(findSeatConflict(groupBookings, 'f1', 'E-1B').id, 'group');
  assert.equal(findSeatConflict(groupBookings, 'f1', 'E-1C,E-1D'), null);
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
