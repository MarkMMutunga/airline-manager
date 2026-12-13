(function (root) {
  function escapeHtml(value) {
    const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value ?? '').replace(/[&<>"']/g, character => replacements[character]);
  }

  function removeFlight(state, flightId) {
    const flight = state.flights.find(item => item.id === flightId);
    if (!flight) return null;
    state.flights = state.flights.filter(item => item.id !== flightId);
    state.bookings = state.bookings.filter(item => item.flight !== flightId);
    state.crew.forEach(member => {
      if (member.flight === flightId) member.flight = null;
    });
    return flight;
  }

  function removeAircraft(state, aircraftId) {
    const aircraft = state.aircraft.find(item => item.id === aircraftId);
    if (!aircraft) return null;
    state.aircraft = state.aircraft.filter(item => item.id !== aircraftId);
    state.flights.forEach(flight => {
      if (flight.aircraft === aircraftId) flight.aircraft = null;
    });
    return aircraft;
  }

  function removeRoute(state, routeId) {
    const route = state.routes.find(item => item.id === routeId);
    if (!route) return null;
    state.routes = state.routes.filter(item => item.id !== routeId);
    state.flights.forEach(flight => {
      if (flight.route === routeId) flight.route = null;
    });
    return route;
  }

  function planCloudSync(localRows, cloudRows, userId) {
    const localIds = new Set(localRows.map(row => String(row.id)));
    return {
      rows: localRows.map(row => ({ ...row, user_id: userId })),
      staleIds: cloudRows.filter(row => !localIds.has(String(row.id))).map(row => row.id)
    };
  }

  function getSchedulableAircraft(aircraft) {
    return aircraft.filter(item => item.status === 'Active');
  }

  const AIRCRAFT_SERVICE_INTERVAL_HOURS = 20000;
  const COMMERCIAL_CABIN_CLASSES = ['Economy', 'Business', 'First'];
  const PRIVATE_CABIN_CLASS = 'Private';
  const DEFAULT_CLASS_FARES = { Economy: 450, Business: 1200, First: 2500 };

  function getAircraftCapacity(seatConfiguration) {
    return Object.values(seatConfiguration || {}).reduce((total, cabin) => total + Number(cabin.seats || 0), 0);
  }

  function createDefaultSeatConfiguration(capacity, aircraftType = 'Commercial') {
    const total = Number(capacity);
    if (!Number.isInteger(total) || total < 1) throw new RangeError('Aircraft capacity must be a positive whole number.');
    if (aircraftType === 'Private') {
      return { Private: { seats: total, price: 1500 } };
    }
    const economySeats = Math.max(1, Math.floor(total * 0.75));
    const businessSeats = Math.floor(total * 0.2);
    const firstSeats = total - economySeats - businessSeats;
    return {
      Economy: { seats: economySeats, price: DEFAULT_CLASS_FARES.Economy },
      Business: { seats: businessSeats, price: DEFAULT_CLASS_FARES.Business },
      First: { seats: firstSeats, price: DEFAULT_CLASS_FARES.First }
    };
  }

  function validateAircraftConfiguration(aircraftType, seatConfiguration, charterPrice) {
    if (!['Commercial', 'Private'].includes(aircraftType)) return 'Choose a valid aircraft type.';
    const classes = aircraftType === 'Private' ? [PRIVATE_CABIN_CLASS] : COMMERCIAL_CABIN_CLASSES;
    let totalSeats = 0;
    for (const cabinClass of classes) {
      const cabin = seatConfiguration?.[cabinClass];
      const seats = Number(cabin?.seats);
      const price = Number(cabin?.price);
      if (!Number.isInteger(seats) || seats < 0) return `${cabinClass} seats must be a non-negative whole number.`;
      if (!Number.isFinite(price) || price < 0) return `${cabinClass} fare must be a non-negative amount.`;
      if (seats > 0 && price <= 0) return `Set a positive per-seat fare for ${cabinClass}.`;
      totalSeats += seats;
    }
    if (totalSeats < 1) return 'Add at least one passenger seat to the aircraft.';
    if (aircraftType === 'Private' && (!Number.isFinite(Number(charterPrice)) || Number(charterPrice) <= 0)) {
      return 'Set a positive whole-aircraft charter price for this private aircraft.';
    }
    return null;
  }

  function getAircraftBookingConflict(aircraftId, aircraftType, seatConfiguration, flights, bookings) {
    const capacity = getAircraftCapacity(seatConfiguration);
    for (const flight of flights.filter(item => item.aircraft === aircraftId)) {
      const flightBookings = bookings.filter(booking => booking.flight === flight.id);
      const charterBookings = flightBookings.filter(booking => booking.bookingType === 'Charter');
      if (charterBookings.length && (aircraftType !== 'Private' || flightBookings.length > 1)) return flight;
      if (charterBookings.length) continue;

      const seatBookings = flightBookings.filter(booking => booking.bookingType !== 'Charter');
      const bookedSeats = seatBookings.reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
      if (bookedSeats > capacity) return flight;
      const bookingsByClass = new Map();
      seatBookings.forEach(booking => bookingsByClass.set(
        booking.cls,
        (bookingsByClass.get(booking.cls) || 0) + getBookingSeatCount(booking)
      ));
      for (const [cabinClass, count] of bookingsByClass) {
        if (aircraftType === 'Private' && cabinClass !== PRIVATE_CABIN_CLASS) return flight;
        if (aircraftType === 'Commercial' && cabinClass === PRIVATE_CABIN_CLASS) return flight;
        if (count > Number(seatConfiguration[cabinClass]?.seats || 0)) return flight;
      }
    }
    return null;
  }

  function normalizeAircraftConfiguration(aircraft) {
    const aircraftType = aircraft.aircraftType === 'Private' ? 'Private' : 'Commercial';
    const configuration = aircraft.seatConfiguration && Object.keys(aircraft.seatConfiguration).length
      ? aircraft.seatConfiguration
      : createDefaultSeatConfiguration(aircraft.capacity, aircraftType);
    const charterPrice = aircraft.charterPrice == null
      ? (aircraftType === 'Private' ? 12000 : 0)
      : Number(aircraft.charterPrice);
    const error = validateAircraftConfiguration(aircraftType, configuration, charterPrice);
    if (error) throw new RangeError(`Invalid configuration for aircraft ${aircraft.tail || aircraft.id}: ${error}`);
    return {
      ...aircraft,
      aircraftType,
      seatConfiguration: configuration,
      charterPrice,
      capacity: getAircraftCapacity(configuration)
    };
  }

  function getAircraftServiceInfo(aircraft) {
    const hours = Number(aircraft.hours ?? 0);
    const lastServiceHours = Number(aircraft.lastServiceHours ?? 0);
    if (!Number.isFinite(hours) || hours < 0 || !Number.isFinite(lastServiceHours) || lastServiceHours < 0) {
      throw new RangeError('Aircraft hours and last service hours must be non-negative numbers.');
    }
    const hoursSinceService = Math.max(0, hours - lastServiceHours);
    return {
      hoursSinceService,
      hoursUntilService: Math.max(0, AIRCRAFT_SERVICE_INTERVAL_HOURS - hoursSinceService),
      serviceDue: hoursSinceService >= AIRCRAFT_SERVICE_INTERVAL_HOURS
    };
  }

  function setAircraftStatus(aircraft, status) {
    if (aircraft.status === status) return null;
    const previousStatus = aircraft.status;
    aircraft.status = status;
    if (status === 'Active' && previousStatus !== 'Active') {
      aircraft.lastServiceHours = Number(aircraft.hours ?? 0);
    }
    return { from: previousStatus, to: status };
  }

  function completeAircraftService(aircraft) {
    const hours = Number(aircraft.hours ?? 0);
    if (!Number.isFinite(hours) || hours < 0) {
      throw new RangeError('Aircraft hours must be a non-negative number.');
    }
    const previousStatus = aircraft.status;
    aircraft.lastServiceHours = hours;
    if (aircraft.status === 'Maintenance') aircraft.status = 'Active';
    return { from: previousStatus, to: aircraft.status };
  }

  function getBookableFlights(flights, aircraft, bookings = []) {
    const aircraftById = new Map(aircraft.map(item => [item.id, item]));
    return flights.filter(flight => {
      const assignedAircraft = aircraftById.get(flight.aircraft);
      return !['Cancelled', 'Arrived'].includes(flight.status) &&
        assignedAircraft?.status === 'Active' &&
        Number(assignedAircraft.capacity) > 0 &&
        !bookings.some(booking => booking.flight === flight.id && booking.bookingType === 'Charter');
    });
  }

  function getConfiguredBookingPrice(aircraft, bookingType, cabinClass) {
    if (!aircraft) return null;
    if (bookingType === 'Charter') {
      if (aircraft.aircraftType !== 'Private') return null;
      const charterPrice = Number(aircraft.charterPrice);
      return Number.isFinite(charterPrice) && charterPrice > 0 ? charterPrice : null;
    }
    if (bookingType !== 'Seat') return null;
    const cabin = aircraft.seatConfiguration?.[cabinClass];
    const price = Number(cabin?.price);
    return Number(cabin?.seats) > 0 && Number.isFinite(price) && price > 0 ? price : null;
  }

  function getSeatIds(seatIds) {
    const values = Array.isArray(seatIds) ? seatIds : [seatIds];
    return [...new Set(values.flatMap(value =>
      String(value ?? '').split(',').map(seat => seat.trim().toUpperCase()).filter(Boolean)
    ))];
  }

  function getBookingSeatCount(booking) {
    if (booking?.bookingType === 'Charter') return 0;
    return getSeatIds(booking?.seat).length || 1;
  }

  function getSeatDisplayLabel(seatIds) {
    return getSeatIds(seatIds).map(value => {
      const generatedSeat = /^[EBFP]-(\d+[A-F])$/.exec(value);
      return generatedSeat ? generatedSeat[1] : value;
    }).join(', ');
  }

  function getSeatMapSeats(seatCount, cabinClass, aircraftType, bookings = [], excludeBookingId = null, selectedSeatId = '') {
    if (!Number.isInteger(seatCount) || seatCount < 1) return [];
    const selectedSeats = new Set(getSeatIds(selectedSeatId));
    const seatCodes = { Economy: 'E', Business: 'B', First: 'F', Private: 'P' };
    const prefix = seatCodes[cabinClass];
    if (!prefix) return [];
    const letters = aircraftType === 'Private'
      ? ['A', 'C']
      : cabinClass === 'Economy'
        ? ['A', 'B', 'C', 'D', 'E', 'F']
        : ['A', 'C', 'D', 'F'];
    const seats = [];
    for (let row = 1; seats.length < seatCount; row += 1) {
      for (const letter of letters) {
        if (seats.length >= seatCount) break;
        const label = `${row}${letter}`;
        seats.push({
          id: `${prefix}-${label}`,
          label,
          row,
          letter,
          occupied: false,
          selected: false,
          bookingId: null
        });
      }
    }

    const cabinBookings = bookings.filter(booking =>
      booking.cls === cabinClass && booking.bookingType !== 'Charter'
    );
    cabinBookings.forEach(booking => {
      const bookingSeats = getSeatIds(booking.seat);
      if (!bookingSeats.length) bookingSeats.push('');
      bookingSeats.forEach(bookingSeat => {
        let seat = seats.find(item =>
          item.id.toUpperCase() === bookingSeat || item.label.toUpperCase() === getSeatDisplayLabel(bookingSeat)
        );
        if (seat?.bookingId) seat = null;
        if (!seat) seat = seats.find(item => !item.bookingId);
        if (!seat) return;
        seat.id = bookingSeat;
        seat.label = getSeatDisplayLabel(bookingSeat);
        seat.bookingId = booking.id;
        seat.occupied = booking.id !== excludeBookingId;
        seat.selected = booking.id === excludeBookingId && selectedSeats.has(bookingSeat);
      });
    });

    seats.forEach(seat => {
      if (selectedSeats.has(seat.id.toUpperCase())) seat.selected = true;
    });
    return seats.map(({ bookingId, ...seat }) => seat);
  }

  function getCrewAssignmentError(crew, flightId) {
    return crew?.status === 'Off Duty' && flightId ? 'Off Duty crew members cannot be assigned to flights.' : null;
  }

  function getRouteAnalytics(routeId, flights, aircraft, bookings) {
    const routeFlights = flights.filter(flight => flight.route === routeId && flight.status !== 'Cancelled');
    const flightIds = new Set(routeFlights.map(flight => flight.id));
    const routeBookings = bookings.filter(booking => flightIds.has(booking.flight));
    const aircraftById = new Map(aircraft.map(item => [item.id, item]));
    let capacity = 0;
    let bookedSeats = 0;
    let forecast = 0;

    routeFlights.forEach(flight => {
      const assignedAircraft = aircraftById.get(flight.aircraft);
      if (!assignedAircraft) return;
      const operated = ['Departed', 'Arrived'].includes(flight.status);
      const seats = Number(assignedAircraft.capacity) || 0;
      const flightBookings = routeBookings.filter(booking => booking.flight === flight.id);
      if (operated || assignedAircraft.status === 'Active') {
        capacity += seats;
        bookedSeats += flightBookings.some(booking => booking.bookingType === 'Charter')
          ? seats
          : flightBookings.reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
      }
      if (!operated && assignedAircraft.status === 'Active') {
        const seatRevenue = Object.values(assignedAircraft.seatConfiguration || {}).reduce(
          (sum, cabin) => sum + Number(cabin.seats || 0) * Number(cabin.price || 0),
          0
        );
        forecast += assignedAircraft.aircraftType === 'Private'
          ? Math.max(seatRevenue, Number(assignedAircraft.charterPrice) || 0)
          : seatRevenue;
      }
    });

    const revenue = routeBookings.reduce((sum, booking) => sum + Number(booking.price || 0), 0);
    return {
      flights: routeFlights.length,
      bookings: routeBookings.length,
      revenue,
      capacity,
      loadFactor: capacity ? Math.min(100, Math.round((bookedSeats / capacity) * 100)) : 0,
      forecast
    };
  }

  function findSeatConflict(bookings, flightId, seat, excludeBookingId = null) {
    const requestedSeats = new Set(getSeatIds(seat));
    if (!requestedSeats.size) return null;
    return bookings.find(booking =>
      booking.id !== excludeBookingId &&
      booking.flight === flightId &&
      getSeatIds(booking.seat).some(bookingSeat => requestedSeats.has(bookingSeat))
    ) || null;
  }

  function isCancelSubmission(event) {
    return event.submitter?.value === 'cancel';
  }

  function flightDurationMs(route) {
    return Math.max(3600000, (Number(route?.distance) || 1000) / 850 * 3600000);
  }

  function timestamp(value) {
    return value == null || value === '' ? NaN : new Date(value).getTime();
  }

  function getFlightArrivalTime(flight, route) {
    if (!route) return NaN;
    const arrival = timestamp(flight.arrival);
    if (Number.isFinite(arrival)) return arrival;
    const departure = timestamp(flight.actualDeparture || flight.departure);
    return Number.isFinite(departure) ? departure + flightDurationMs(route) : NaN;
  }

  function advanceFlightStatus(flight, route, now) {
    const previousStatus = flight.status;
    const scheduledDeparture = timestamp(flight.departure);
    if (['Scheduled', 'Boarding'].includes(flight.status) && Number.isFinite(scheduledDeparture) && scheduledDeparture <= now) {
      flight.status = 'Departed';
      flight.actualDeparture = flight.actualDeparture || new Date(scheduledDeparture).toISOString();
      return { from: previousStatus, to: flight.status };
    }
    if (flight.status === 'Departed' && getFlightArrivalTime(flight, route) <= now) {
      flight.status = 'Arrived';
      flight.actualArrival = flight.actualArrival || new Date(getFlightArrivalTime(flight, route)).toISOString();
    }
    return previousStatus === flight.status ? null : { from: previousStatus, to: flight.status };
  }

  function setFlightStatus(flight, status, route, now) {
    if (flight.status === status) return null;
    const previousStatus = flight.status;
    flight.status = status;
    if (status === 'Departed') {
      flight.actualDeparture = new Date(now).toISOString();
      delete flight.actualArrival;
      const currentArrival = timestamp(flight.arrival);
      const estimatedArrival = now + flightDurationMs(route);
      if (route && (!Number.isFinite(currentArrival) || currentArrival < estimatedArrival)) {
        flight.arrival = new Date(estimatedArrival).toISOString();
      }
    } else if (status === 'Arrived') {
      if (!flight.actualDeparture && Number.isFinite(timestamp(flight.departure))) flight.actualDeparture = flight.departure;
      flight.actualArrival = new Date(now).toISOString();
    } else {
      delete flight.actualDeparture;
      delete flight.actualArrival;
    }
    return { from: previousStatus, to: status };
  }

  const operations = {
    escapeHtml,
    removeFlight,
    removeAircraft,
    removeRoute,
    planCloudSync,
    getSchedulableAircraft,
    AIRCRAFT_SERVICE_INTERVAL_HOURS,
    COMMERCIAL_CABIN_CLASSES,
    PRIVATE_CABIN_CLASS,
    getAircraftCapacity,
    createDefaultSeatConfiguration,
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
    timestamp,
    getFlightArrivalTime,
    advanceFlightStatus,
    setFlightStatus
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = operations;
  root.SkylineOperations = operations;
})(typeof window === 'undefined' ? globalThis : window);
