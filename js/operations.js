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
    return flights.filter(flight => flight.status !== 'Cancelled' && capacityByAircraft.get(flight.aircraft) > 0);
  }

  function isCancelSubmission(event) {
    return event.submitter?.value === 'cancel';
  }

  const operations = { escapeHtml, removeFlight, removeAircraft, removeRoute, planCloudSync, getSchedulableAircraft, getBookableFlights, isCancelSubmission };
  if (typeof module !== 'undefined' && module.exports) module.exports = operations;
  root.SkylineOperations = operations;
})(typeof window === 'undefined' ? globalThis : window);
