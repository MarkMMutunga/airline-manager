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

  function getBookableFlights(flights, aircraft) {
    const capacityByAircraft = new Map(aircraft.map(item => [item.id, Number(item.capacity)]));
    return flights.filter(flight => !['Cancelled', 'Arrived'].includes(flight.status) && capacityByAircraft.get(flight.aircraft) > 0);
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
    getBookableFlights,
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
