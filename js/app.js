const STORAGE_KEY = 'airline-ops-data-v2';
const THEME_KEY = 'airline-ops-theme';
const OWNER_KEY = 'airline-ops-owner';
const {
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
  getConfiguredBookingPrice,
  getSeatIds,
  getBookingSeatCount,
  getSeatDisplayLabel,
  getSeatMapSeats,
  getCrewAssignmentError,
  getRouteAnalytics,
  normalizeAircraftConfiguration,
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
} = window.SkylineOperations;
const supabaseClient = window.supabase && window.SKYLINE_SUPABASE_CONFIG
  ? window.supabase.createClient(window.SKYLINE_SUPABASE_CONFIG.url, window.SKYLINE_SUPABASE_CONFIG.publishableKey)
  : null;
let authSignUpMode = false;
let cloudSyncQueue = Promise.resolve();
let cloudSyncStatusTimer = 0;
let currentViewName = 'dashboard';
let airspaceCache = null;
let airspaceRequest = null;
let airspaceRequestKey = '';
const AIRSPACE_REFRESH_INTERVAL = 240000;

const defaultData = {
  flights: [],
  aircraft: [],
  crew: [],
  routes: [],
  bookings: [],
  activity: []
};

function loadData() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || defaultData; }
  catch { return { ...defaultData }; }
}
function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (supabaseClient) {
    queueCloudSync(async () => {
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      if (!data.session) return false;
      const owner = localStorage.getItem(OWNER_KEY);
      if (owner && owner !== data.session.user.id) return false;
      return syncLocalToCloud(data.session);
    });
  }
}

function reportCloudSyncError(error) {
  console.error('Cloud synchronization failed:', error);
  const status = document.getElementById('cloud-sync-status');
  if (status) {
    clearTimeout(cloudSyncStatusTimer);
    status.textContent = 'Cloud sync failed';
    status.hidden = false;
    status.title = error?.message || 'Check your connection and Supabase setup.';
  }
}

function queueCloudSync(operation) {
  cloudSyncQueue = cloudSyncQueue.catch(() => {}).then(operation).then(didSync => {
    if (!didSync) return;
    const status = document.getElementById('cloud-sync-status');
    if (status) {
      clearTimeout(cloudSyncStatusTimer);
      status.textContent = 'Cloud data synced';
      status.hidden = false;
      status.title = '';
      cloudSyncStatusTimer = setTimeout(() => { status.hidden = true; }, 2500);
    }
  }).catch(reportCloudSyncError);
  return cloudSyncQueue;
}

function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.body.classList.toggle('dark-theme', isDark);
  const toggle = document.getElementById('theme-toggle');
  if (toggle) {
    toggle.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
    toggle.title = isDark ? 'Switch to light theme' : 'Switch to dark theme';
  }
}

function updateAuthButton(session) {
  const button = document.getElementById('auth-toggle');
  if (!button) return;
  button.textContent = session?.user?.email ? session.user.email.split('@')[0] : 'Sign in';
  button.title = session?.user ? 'Sign out' : 'Sign in';
  button.setAttribute('aria-label', button.title);
}

async function initializeAuth() {
  if (!supabaseClient) return;
  const { data } = await supabaseClient.auth.getSession();
  updateAuthButton(data.session);
  if (data.session) {
    await syncCloudData(data.session);
    renderView('dashboard');
  }
  supabaseClient.auth.onAuthStateChange(async (_event, session) => {
    updateAuthButton(session);
    if (session) {
      await syncCloudData(session);
      renderView('dashboard');
    }
  });
}

async function submitAuth(event) {
  event.preventDefault();
  const message = document.getElementById('auth-message');
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!supabaseClient) {
    message.textContent = 'Cloud authentication is unavailable.';
    return;
  }
  const result = authSignUpMode
    ? await supabaseClient.auth.signUp({ email, password })
    : await supabaseClient.auth.signInWithPassword({ email, password });
  if (result.error) {
    message.textContent = result.error.message;
    return;
  }
  message.textContent = authSignUpMode ? 'Account created. Check your email if confirmation is enabled.' : 'Signed in successfully.';
  document.getElementById('auth-dialog').close();
}

async function handleAuthToggle() {
  if (!supabaseClient) return;
  const { data } = await supabaseClient.auth.getSession();
  if (data.session) {
    await supabaseClient.auth.signOut();
    updateAuthButton(null);
    return;
  }
  document.getElementById('auth-dialog').showModal();
}

function configureAuthUi() {
  const authForm = document.getElementById('auth-form');
  const modeToggle = document.getElementById('auth-mode-toggle');
  const title = document.getElementById('auth-title');
  const submit = document.getElementById('auth-submit');
  modeToggle.onclick = () => {
    authSignUpMode = !authSignUpMode;
    title.textContent = authSignUpMode ? 'Create account' : 'Sign in';
    submit.textContent = authSignUpMode ? 'Create account' : 'Sign in';
    modeToggle.textContent = authSignUpMode ? 'Back to sign in' : 'Create account';
  };
  authForm.onsubmit = submitAuth;
  document.getElementById('auth-close').onclick = () => document.getElementById('auth-dialog').close();
  document.getElementById('auth-toggle').onclick = handleAuthToggle;
  initializeAuth();
}

async function syncCloudData(session) {
  if (!supabaseClient || !session?.user) return;
  return queueCloudSync(async () => {
    const userId = session.user.id;
    const previousOwner = localStorage.getItem(OWNER_KEY);
    if (previousOwner && previousOwner !== userId) {
      state = Object.keys(defaultData).reduce((data, table) => ({ ...data, [table]: [] }), {});
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }

    const tables = ['flights', 'aircraft', 'crew', 'routes', 'bookings', 'activity'];
    const results = await Promise.all(tables.map(table => supabaseClient.from(table).select('*').eq('user_id', userId)));
    const failedResult = results.find(result => result.error);
    if (failedResult) throw failedResult.error;

    const hasCloudData = results.some(result => result.data.length > 0);
    if (!hasCloudData) {
      localStorage.setItem(OWNER_KEY, userId);
      return syncLocalToCloud(session);
    }
    tables.forEach((table, index) => {
      state[table] = results[index].data.map(({ user_id, actual_departure, actual_arrival, last_service_hours, aircraft_type, seat_configuration, charter_price, booking_type, ...item }) => {
        if (table === 'flights') return { ...item, actualDeparture: actual_departure, actualArrival: actual_arrival };
        if (table === 'aircraft') return normalizeAircraftConfiguration({
          ...item,
          lastServiceHours: last_service_hours ?? 0,
          aircraftType: aircraft_type || 'Commercial',
          seatConfiguration: seat_configuration,
          charterPrice: charter_price
        });
        if (table === 'bookings') return { ...item, bookingType: booking_type || 'Seat' };
        return item;
      });
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    localStorage.setItem(OWNER_KEY, userId);
    return true;
  });
}

async function syncLocalToCloud(session) {
  if (!supabaseClient || !session?.user) return;
  const userId = session.user.id;
  const tables = ['flights', 'aircraft', 'crew', 'routes', 'bookings', 'activity'];
  for (const table of tables) {
    if (table === 'activity') {
      const deletion = await supabaseClient.from(table).delete().eq('user_id', userId);
      if (deletion.error) throw deletion.error;
      const rows = state[table].map(item => ({ ...item, user_id: userId }));
      if (rows.length) {
        const insertion = await supabaseClient.from(table).insert(rows);
        if (insertion.error) throw insertion.error;
      }
      continue;
    }

    const { data: cloudRows, error: selectError } = await supabaseClient.from(table).select('id').eq('user_id', userId);
    if (selectError) throw selectError;
    const { rows: scopedRows, staleIds } = planCloudSync(state[table], cloudRows, userId);
    const rows = table === 'flights'
      ? scopedRows.map(({ actualDeparture, actualArrival, ...row }) => ({
        ...row,
        actual_departure: actualDeparture || null,
        actual_arrival: actualArrival || null
      }))
      : table === 'aircraft'
        ? scopedRows.map(({ lastServiceHours, aircraftType, seatConfiguration, charterPrice, ...row }) => ({
          ...row,
          last_service_hours: lastServiceHours ?? 0,
          aircraft_type: aircraftType || 'Commercial',
          seat_configuration: seatConfiguration,
          charter_price: charterPrice ?? 0
        }))
        : table === 'bookings'
          ? scopedRows.map(({ bookingType, ...row }) => ({ ...row, booking_type: bookingType || 'Seat' }))
        : scopedRows;
    if (rows.length) {
      const upsert = await supabaseClient.from(table).upsert(rows);
      if (upsert.error) throw upsert.error;
    }
    if (staleIds.length) {
      const deletion = await supabaseClient.from(table).delete().eq('user_id', userId).in('id', staleIds);
      if (deletion.error) throw deletion.error;
    }
  }
  localStorage.setItem(OWNER_KEY, userId);
  return true;
}

function seedData() {
  if (state.routes.length || state.aircraft.length || state.flights.length) return;
  const r1 = { id: uid(), code: 'SK101', origin: 'New York', dest: 'London', distance: 5570 };
  const r2 = { id: uid(), code: 'SK202', origin: 'London', dest: 'Dubai', distance: 5470 };
  const r3 = { id: uid(), code: 'SK303', origin: 'Dubai', dest: 'Singapore', distance: 6750 };
  state.routes.push(r1, r2, r3);
  const a1 = { id: uid(), tail: 'N123SK', model: 'Boeing 777', capacity: 300, status: 'Active', hours: 12400 };
  const a2 = { id: uid(), tail: 'N456SK', model: 'Airbus A350', capacity: 280, status: 'Active', hours: 8900 };
  const a3 = { id: uid(), tail: 'N789SK', model: 'Boeing 737', capacity: 180, status: 'Maintenance', hours: 21000 };
  state.aircraft.push(...[a1, a2, a3].map(normalizeAircraftConfiguration));
  const c1 = { id: uid(), name: 'John Carter', role: 'Pilot', status: 'On Duty', hours: 8500 };
  const c2 = { id: uid(), name: 'Sarah Lee', role: 'Co-Pilot', status: 'Available', hours: 4200 };
  const c3 = { id: uid(), name: 'Mike Brown', role: 'Flight Attendant', status: 'On Duty', hours: 3100 };
  const c4 = { id: uid(), name: 'Anna White', role: 'Engineer', status: 'Available', hours: 6700 };
  state.crew.push(c1, c2, c3, c4);
  const now = Date.now();
  const f1 = { id: uid(), number: 'SK101', route: r1.id, aircraft: a1.id, departure: new Date(now + 3600000).toISOString(), status: 'Scheduled' };
  const f2 = { id: uid(), number: 'SK202', route: r2.id, aircraft: a2.id, departure: new Date(now + 7200000).toISOString(), status: 'Boarding' };
  const f3 = { id: uid(), number: 'SK303', route: r3.id, aircraft: a3.id, departure: new Date(now - 1800000).toISOString(), status: 'Delayed' };
  state.flights.push(f1, f2, f3);
  state.bookings.push(
    { id: uid(), passenger: 'Alice Johnson', flight: f1.id, seat: '12A', cls: 'Economy', price: 450, bookingType: 'Seat' },
    { id: uid(), passenger: 'Bob Smith', flight: f1.id, seat: '1A', cls: 'Business', price: 1200, bookingType: 'Seat' },
    { id: uid(), passenger: 'Carol Davis', flight: f2.id, seat: '8C', cls: 'Economy', price: 600, bookingType: 'Seat' },
    { id: uid(), passenger: 'Dan Evans', flight: f2.id, seat: '2F', cls: 'First', price: 2500, bookingType: 'Seat' }
  );
  logActivity('Seeded demo data');
  saveData();
}

let state = loadData();
Object.keys(defaultData).forEach(k => { if (!state[k]) state[k] = []; });
state.aircraft = state.aircraft.map(normalizeAircraftConfiguration);
state.bookings = state.bookings.map(booking => ({ ...booking, bookingType: booking.bookingType || 'Seat' }));
if (state.aircraft.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
seedData();

function uid() { return Math.random().toString(36).slice(2, 10); }
function money(n) { return '$' + Number(n).toLocaleString(); }
function logActivity(text) { state.activity.unshift({ text, time: new Date().toLocaleTimeString() }); state.activity = state.activity.slice(0, 20); }

let trafficUpdateTimer = 0;
let airspaceUpdateTimer = 0;

function renderView(name) {
  currentViewName = name;
  clearInterval(trafficUpdateTimer);
  trafficUpdateTimer = 0;
  clearInterval(airspaceUpdateTimer);
  airspaceUpdateTimer = 0;
  const tpl = document.getElementById('tpl-' + name);
  document.getElementById('app').innerHTML = '';
  document.getElementById('app').appendChild(tpl.content.cloneNode(true));
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  renderNotifications();
  if (name === 'dashboard') renderDashboard();
  if (name === 'flights') renderFlights();
  if (name === 'aircraft') renderAircraft();
  if (name === 'crew') renderCrew();
  if (name === 'routes') renderRoutes();
  if (name === 'bookings') renderBookings();
}

function refreshFlightStatuses(now = Date.now()) {
  const transitions = [];
  state.flights.forEach(flight => {
    const route = state.routes.find(item => item.id === flight.route);
    const transition = advanceFlightStatus(flight, route, now);
    if (transition) transitions.push({ flight, ...transition });
  });
  if (!transitions.length) return;
  transitions.forEach(({ flight, from, to }) => logActivity(`Flight ${flight.number} automatically changed from ${from} to ${to}`));
  saveData();
  renderView(currentViewName);
}

function getNotifications() {
  const notifications = [];
  state.flights.filter(flight => ['Delayed', 'Cancelled'].includes(flight.status)).forEach(flight => {
    const route = state.routes.find(item => item.id === flight.route);
    notifications.push({ severity: 'high', title: `Flight ${flight.number} is ${flight.status.toLowerCase()}`, detail: route ? `${route.origin} to ${route.dest}` : 'Route unavailable', flightId: flight.id });
  });
  state.aircraft.filter(aircraft => ['Maintenance', 'Grounded'].includes(aircraft.status)).forEach(aircraft => {
    notifications.push({ severity: aircraft.status === 'Grounded' ? 'high' : 'watch', title: `${aircraft.tail} requires attention`, detail: `${aircraft.model} is ${aircraft.status.toLowerCase()}` });
  });
  if (!state.crew.some(member => member.status === 'On Duty')) {
    notifications.push({ severity: 'high', title: 'No crew currently on duty', detail: 'Review the crew roster before dispatching flights' });
  }
  state.crew.filter(member => Number(member.hours) >= 9000).forEach(member => {
    const critical = Number(member.hours) >= 10000;
    notifications.push({ severity: critical ? 'high' : 'watch', title: `${member.name} needs duty-hour review`, detail: `${Number(member.hours).toLocaleString()} flight hours recorded${critical ? ' · assignment review recommended' : ' · approaching review threshold'}` });
  });
  return notifications;
}

function renderNotifications() {
  const count = document.getElementById('notification-count');
  const list = document.getElementById('notification-list');
  if (!count || !list) return;
  const notifications = getNotifications();
  count.textContent = notifications.length;
  count.hidden = notifications.length === 0;
  list.innerHTML = notifications.length ? notifications.map(notification => `<article class="notification-item ${escapeHtml(notification.severity)}"><div><strong>${escapeHtml(notification.title)}</strong><span>${escapeHtml(notification.detail)}</span></div>${notification.flightId ? `<button class="notification-link" data-notification-flight="${escapeHtml(notification.flightId)}">View flight</button>` : ''}</article>`).join('') : '<div class="notification-empty">All operations are clear.</div>';
  list.querySelectorAll('[data-notification-flight]').forEach(button => button.onclick = () => {
    document.getElementById('notification-dialog').close();
    showFlightDetails(button.dataset.notificationFlight);
  });
}

function renderDashboard() {
  document.getElementById('kpi-flights').textContent = state.flights.filter(flight => ['Boarding', 'Departed'].includes(flight.status)).length;
  document.getElementById('kpi-aircraft').textContent = state.aircraft.length;
  document.getElementById('kpi-crew').textContent = state.crew.filter(c => c.status === 'On Duty').length;
  document.getElementById('kpi-bookings').textContent = state.bookings.length;
  const rev = state.bookings.reduce((s, b) => s + Number(b.price || 0), 0);
  document.getElementById('kpi-revenue').textContent = money(rev);
  const delayed = state.flights.filter(f => f.status === 'Delayed' || f.status === 'Cancelled').length;
  const ontime = state.flights.length ? Math.round((1 - delayed / state.flights.length) * 100) : 100;
  document.getElementById('kpi-ontime').textContent = ontime + '%';
  const ul = document.getElementById('activity');
  ul.innerHTML = state.activity.map(a => `<li>${escapeHtml(a.time)} — ${escapeHtml(a.text)}</li>`).join('') || '<li>No activity yet</li>';
  renderRevenueAnalytics();
  renderAirspace();
  renderTrafficMap();
  renderWeather();
}

function getNetworkAirspaceBounds() {
  const coordinates = state.flights.flatMap(flight => {
    const route = state.routes.find(item => item.id === flight.route);
    if (!route) return [];
    return [cityCoordinates[route.origin.toLowerCase()], cityCoordinates[route.dest.toLowerCase()]].filter(Boolean);
  });
  if (!coordinates.length) return null;
  const latitudes = coordinates.map(point => point[0]);
  const longitudes = coordinates.map(point => point[1]);
  return {
    lamin: Math.max(-85, Math.min(...latitudes) - 4),
    lomin: Math.max(-180, Math.min(...longitudes) - 4),
    lamax: Math.min(85, Math.max(...latitudes) + 4),
    lomax: Math.min(180, Math.max(...longitudes) + 4)
  };
}

async function fetchAirspaceData(force = false) {
  const bounds = getNetworkAirspaceBounds();
  if (!bounds) throw new Error('No mapped airports are available for live airspace data.');
  const key = JSON.stringify(bounds);
  if (!force && airspaceCache?.key === key && Date.now() - airspaceCache.fetchedAt < AIRSPACE_REFRESH_INTERVAL) return airspaceCache;
  if (airspaceRequest && airspaceRequestKey === key) return airspaceRequest;

  const url = new URL('https://opensky-network.org/api/states/all');
  Object.entries(bounds).forEach(([name, value]) => url.searchParams.set(name, value.toFixed(2)));
  airspaceRequestKey = key;
  airspaceRequest = (async () => {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`OpenSky returned HTTP ${response.status}.`);
    const data = await response.json();
    if (data.states !== null && !Array.isArray(data.states)) throw new Error('OpenSky returned an invalid state list.');
    airspaceCache = { key, states: data.states || [], fetchedAt: Date.now() };
    return airspaceCache;
  })();
  try {
    return await airspaceRequest;
  } finally {
    if (airspaceRequestKey === key) {
      airspaceRequest = null;
      airspaceRequestKey = '';
    }
  }
}

function showAirspaceData(data, stale = false) {
  const count = document.getElementById('airspace-count');
  const status = document.getElementById('airspace-status');
  if (!count || !status) return;
  count.textContent = `${data.states.length.toLocaleString()} aircraft in network area`;
  status.textContent = `${stale ? 'OpenSky data is stale' : 'OpenSky network area'} · ${new Date(data.fetchedAt).toLocaleTimeString()}`;
}

async function renderAirspace(force = false) {
  const count = document.getElementById('airspace-count');
  const status = document.getElementById('airspace-status');
  if (!count || !status) return;
  try {
    const data = await fetchAirspaceData(force);
    showAirspaceData(data);
  } catch (error) {
    const currentBounds = getNetworkAirspaceBounds();
    if (airspaceCache && airspaceCache.key === JSON.stringify(currentBounds)) showAirspaceData(airspaceCache, true);
    else {
      count.textContent = currentBounds ? 'Unavailable' : 'No mapped airports';
      status.textContent = `${error.message} Local route tracking remains available.`;
    }
  }
}

async function addLiveAirspace(map) {
  if (!map || !document.getElementById('traffic-map')?.isConnected) return;
  const liveLayer = L.layerGroup().addTo(map);
  const updateMarkers = data => {
    if (!document.getElementById('traffic-map')?.isConnected) return;
    liveLayer.clearLayers();
    data.states.filter(item =>
      Number.isFinite(item[5]) && Number.isFinite(item[6]) &&
      item[5] >= -180 && item[5] <= 180 && item[6] >= -90 && item[6] <= 90
    ).slice(0, 300).forEach(item => {
      const callsign = (item[1] || 'Unknown').trim();
      const marker = L.marker([item[6], item[5]], { icon: L.divIcon({ className: 'live-aircraft-marker', html: '<span>✈</span>', iconSize: [18, 18], iconAnchor: [9, 9] }) });
      marker.bindTooltip(`${escapeHtml(callsign)} · Live OpenSky`);
      liveLayer.addLayer(marker);
    });
  };
  const refresh = async force => {
    try {
      const data = await fetchAirspaceData(force);
      updateMarkers(data);
      showAirspaceData(data);
    } catch (error) {
      const bounds = getNetworkAirspaceBounds();
      if (airspaceCache && airspaceCache.key === JSON.stringify(bounds)) {
        updateMarkers(airspaceCache);
        showAirspaceData(airspaceCache, true);
      } else {
        const status = document.getElementById('airspace-status');
        if (status) status.textContent = `${error.message} Retrying in ${AIRSPACE_REFRESH_INTERVAL / 60000} minutes.`;
      }
    }
  };
  refresh(false);
  airspaceUpdateTimer = setInterval(() => refresh(true), AIRSPACE_REFRESH_INTERVAL);
}

function renderRevenueAnalytics() {
  const analytics = document.getElementById('revenue-analytics');
  if (!analytics) return;
  const totalRevenue = state.bookings.reduce((sum, booking) => sum + Number(booking.price || 0), 0);
  const averageFare = state.bookings.length ? totalRevenue / state.bookings.length : 0;
  const premiumBookings = state.bookings.filter(booking => ['Business', 'First', PRIVATE_CABIN_CLASS].includes(booking.cls));
  const premiumShare = state.bookings.length ? Math.round((premiumBookings.length / state.bookings.length) * 100) : 0;
  const classes = [...COMMERCIAL_CABIN_CLASSES, PRIVATE_CABIN_CLASS].map(name => {
    const bookings = state.bookings.filter(booking => booking.cls === name);
    return { name, revenue: bookings.reduce((sum, booking) => sum + Number(booking.price || 0), 0), count: bookings.length };
  });
  const highestClassRevenue = Math.max(...classes.map(item => item.revenue), 1);
  analytics.innerHTML = `
    <div class="revenue-metrics">
      <div><span>Total revenue</span><strong>${money(totalRevenue)}</strong></div>
      <div><span>Average booking value</span><strong>${money(Math.round(averageFare))}</strong></div>
      <div><span>Premium share</span><strong>${premiumShare}%</strong></div>
    </div>
    <div class="class-revenue">
      <div class="subsection-heading"><strong>Revenue by cabin</strong><span>${state.bookings.length} bookings</span></div>
      ${classes.map(item => `<div class="revenue-row"><div class="revenue-row-label"><span>${item.name}</span><small>${item.count} booking${item.count === 1 ? '' : 's'} · ${money(item.revenue)}</small></div><i class="revenue-track"><b style="width: ${Math.round((item.revenue / highestClassRevenue) * 100)}%"></b></i></div>`).join('')}
    </div>`;
}

const cityCoordinates = {
  'new york': [40.7128, -74.006],
  london: [51.5072, -0.1276],
  dubai: [25.2048, 55.2708],
  singapore: [1.3521, 103.8198],
  tokyo: [35.6762, 139.6503],
  sydney: [-33.8688, 151.2093],
  'los angeles': [34.0522, -118.2437],
  paris: [48.8566, 2.3522],
  frankfurt: [50.1109, 8.6821],
  'hong kong': [22.3193, 114.1694]
};

function flightProgress(flight, route) {
  if (!route || flight.status === 'Cancelled') return 0;
  if (flight.status === 'Arrived') return 1;
  const departure = new Date(flight.actualDeparture || flight.departure).getTime();
  const arrival = getFlightArrivalTime(flight, route);
  if (!Number.isFinite(departure) || !Number.isFinite(arrival) || Date.now() <= departure) return 0;
  if (flight.status !== 'Departed' && !flight.actualDeparture) return 0;
  return Math.max(0, Math.min((Date.now() - departure) / Math.max(1, arrival - departure), 0.99));
}

function flightProgressLabel(flight, route) {
  if (flight.status === 'Cancelled' || flight.status === 'Delayed') return flight.status;
  if (flight.status === 'Arrived') return 'Arrived';
  if (flight.status === 'Departed' && !route) return 'In air';
  if (flight.status !== 'Departed' && !flight.actualDeparture) return flight.status === 'Boarding' ? 'Boarding' : 'On ground';
  const progress = flightProgress(flight, route);
  if (progress === 0) return 'On ground';
  if (progress >= 0.99) return 'Arriving';
  return `${Math.round(progress * 100)}% en route`;
}

function flightEta(flight, route) {
  if (flight.status === 'Cancelled') return 'Not available';
  const actualArrival = new Date(flight.actualArrival || '').getTime();
  if (flight.status === 'Arrived' && Number.isFinite(actualArrival)) return `Arrived ${new Date(actualArrival).toLocaleTimeString()}`;
  if (!route) return 'Not available';
  const arrival = getFlightArrivalTime(flight, route);
  if (!Number.isFinite(arrival)) return 'Not available';
  if (flight.status === 'Arrived') return `Arrived ${new Date(arrival).toLocaleTimeString()}`;
  return `ETA ${new Date(arrival).toLocaleString()}`;
}

function renderTrafficMap() {
  const mapElement = document.getElementById('traffic-map');
  const summary = document.getElementById('traffic-summary');
  if (!mapElement || !summary) return;
  const mappedFlights = state.flights.filter(f => {
    const route = state.routes.find(r => r.id === f.route);
    return route && cityCoordinates[route.origin.toLowerCase()] && cityCoordinates[route.dest.toLowerCase()];
  });
  summary.textContent = `${mappedFlights.length} route${mappedFlights.length === 1 ? '' : 's'} tracked`;
  if (!window.L) {
    mapElement.textContent = 'Map service unavailable. Check your internet connection.';
    return;
  }
  const map = L.map(mapElement, { zoomControl: false, worldCopyJump: true }).setView([25, 30], 2);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 6
  }).addTo(map);
  const bounds = [];
  const airports = new Map();
  const colors = { Scheduled: '#94a3b8', Boarding: '#f59e0b', Departed: '#22c55e', Arrived: '#14b8a6', Delayed: '#ef4444', Cancelled: '#64748b' };

  const movingPlanes = [];
  mappedFlights.forEach(flight => {
    const route = state.routes.find(r => r.id === flight.route);
    const origin = cityCoordinates[route.origin.toLowerCase()];
    const destination = cityCoordinates[route.dest.toLowerCase()];
    const color = colors[flight.status] || '#38bdf8';
    const routeLine = L.polyline([origin, destination], { color, weight: 3, opacity: 0.75, dashArray: flight.status === 'Scheduled' ? '6 8' : null }).addTo(map);
    routeLine.bindTooltip(`${escapeHtml(flight.number)}: ${escapeHtml(route.origin)} to ${escapeHtml(route.dest)}<br>${escapeHtml(flight.status)}`);
    routeLine.on('click', () => showFlightDetails(flight.id));
    bounds.push(origin, destination);
    [[route.origin, origin], [route.dest, destination]].forEach(([city, coordinates]) => {
      if (airports.has(city)) return;
      airports.set(city, true);
      L.circleMarker(coordinates, { radius: 6, color: '#e2e8f0', weight: 2, fillColor: '#0ea5e9', fillOpacity: 1 }).addTo(map).bindTooltip(escapeHtml(city));
    });
    const progress = flightProgress(flight, route);
    const planePosition = [origin[0] + (destination[0] - origin[0]) * progress, origin[1] + (destination[1] - origin[1]) * progress];
    const plane = L.marker(planePosition, { icon: L.divIcon({ className: `plane-marker ${escapeHtml(flight.status.toLowerCase())}`, html: '<span>✈</span>', iconSize: [28, 28], iconAnchor: [14, 14] }) }).addTo(map).bindTooltip(`${escapeHtml(flight.number)} · ${escapeHtml(flight.status)}`);
    plane.on('click', () => showFlightDetails(flight.id));
    movingPlanes.push({ plane, flight, route, origin, destination });
  });
  if (bounds.length) map.fitBounds(bounds, { padding: [30, 30] });
  addLiveAirspace(map);
  if (movingPlanes.length) {
    const updatePlanes = () => {
      movingPlanes.forEach(item => {
        const progress = flightProgress(item.flight, item.route);
        item.plane.setLatLng([
          item.origin[0] + (item.destination[0] - item.origin[0]) * progress,
          item.origin[1] + (item.destination[1] - item.origin[1]) * progress
        ]);
      });
    };
    updatePlanes();
    trafficUpdateTimer = setInterval(updatePlanes, 15000);
  }
}

function weatherLabel(code) {
  if (code === 0) return 'Clear sky';
  if ([1, 2, 3].includes(code)) return 'Partly cloudy';
  if ([45, 48].includes(code)) return 'Foggy';
  if ([51, 53, 55, 56, 57].includes(code)) return 'Drizzle';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'Rain';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'Snow';
  if ([95, 96, 99].includes(code)) return 'Thunderstorm';
  return 'Mixed conditions';
}

async function renderWeather() {
  const weatherGrid = document.getElementById('weather-grid');
  const weatherAlerts = document.getElementById('weather-alerts');
  if (!weatherGrid || !weatherAlerts) return;
  const cities = [...new Set(state.flights.flatMap(flight => {
    const route = state.routes.find(r => r.id === flight.route);
    return route ? [route.origin, route.dest] : [];
  }))].filter(city => cityCoordinates[city.toLowerCase()]);
  if (!cities.length) {
    weatherAlerts.innerHTML = '';
    weatherGrid.innerHTML = '<div class="weather-loading">No mapped airports in the current flight network.</div>';
    return;
  }
  const results = await Promise.all(cities.map(async city => {
    const [latitude, longitude] = cityCoordinates[city.toLowerCase()];
    try {
      const response = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,wind_speed_10m,weather_code&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`);
      if (!response.ok) throw new Error('Weather request failed');
      const data = await response.json();
      return { city, current: data.current };
    } catch {
      return { city, error: true };
    }
  }));
  if (!weatherGrid.isConnected) return;
  const riskResults = results.filter(result => result.current && (result.current.wind_speed_10m >= 25 || result.current.weather_code >= 45));
  weatherAlerts.innerHTML = riskResults.map(result => `<div class="weather-alert"><strong>Weather alert</strong><span>${escapeHtml(result.city)}: ${weatherLabel(result.current.weather_code)} with ${Math.round(result.current.wind_speed_10m)} mph winds may affect operations.</span></div>`).join('');
  weatherGrid.innerHTML = results.map(result => result.error
    ? `<article class="weather-card"><strong>${escapeHtml(result.city)}</strong><span>Weather unavailable</span></article>`
    : `<article class="weather-card ${result.current.wind_speed_10m >= 25 || result.current.weather_code >= 45 ? 'weather-risk' : ''}"><div class="weather-card-top"><strong>${escapeHtml(result.city)}</strong><span>${weatherLabel(result.current.weather_code)}</span></div><b>${Math.round(result.current.temperature_2m)}°F</b><span>Wind ${Math.round(result.current.wind_speed_10m)} mph</span></article>`
  ).join('');
}

function showFlightDetails(flightId) {
  const flight = state.flights.find(item => item.id === flightId);
  if (!flight) return;
  const route = state.routes.find(item => item.id === flight.route);
  const aircraft = state.aircraft.find(item => item.id === flight.aircraft);
  const bookingCount = state.bookings.filter(item => item.flight === flight.id).length;
  document.getElementById('detail-flight-number').textContent = flight.number;
  document.getElementById('flight-detail-content').innerHTML = `
    <div class="detail-status"><span class="status ${escapeHtml(flight.status)}">${escapeHtml(flight.status)}</span><span>${bookingCount} booking${bookingCount === 1 ? '' : 's'}</span></div>
    <div class="detail-route"><strong>${escapeHtml(route ? route.origin : 'Unknown')}</strong><span>→</span><strong>${escapeHtml(route ? route.dest : 'Unknown')}</strong></div>
    <dl class="detail-grid">
      <div><dt>Departure</dt><dd>${escapeHtml(new Date(flight.departure).toLocaleString())}</dd></div>
      <div><dt>Progress</dt><dd>${escapeHtml(flightProgressLabel(flight, route))}</dd></div>
      <div><dt>Aircraft</dt><dd>${escapeHtml(aircraft ? `${aircraft.tail} · ${aircraft.model}` : 'Unassigned')}</dd></div>
      <div><dt>Capacity</dt><dd>${escapeHtml(aircraft ? `${aircraft.capacity} seats` : 'Not available')}</dd></div>
      <div><dt>Distance</dt><dd>${escapeHtml(route ? `${Number(route.distance).toLocaleString()} km` : 'Not available')}</dd></div>
      <div><dt>Arrival</dt><dd>${escapeHtml(flightEta(flight, route))}</dd></div>
      <div><dt>Actual departure</dt><dd>${escapeHtml(flight.actualDeparture ? new Date(flight.actualDeparture).toLocaleString() : 'Not recorded')}</dd></div>
      <div><dt>Actual arrival</dt><dd>${escapeHtml(flight.actualArrival ? new Date(flight.actualArrival).toLocaleString() : 'Not recorded')}</dd></div>
    </dl>`;
  document.getElementById('flight-detail-dialog').showModal();
}

function csvValue(value) {
  return `"${String(value ?? '').replaceAll('"', '""')}"`;
}

function downloadExport(format) {
  let filename;
  let content;
  let type;
  if (format === 'json') {
    filename = 'skyline-ops-backup.json';
    content = JSON.stringify({ exportedAt: new Date().toISOString(), data: state }, null, 2);
    type = 'application/json';
  } else if (format === 'flights') {
    filename = 'skyline-ops-flights.csv';
    content = [['Flight', 'Route', 'Aircraft', 'Departure', 'Arrival', 'Actual departure', 'Actual arrival', 'Status'], ...state.flights.map(flight => {
      const route = state.routes.find(item => item.id === flight.route);
      const aircraft = state.aircraft.find(item => item.id === flight.aircraft);
      return [
        flight.number,
        route ? `${route.origin} to ${route.dest}` : '',
        aircraft ? aircraft.tail : '',
        flight.departure,
        flightEta(flight, route),
        flight.actualDeparture || '',
        flight.actualArrival || '',
        flight.status
      ];
    })].map(row => row.map(csvValue).join(',')).join('\r\n');
    type = 'text/csv';
  } else {
    filename = 'skyline-ops-bookings.csv';
    content = [['Passenger / group', 'Flight', 'Booking type', 'Seats', 'Class', 'Total price'], ...state.bookings.map(booking => {
      const flight = state.flights.find(item => item.id === booking.flight);
      return [
        booking.passenger,
        flight ? flight.number : '',
        booking.bookingType || 'Seat',
        booking.bookingType === 'Charter' ? 'Whole aircraft' : getSeatDisplayLabel(booking.seat),
        booking.cls,
        booking.price
      ];
    })].map(row => row.map(csvValue).join(',')).join('\r\n');
    type = 'text/csv';
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
  document.getElementById('export-dialog').close();
}

function renderFlights() {
  const body = document.getElementById('flights-body');
  const search = document.getElementById('flight-search');
  const statusFilter = document.getElementById('flight-status-filter');
  const form = document.getElementById('flight-form');
  const routeSel = document.getElementById('flight-route');
  const aircraftSel = document.getElementById('flight-aircraft');
  const departureInput = form.elements.departure;
  const arrivalInput = form.elements.arrival;
  const statusInput = form.elements.status;
  const validationNote = document.getElementById('flight-validation-note');
  const dialogTitle = document.getElementById('flight-dialog-title');
  const saveButton = document.getElementById('flight-save');
  let editingFlightId = null;
  const schedulableAircraft = getSchedulableAircraft(state.aircraft);

  const dateTimeLocalValue = value => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const populateAircraftOptions = currentFlight => {
    const options = schedulableAircraft.map(aircraft => `<option value="${escapeHtml(aircraft.id)}">${escapeHtml(aircraft.tail)} ${escapeHtml(aircraft.model)}</option>`);
    const assignedAircraft = currentFlight && state.aircraft.find(item => item.id === currentFlight.aircraft);
    if (assignedAircraft && assignedAircraft.status !== 'Active') {
      options.unshift(`<option value="${escapeHtml(assignedAircraft.id)}">${escapeHtml(assignedAircraft.tail)} ${escapeHtml(assignedAircraft.model)} (${escapeHtml(assignedAircraft.status)} · currently assigned)</option>`);
    }
    aircraftSel.innerHTML = '<option value="" selected disabled>Choose active aircraft</option>' + options.join('');
  };

  const updateArrivalEstimate = () => {
    if (arrivalInput.dataset.manual === 'true') return;
    const route = state.routes.find(item => item.id === routeSel.value);
    const departure = new Date(departureInput.value).getTime();
    if (!route || !Number.isFinite(departure)) {
      arrivalInput.value = '';
      return;
    }
    arrivalInput.value = dateTimeLocalValue(new Date(departure + flightDurationMs(route)).toISOString());
  };

  const renderRows = () => {
    const query = search.value.trim().toLowerCase();
    const selectedStatus = statusFilter.value;
    const visibleFlights = state.flights.filter(f => {
      const route = state.routes.find(r => r.id === f.route);
      const aircraft = state.aircraft.find(a => a.id === f.aircraft);
      const searchable = [f.number, route?.origin, route?.dest, aircraft?.tail, aircraft?.model].filter(Boolean).join(' ').toLowerCase();
      return (!query || searchable.includes(query)) && (selectedStatus === 'all' || f.status === selectedStatus);
    });
    body.innerHTML = visibleFlights.map(f => {
      const route = state.routes.find(r => r.id === f.route);
      const ac = state.aircraft.find(a => a.id === f.aircraft);
      const statusOptions = ['Scheduled', 'Boarding', 'Departed', 'Arrived', 'Delayed', 'Cancelled']
        .map(status => `<option ${status === f.status ? 'selected' : ''}>${status}</option>`).join('');
      return `<tr>
        <td><button class="flight-link" data-flight-detail="${escapeHtml(f.id)}">${escapeHtml(f.number)}</button></td>
        <td>${escapeHtml(route ? route.origin + ' → ' + route.dest : '-')}</td>
        <td>${escapeHtml(ac ? ac.tail : '-')}</td>
        <td>${escapeHtml(new Date(f.departure).toLocaleString())}</td>
        <td>${escapeHtml(flightEta(f, route))}</td>
        <td><span class="status ${escapeHtml(f.status)}">${escapeHtml(f.status)}</span><div class="flight-status-control"><select data-flight-status="${escapeHtml(f.id)}" aria-label="Set status for ${escapeHtml(f.number)}">${statusOptions}</select><button data-save-flight-status="${escapeHtml(f.id)}">Update</button></div></td>
        <td class="actions"><button data-edit-flight="${escapeHtml(f.id)}">Edit</button><button data-del-flight="${escapeHtml(f.id)}">Delete</button></td>
      </tr>`;
    }).join('') || '<tr><td class="empty-table" colspan="7">No flights match these filters.</td></tr>';
    body.querySelectorAll('[data-flight-detail]').forEach(button => button.onclick = () => showFlightDetails(button.dataset.flightDetail));
    body.querySelectorAll('[data-edit-flight]').forEach(button => button.onclick = () => openFlightEditor(button.dataset.editFlight));
    body.querySelectorAll('[data-save-flight-status]').forEach(button => button.onclick = () => {
      const flight = state.flights.find(item => item.id === button.dataset.saveFlightStatus);
      const selectedStatus = button.closest('tr').querySelector('[data-flight-status]').value;
      if (!flight) return;
      const route = state.routes.find(item => item.id === flight.route);
      const transition = setFlightStatus(flight, selectedStatus, route, Date.now());
      if (!transition) return;
      logActivity(`Flight ${flight.number} status changed from ${transition.from} to ${transition.to}`);
      saveData();
      renderNotifications();
      renderRows();
    });
    body.querySelectorAll('[data-del-flight]').forEach(button => button.onclick = () => {
      const flight = removeFlight(state, button.dataset.delFlight);
      if (!flight) return;
      logActivity(`Flight ${flight.number} deleted; its bookings were removed and crew unassigned`);
      saveData();
      renderRows();
    });
  };
  search.oninput = renderRows;
  statusFilter.onchange = renderRows;
  renderRows();
  routeSel.innerHTML = '<option value="" selected disabled>Choose a route</option>' + state.routes.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.code)} ${escapeHtml(r.origin)}→${escapeHtml(r.dest)}</option>`).join('');
  populateAircraftOptions(null);

  const addFlightButton = document.getElementById('add-flight');
  const flightCanBeCreated = state.routes.length > 0 && schedulableAircraft.length > 0;
  addFlightButton.disabled = !flightCanBeCreated;
  addFlightButton.title = flightCanBeCreated ? '' : 'Add a route and active aircraft before scheduling a flight.';
  addFlightButton.onclick = () => openFlightEditor();

  const updateFlightValidation = () => {
    const values = Object.fromEntries(new FormData(form));
    const aircraft = state.aircraft.find(item => item.id === values.aircraft);
    const currentFlight = state.flights.find(item => item.id === editingFlightId);
    const canKeepAircraft = currentFlight?.aircraft === aircraft?.id;
    const departure = new Date(values.departure).getTime();
    const arrival = new Date(values.arrival).getTime();
    const conflict = findAircraftConflict(values.aircraft, values.route, values.departure, editingFlightId, values.arrival);
    if (!state.routes.length) {
      validationNote.textContent = 'Add a route before scheduling a flight.';
      validationNote.classList.add('flight-validation-error');
    } else if (!schedulableAircraft.length && !canKeepAircraft) {
      validationNote.textContent = 'Add an active aircraft before scheduling a flight.';
      validationNote.classList.add('flight-validation-error');
    } else if (!values.route || !values.aircraft) {
      validationNote.textContent = 'Choose a route and active aircraft.';
      validationNote.classList.add('flight-validation-error');
    } else if (aircraft && aircraft.status !== 'Active' && !canKeepAircraft) {
      validationNote.textContent = `${aircraft.tail} is ${aircraft.status.toLowerCase()} and cannot be scheduled.`;
      validationNote.classList.add('flight-validation-error');
    } else if (!Number.isFinite(departure) || !Number.isFinite(arrival) || arrival <= departure) {
      validationNote.textContent = 'Arrival time must be later than departure time.';
      validationNote.classList.add('flight-validation-error');
    } else if (conflict) {
      validationNote.textContent = `Aircraft conflict: ${conflict.number} overlaps this departure.`;
      validationNote.classList.add('flight-validation-error');
    } else {
      validationNote.textContent = 'Aircraft and schedule are available.';
      validationNote.classList.remove('flight-validation-error');
    }
  };
  routeSel.onchange = () => {
    if (arrivalInput.dataset.manual !== 'true') updateArrivalEstimate();
    updateFlightValidation();
  };
  departureInput.onchange = () => {
    if (arrivalInput.dataset.manual !== 'true') updateArrivalEstimate();
    updateFlightValidation();
  };
  arrivalInput.oninput = () => {
    arrivalInput.dataset.manual = 'true';
    updateFlightValidation();
  };
  aircraftSel.onchange = updateFlightValidation;
  statusInput.onchange = updateFlightValidation;

  function openFlightEditor(flightId = null) {
    const flight = flightId ? state.flights.find(item => item.id === flightId) : null;
    if (flightId && !flight) return;
    editingFlightId = flight?.id || null;
    form.reset();
    populateAircraftOptions(flight);
    dialogTitle.textContent = flight ? `Edit Flight ${flight.number}` : 'Add Flight';
    saveButton.textContent = flight ? 'Save Changes' : 'Save Flight';
    saveButton.disabled = flight ? !flight.route || !flight.aircraft : !flightCanBeCreated;
    if (flight) {
      form.elements.number.value = flight.number;
      routeSel.value = flight.route || '';
      aircraftSel.value = flight.aircraft || '';
      departureInput.value = dateTimeLocalValue(flight.departure);
      arrivalInput.value = dateTimeLocalValue(getFlightArrivalTime(flight, state.routes.find(item => item.id === flight.route)));
      arrivalInput.dataset.manual = flight.arrival ? 'true' : 'false';
      statusInput.value = flight.status;
    } else {
      arrivalInput.dataset.manual = 'false';
    }
    updateFlightValidation();
    document.getElementById('flight-dialog').showModal();
  }

  form.onsubmit = (e) => {
    const v = Object.fromEntries(new FormData(form));
    if (isCancelSubmission(e)) return;
    const route = state.routes.find(item => item.id === v.route);
    const aircraft = state.aircraft.find(item => item.id === v.aircraft);
    const existing = state.flights.find(item => item.id === editingFlightId);
    const canKeepAircraft = existing?.aircraft === aircraft?.id;
    const departure = new Date(v.departure).getTime();
    const arrival = new Date(v.arrival).getTime();
    const conflict = findAircraftConflict(v.aircraft, v.route, v.departure, editingFlightId, v.arrival);
    if (!route || !aircraft || (aircraft.status !== 'Active' && !canKeepAircraft) ||
      !Number.isFinite(departure) || !Number.isFinite(arrival) || arrival <= departure || conflict) {
      e.preventDefault();
      updateFlightValidation();
      return;
    }

    let flight = existing;
    if (!flight) {
      flight = { id: uid(), status: 'Scheduled' };
      state.flights.push(flight);
    }
    Object.assign(flight, {
      number: v.number,
      route: v.route,
      aircraft: v.aircraft,
      departure: new Date(v.departure).toISOString(),
      arrival: new Date(v.arrival).toISOString()
    });
    const transition = setFlightStatus(flight, v.status, route, Date.now());
    if (!existing && v.status === 'Scheduled') {
      logActivity(`Flight ${v.number} scheduled`);
    } else if (transition) {
      logActivity(`Flight ${v.number} status changed from ${transition.from} to ${transition.to}`);
    } else if (existing) {
      logActivity(`Flight ${v.number} details updated`);
    }
    saveData();
    renderFlights();
  };
}

function aircraftMetrics(aircraft) {
  const scheduledFlights = state.flights.filter(flight => flight.status !== 'Cancelled');
  const assignedFlights = scheduledFlights.filter(flight => flight.aircraft === aircraft.id).length;
  const utilization = scheduledFlights.length ? Math.round((assignedFlights / scheduledFlights.length) * 100) : 0;
  return { assignedFlights, utilization, ...getAircraftServiceInfo(aircraft) };
}

function renderAircraft() {
  const body = document.getElementById('aircraft-body');
  body.innerHTML = state.aircraft.map(a => {
    const metrics = aircraftMetrics(a);
    const serviceNote = a.status === 'Maintenance'
      ? `Maintenance in progress · ${metrics.hoursSinceService.toLocaleString()} hours since service`
      : a.status === 'Grounded'
        ? 'Grounded · not available for flights'
        : metrics.serviceDue
          ? `Service due · ${metrics.hoursSinceService.toLocaleString()} hours since service`
          : `${metrics.hoursUntilService.toLocaleString()} hours until service`;
    const serviceClass = a.status === 'Active' && !metrics.serviceDue ? 'current' : 'attention';
    const statusOptions = ['Active', 'Maintenance', 'Grounded']
      .map(status => `<option ${status === a.status ? 'selected' : ''}>${status}</option>`).join('');
    const canCompleteService = a.status === 'Maintenance' || (a.status === 'Active' && metrics.serviceDue);
    return `<tr>
    <td>${escapeHtml(a.tail)}</td><td>${escapeHtml(a.model)}</td><td><span class="aircraft-type">${escapeHtml(a.aircraftType)}</span></td><td>${escapeHtml(a.capacity)}</td>
    <td><span class="status ${escapeHtml(a.status)}">${escapeHtml(a.status)}</span></td>
    <td>${Number(a.hours).toLocaleString()}<small class="aircraft-service-hours">${metrics.hoursSinceService.toLocaleString()} / ${AIRCRAFT_SERVICE_INTERVAL_HOURS.toLocaleString()} since service</small></td>
    <td><div class="utilization"><div class="utilization-label"><span>${metrics.utilization}%</span><small>${metrics.assignedFlights} flight${metrics.assignedFlights === 1 ? '' : 's'}</small></div><i class="utilization-track"><b style="width: ${metrics.utilization}%"></b></i><em class="maintenance-note ${serviceClass}">${escapeHtml(serviceNote)}</em></div></td>
    <td class="actions"><div class="aircraft-actions"><select data-aircraft-status="${escapeHtml(a.id)}" aria-label="Set status for ${escapeHtml(a.tail)}">${statusOptions}</select><button data-save-aircraft-status="${escapeHtml(a.id)}">Update</button>${canCompleteService ? `<button data-complete-aircraft-service="${escapeHtml(a.id)}">Complete service</button>` : ''}<button data-edit-aircraft="${escapeHtml(a.id)}">Edit</button><button data-del="${escapeHtml(a.id)}">Delete</button></div></td>
  </tr>`;
  }).join('');
  body.querySelectorAll('[data-save-aircraft-status]').forEach(button => button.onclick = () => {
    const aircraft = state.aircraft.find(item => item.id === button.dataset.saveAircraftStatus);
    const selectedStatus = button.closest('tr').querySelector('[data-aircraft-status]').value;
    if (!aircraft) return;
    const transition = setAircraftStatus(aircraft, selectedStatus);
    if (!transition) return;
    logActivity(transition.to === 'Active'
      ? `Aircraft ${aircraft.tail} returned to service at ${Number(aircraft.hours).toLocaleString()} flight hours`
      : `Aircraft ${aircraft.tail} status changed from ${transition.from} to ${transition.to}`);
    saveData();
    renderAircraft();
  });
  body.querySelectorAll('[data-complete-aircraft-service]').forEach(button => button.onclick = () => {
    const aircraft = state.aircraft.find(item => item.id === button.dataset.completeAircraftService);
    if (!aircraft) return;
    const transition = completeAircraftService(aircraft);
    logActivity(transition.from === 'Maintenance'
      ? `Aircraft ${aircraft.tail} maintenance completed; returned to service at ${Number(aircraft.hours).toLocaleString()} flight hours`
      : `Aircraft ${aircraft.tail} service recorded at ${Number(aircraft.hours).toLocaleString()} flight hours`);
    saveData();
    renderAircraft();
  });
  body.querySelectorAll('[data-del]').forEach(button => button.onclick = () => {
    const aircraft = removeAircraft(state, button.dataset.del);
    if (!aircraft) return;
    logActivity(`Aircraft ${aircraft.tail} deleted; assigned flights are now unassigned`);
    saveData();
    renderAircraft();
  });
  const form = document.getElementById('aircraft-form');
  const aircraftType = form.elements.aircraftType;
  const commercialConfig = document.getElementById('aircraft-commercial-config');
  const privateConfig = document.getElementById('aircraft-private-config');
  const capacityOutput = document.getElementById('aircraft-total-capacity');
  const configNote = document.getElementById('aircraft-config-note');
  const defaultConfigNote = configNote.textContent;
  const dialogTitle = document.getElementById('aircraft-dialog-title');
  let editingAircraftId = null;
  const updateCapacityPreview = () => {
    const formData = new FormData(form);
    const names = aircraftType.value === 'Private'
      ? ['privateSeats']
      : ['economySeats', 'businessSeats', 'firstSeats'];
    const total = names.reduce((sum, name) => sum + (Number(formData.get(name)) || 0), 0);
    capacityOutput.textContent = total.toLocaleString();
  };
  const updateAircraftTypeFields = () => {
    const isPrivate = aircraftType.value === 'Private';
    commercialConfig.disabled = isPrivate;
    commercialConfig.hidden = isPrivate;
    privateConfig.disabled = !isPrivate;
    privateConfig.hidden = !isPrivate;
    updateCapacityPreview();
  };
  const openAircraftEditor = aircraftId => {
    const aircraft = aircraftId ? state.aircraft.find(item => item.id === aircraftId) : null;
    if (aircraftId && !aircraft) return;
    editingAircraftId = aircraft?.id || null;
    form.reset();
    configNote.textContent = defaultConfigNote;
    configNote.classList.remove('aircraft-config-error');
    dialogTitle.textContent = aircraft ? `Edit ${aircraft.tail}` : 'Add Aircraft';
    if (aircraft) {
      form.elements.tail.value = aircraft.tail;
      form.elements.model.value = aircraft.model;
      form.elements.aircraftType.value = aircraft.aircraftType;
      form.elements.status.value = aircraft.status;
      form.elements.hours.value = aircraft.hours;
      const commercialDefaults = createDefaultSeatConfiguration(aircraft.capacity, 'Commercial');
      const privateDefaults = createDefaultSeatConfiguration(aircraft.capacity, 'Private');
      COMMERCIAL_CABIN_CLASSES.forEach(cabinClass => {
        const key = cabinClass.toLowerCase();
        const cabin = aircraft.seatConfiguration[cabinClass] || commercialDefaults[cabinClass];
        form.elements[`${key}Seats`].value = cabin.seats;
        form.elements[`${key}Price`].value = cabin.price;
      });
      const privateCabin = aircraft.seatConfiguration[PRIVATE_CABIN_CLASS] || privateDefaults[PRIVATE_CABIN_CLASS];
      form.elements.privateSeats.value = privateCabin.seats;
      form.elements.privatePrice.value = privateCabin.price;
      form.elements.charterPrice.value = aircraft.charterPrice || 12000;
    }
    updateAircraftTypeFields();
    document.getElementById('aircraft-dialog').showModal();
  };
  aircraftType.onchange = updateAircraftTypeFields;
  form.querySelectorAll('input').forEach(input => input.addEventListener('input', updateCapacityPreview));
  body.querySelectorAll('[data-edit-aircraft]').forEach(button => button.onclick = () => openAircraftEditor(button.dataset.editAircraft));
  document.getElementById('add-aircraft').onclick = () => openAircraftEditor();
  form.onsubmit = (e) => {
    const v = Object.fromEntries(new FormData(form));
    if (isCancelSubmission(e)) return;
    const seatConfiguration = v.aircraftType === 'Private'
      ? { [PRIVATE_CABIN_CLASS]: { seats: Number(v.privateSeats), price: Number(v.privatePrice) } }
      : Object.fromEntries(COMMERCIAL_CABIN_CLASSES.map(cabinClass => {
        const key = cabinClass.toLowerCase();
        return [cabinClass, { seats: Number(v[`${key}Seats`]), price: Number(v[`${key}Price`]) }];
      }));
    const charterPrice = v.aircraftType === 'Private' ? Number(v.charterPrice) : 0;
    const validationError = validateAircraftConfiguration(v.aircraftType, seatConfiguration, charterPrice);
    if (validationError) {
      e.preventDefault();
      configNote.textContent = validationError;
      configNote.classList.add('aircraft-config-error');
      return;
    }
    const aircraft = state.aircraft.find(item => item.id === editingAircraftId);
    const conflictingFlight = aircraft && getAircraftBookingConflict(aircraft.id, v.aircraftType, seatConfiguration, state.flights, state.bookings);
    if (conflictingFlight) {
      e.preventDefault();
      configNote.textContent = `Cannot change this configuration: flight ${conflictingFlight.number} has bookings that depend on the current aircraft type or seat capacity.`;
      configNote.classList.add('aircraft-config-error');
      return;
    }
    const updatedAircraft = {
      ...(aircraft || {}),
      id: aircraft?.id || uid(),
      tail: v.tail.trim(),
      model: v.model.trim(),
      aircraftType: v.aircraftType,
      seatConfiguration,
      charterPrice,
      capacity: getAircraftCapacity(seatConfiguration),
      status: v.status,
      hours: Number(v.hours)
    };
    if (aircraft) {
      Object.assign(aircraft, updatedAircraft);
      logActivity(`Aircraft ${v.tail} configuration updated`);
    } else {
      state.aircraft.push(updatedAircraft);
      logActivity(`Aircraft ${v.tail} added`);
    }
    saveData();
    renderAircraft();
  };
}

function renderCrew() {
  const body = document.getElementById('crew-body');
  let editingCrewId = null;
  body.innerHTML = state.crew.map(c => `<tr>
    <td>${escapeHtml(c.name)}</td><td>${escapeHtml(c.role)}</td>
    <td><span class="status ${escapeHtml(c.status.replace(' ', ''))}">${escapeHtml(c.status)}</span></td>
    <td>${Number(c.hours).toLocaleString()}</td>
    <td>${c.flight ? escapeHtml(state.flights.find(flight => flight.id === c.flight)?.number || 'Unknown flight') : '<span class="unassigned">Unassigned</span>'}</td>
    <td class="actions"><button data-edit-crew="${escapeHtml(c.id)}">Edit</button><button data-assign="${escapeHtml(c.id)}">Assign</button><button data-del="${escapeHtml(c.id)}">Delete</button></td>
  </tr>`).join('');
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { state.crew = state.crew.filter(x => x.id !== b.dataset.del); saveData(); renderCrew(); });
  body.querySelectorAll('[data-assign]').forEach(button => button.onclick = () => openCrewAssignment(button.dataset.assign));
  const form = document.getElementById('crew-form');
  const dialogTitle = document.getElementById('crew-dialog-title');
  const saveButton = document.getElementById('crew-save');
  const crewValidationNote = document.getElementById('crew-validation-note');
  const openCrewEditor = crewId => {
    const crew = crewId ? state.crew.find(item => item.id === crewId) : null;
    if (crewId && !crew) return;
    editingCrewId = crew?.id || null;
    form.reset();
    crewValidationNote.textContent = '';
    crewValidationNote.classList.remove('assignment-conflict');
    dialogTitle.textContent = crew ? `Edit ${crew.name}` : 'Add Crew Member';
    saveButton.textContent = crew ? 'Save Changes' : 'Add Crew Member';
    if (crew) {
      form.elements.name.value = crew.name;
      form.elements.role.value = crew.role;
      form.elements.status.value = crew.status;
      form.elements.hours.value = crew.hours;
    }
    document.getElementById('crew-dialog').showModal();
  };
  body.querySelectorAll('[data-edit-crew]').forEach(button => button.onclick = () => openCrewEditor(button.dataset.editCrew));
  document.getElementById('add-crew').onclick = () => openCrewEditor();
  form.onsubmit = (e) => {
    const v = Object.fromEntries(new FormData(form));
    if (isCancelSubmission(e)) return;
    const crew = state.crew.find(item => item.id === editingCrewId);
    if (crew && v.status === 'Off Duty' && crew.flight) {
      e.preventDefault();
      crewValidationNote.textContent = 'Unassign this crew member before changing their status to Off Duty.';
      crewValidationNote.classList.add('assignment-conflict');
      return;
    }
    if (crew) {
      Object.assign(crew, { name: v.name, role: v.role, status: v.status, hours: Number(v.hours) });
      logActivity(`Crew member ${v.name} updated`);
    } else {
      state.crew.push({ id: uid(), name: v.name, role: v.role, status: v.status, hours: Number(v.hours) });
      logActivity('Crew member ' + v.name + ' added');
    }
    saveData();
    renderCrew();
  };
  const assignmentForm = document.getElementById('crew-assignment-form');
  const assignmentNote = document.getElementById('assignment-note');
  const updateAssignmentNote = () => {
    const values = Object.fromEntries(new FormData(assignmentForm));
    const crew = state.crew.find(member => member.id === values.crew);
    const conflict = findCrewConflict(values.crew, values.flight);
    const assignmentError = getCrewAssignmentError(crew, values.flight);
    assignmentNote.textContent = assignmentError || (conflict ? `Conflict: ${conflict.number} overlaps this flight.` : 'No schedule conflicts detected.');
    assignmentNote.classList.toggle('assignment-conflict', Boolean(conflict || assignmentError));
  };
  assignmentForm.onsubmit = event => {
    if (isCancelSubmission(event)) return;
    const values = Object.fromEntries(new FormData(assignmentForm));
    const crew = state.crew.find(member => member.id === values.crew);
    if (!crew) return;
    const assignmentError = getCrewAssignmentError(crew, values.flight);
    if (assignmentError) {
      event.preventDefault();
      assignmentNote.textContent = assignmentError;
      assignmentNote.classList.add('assignment-conflict');
      return;
    }
    const conflict = findCrewConflict(values.crew, values.flight);
    if (conflict) {
      event.preventDefault();
      assignmentNote.textContent = `Cannot assign: ${conflict.number} overlaps this flight.`;
      assignmentNote.classList.add('assignment-conflict');
      return;
    }
    crew.flight = values.flight || null;
    logActivity(`${crew.name} assigned to ${values.flight ? state.flights.find(flight => flight.id === values.flight)?.number : 'roster'}`);
    saveData();
    renderCrew();
  };
  assignmentForm.querySelector('#assignment-crew').onchange = updateAssignmentNote;
  assignmentForm.querySelector('#assignment-flight').onchange = updateAssignmentNote;
}

function flightWindow(flight) {
  const route = state.routes.find(item => item.id === flight.route);
  const start = new Date(flight.departure).getTime();
  if (!route || !Number.isFinite(start)) return null;
  const end = getFlightArrivalTime(flight, route);
  return Number.isFinite(end) && end > start ? { start, end } : null;
}

function findCrewConflict(crewId, flightId) {
  if (!flightId) return null;
  const target = state.flights.find(flight => flight.id === flightId);
  const targetWindow = target && flightWindow(target);
  if (!targetWindow) return null;
  const crew = state.crew.find(member => member.id === crewId);
  const assignedFlight = crew && state.flights.find(flight => flight.id === crew.flight && flight.id !== flightId);
  const assignedWindow = assignedFlight && flightWindow(assignedFlight);
  if (!assignedFlight || !assignedWindow) return null;
  return targetWindow.start < assignedWindow.end && targetWindow.end > assignedWindow.start ? assignedFlight : null;
}

function findAircraftConflict(aircraftId, routeId, departure, excludeFlightId = null, arrival = null) {
  const targetWindow = flightWindow({ route: routeId, departure, arrival });
  if (!targetWindow) return null;
  return state.flights.find(flight => flight.id !== excludeFlightId && flight.aircraft === aircraftId && flight.status !== 'Cancelled' && (() => {
    const existingWindow = flightWindow(flight);
    return existingWindow && targetWindow.start < existingWindow.end && targetWindow.end > existingWindow.start;
  })()) || null;
}

function openCrewAssignment(crewId) {
  const crewSelect = document.getElementById('assignment-crew');
  const flightSelect = document.getElementById('assignment-flight');
  crewSelect.innerHTML = state.crew.map(crew => `<option value="${escapeHtml(crew.id)}" ${crew.id === crewId ? 'selected' : ''}>${escapeHtml(crew.name)} · ${escapeHtml(crew.role)}</option>`).join('');
  flightSelect.innerHTML = '<option value="">Unassigned</option>' + state.flights.filter(flight => !['Cancelled', 'Arrived'].includes(flight.status)).map(flight => `<option value="${escapeHtml(flight.id)}">${escapeHtml(flight.number)} · ${escapeHtml(flight.status)}</option>`).join('');
  const crew = state.crew.find(item => item.id === crewId);
  flightSelect.value = crew?.flight || '';
  const assignmentNote = document.getElementById('assignment-note');
  const conflict = findCrewConflict(crewId, flightSelect.value);
  const assignmentError = getCrewAssignmentError(crew, flightSelect.value);
  assignmentNote.textContent = assignmentError || (conflict ? `Conflict: ${conflict.number} overlaps this flight.` : 'No schedule conflicts detected.');
  assignmentNote.classList.toggle('assignment-conflict', Boolean(conflict || assignmentError));
  document.getElementById('crew-assignment-dialog').showModal();
}

function renderRoutes() {
  const body = document.getElementById('routes-body');
  let editingRouteId = null;
  body.innerHTML = state.routes.map(r => {
    const metrics = getRouteAnalytics(r.id, state.flights, state.aircraft, state.bookings);
    return `<tr>
    <td><strong class="route-code">${escapeHtml(r.code)}</strong></td><td>${escapeHtml(r.origin)}</td><td>${escapeHtml(r.dest)}</td><td>${Number(r.distance).toLocaleString()}</td>
    <td><span class="route-metric">${metrics.flights}</span></td><td><span class="route-metric">${metrics.bookings}</span></td><td><span class="route-load">${metrics.loadFactor}%</span></td><td><span class="route-revenue">${money(metrics.revenue)}</span></td><td><span class="route-forecast">${metrics.forecast ? money(Math.round(metrics.forecast)) : '—'}</span></td>
    <td class="actions"><button data-edit-route="${escapeHtml(r.id)}">Edit</button><button data-del="${escapeHtml(r.id)}">Delete</button></td>
  </tr>`;
  }).join('');
  body.querySelectorAll('[data-del]').forEach(button => button.onclick = () => {
    const route = removeRoute(state, button.dataset.del);
    if (!route) return;
    logActivity(`Route ${route.code} deleted; related flights are now unassigned`);
    saveData();
    renderRoutes();
  });
  const form = document.getElementById('route-form');
  const dialogTitle = document.getElementById('route-dialog-title');
  const saveButton = document.getElementById('route-save');
  const openRouteEditor = routeId => {
    const route = routeId ? state.routes.find(item => item.id === routeId) : null;
    if (routeId && !route) return;
    editingRouteId = route?.id || null;
    form.reset();
    dialogTitle.textContent = route ? `Edit Route ${route.code}` : 'Add Route';
    saveButton.textContent = route ? 'Save Changes' : 'Add Route';
    if (route) {
      form.elements.code.value = route.code;
      form.elements.origin.value = route.origin;
      form.elements.dest.value = route.dest;
      form.elements.distance.value = route.distance;
    }
    document.getElementById('route-dialog').showModal();
  };
  body.querySelectorAll('[data-edit-route]').forEach(button => button.onclick = () => openRouteEditor(button.dataset.editRoute));
  document.getElementById('add-route').onclick = () => openRouteEditor();
  form.onsubmit = (e) => {
    const v = Object.fromEntries(new FormData(form));
    if (isCancelSubmission(e)) return;
    const route = state.routes.find(item => item.id === editingRouteId);
    if (route) {
      const existingArrivals = new Map(state.flights
        .filter(flight => flight.route === route.id && !flight.arrival)
        .map(flight => [flight.id, getFlightArrivalTime(flight, route)]));
      Object.assign(route, { code: v.code, origin: v.origin, dest: v.dest, distance: Number(v.distance) });
      existingArrivals.forEach((arrival, flightId) => {
        const flight = state.flights.find(item => item.id === flightId);
        if (flight && Number.isFinite(arrival)) flight.arrival = new Date(arrival).toISOString();
      });
      logActivity(`Route ${v.code} updated; linked flights and existing arrival times were preserved`);
    } else {
      state.routes.push({ id: uid(), code: v.code, origin: v.origin, dest: v.dest, distance: Number(v.distance) });
      logActivity('Route ' + v.code + ' added');
    }
    saveData();
    renderRoutes();
  };
}

function renderBookings() {
  const body = document.getElementById('bookings-body');
  const capacitySummary = document.getElementById('booking-capacity-summary');
  const form = document.getElementById('booking-form');
  const flightSel = document.getElementById('booking-flight');
  const capacityNote = document.getElementById('booking-capacity-note');
  const dialogTitle = document.getElementById('booking-dialog-title');
  const saveButton = document.getElementById('booking-save');
  const bookingTypeField = document.getElementById('booking-type-field');
  const bookingTypeSelect = document.getElementById('booking-type');
  const bookingSeatField = document.getElementById('booking-seat-field');
  const bookingSeatInput = document.getElementById('booking-seat');
  const bookingSeatDisplay = document.getElementById('booking-seat-display');
  const bookingSeatCount = document.getElementById('booking-seat-count');
  const bookingClassField = document.getElementById('booking-class-field');
  const bookingClassSelect = document.getElementById('booking-class');
  const bookingPriceInput = document.getElementById('booking-price');
  const bookingPriceNote = document.getElementById('booking-price-note');
  const seatMapPanel = document.getElementById('seat-map-panel');
  const seatMapTitle = document.getElementById('seat-map-title');
  const seatMapAvailability = document.getElementById('seat-map-availability');
  const seatMapViewHint = document.getElementById('seat-map-view-hint');
  const seatMap2dButton = document.getElementById('seat-map-2d');
  const seatMap3dButton = document.getElementById('seat-map-3d');
  const seatMapResetButton = document.getElementById('seat-map-reset-view');
  const seatMapShell = document.getElementById('seat-map-shell');
  const seatMapScene = document.getElementById('seat-map-scene');
  const seatMapGrid = document.getElementById('seat-map');
  const bookableFlights = getBookableFlights(state.flights, state.aircraft, state.bookings);
  let editingBookingId = null;
  let seatMapContext = null;
  let seatMap3dEnabled = true;
  let seatMapDrag = null;
  const seatMapCamera = { pitch: 38, yaw: 0, zoom: 0.96 };
  const applySeatMapCamera = () => {
    seatMapScene.style.setProperty('--seat-map-pitch', `${seatMapCamera.pitch}deg`);
    seatMapScene.style.setProperty('--seat-map-yaw', `${seatMapCamera.yaw}deg`);
    seatMapScene.style.setProperty('--seat-map-zoom', seatMapCamera.zoom);
  };
  const setSeatMapView = enabled => {
    seatMap3dEnabled = enabled;
    seatMapShell.classList.toggle('is-3d', enabled);
    seatMap2dButton.setAttribute('aria-pressed', String(!enabled));
    seatMap3dButton.setAttribute('aria-pressed', String(enabled));
    seatMapViewHint.hidden = !enabled;
    seatMapResetButton.hidden = !enabled;
    if (!enabled) {
      seatMapCamera.pitch = 38;
      seatMapCamera.yaw = 0;
      seatMapCamera.zoom = 0.96;
      applySeatMapCamera();
    }
  };
  const getSeatButtonAtPoint = (x, y) => {
    let nearestSeat = null;
    let nearestDistance = Infinity;
    seatMapGrid.querySelectorAll('button[data-seat-id]').forEach(candidate => {
      const bounds = candidate.getBoundingClientRect();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return;
      const distance = Math.hypot(
        x - (bounds.left + bounds.width / 2),
        y - (bounds.top + bounds.height / 2)
      );
      if (distance < nearestDistance) {
        nearestSeat = candidate;
        nearestDistance = distance;
      }
    });
    return nearestSeat;
  };
  const resetSeatMapCamera = () => {
    seatMapCamera.pitch = 38;
    seatMapCamera.yaw = 0;
    seatMapCamera.zoom = 0.96;
    applySeatMapCamera();
  };
  seatMap2dButton.onclick = () => setSeatMapView(false);
  seatMap3dButton.onclick = () => setSeatMapView(true);
  seatMapResetButton.onclick = resetSeatMapCamera;
  seatMapShell.addEventListener('pointerdown', event => {
    if (!seatMap3dEnabled || event.button !== 0 ||
      event.target.closest('button[data-seat-id]') ||
      getSeatButtonAtPoint(event.clientX, event.clientY)) return;
    seatMapDrag = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      pitch: seatMapCamera.pitch,
      yaw: seatMapCamera.yaw
    };
    seatMapShell.setPointerCapture(event.pointerId);
  });
  seatMapShell.addEventListener('pointermove', event => {
    if (!seatMapDrag || seatMapDrag.pointerId !== event.pointerId) return;
    seatMapCamera.pitch = Math.max(24, Math.min(66, seatMapDrag.pitch + (event.clientY - seatMapDrag.y) * 0.28));
    seatMapCamera.yaw = seatMapDrag.yaw + (event.clientX - seatMapDrag.x) * 0.34;
    applySeatMapCamera();
  });
  const endSeatMapDrag = event => {
    if (!seatMapDrag || seatMapDrag.pointerId !== event.pointerId) return;
    seatMapDrag = null;
    if (seatMapShell.hasPointerCapture(event.pointerId)) seatMapShell.releasePointerCapture(event.pointerId);
  };
  seatMapShell.addEventListener('pointerup', endSeatMapDrag);
  seatMapShell.addEventListener('pointercancel', endSeatMapDrag);
  seatMapShell.addEventListener('wheel', event => {
    if (!seatMap3dEnabled) return;
    event.preventDefault();
    seatMapCamera.zoom = Math.max(0.7, Math.min(1.3, seatMapCamera.zoom - event.deltaY * 0.0007));
    applySeatMapCamera();
  }, { passive: false });
  applySeatMapCamera();
  setSeatMapView(true);
  const renderFlightOptions = booking => {
    const options = bookableFlights.map(flight => `<option value="${escapeHtml(flight.id)}">${escapeHtml(flight.number)}</option>`);
    const currentFlight = booking && state.flights.find(flight => flight.id === booking.flight);
    if (currentFlight && !bookableFlights.some(flight => flight.id === currentFlight.id)) {
      options.push(`<option value="${escapeHtml(currentFlight.id)}">${escapeHtml(currentFlight.number)} · existing booking</option>`);
    }
    flightSel.innerHTML = options.length
      ? '<option value="" selected disabled>Choose a flight</option>' + options.join('')
      : '<option value="" selected disabled>No flights with available aircraft</option>';
  };
  body.innerHTML = state.bookings.map(b => {
    const f = state.flights.find(x => x.id === b.flight);
    const isCharter = b.bookingType === 'Charter';
    return `<tr>
      <td>${escapeHtml(b.passenger)}</td><td>${escapeHtml(f ? f.number : '-')}</td><td>${isCharter ? 'Whole aircraft' : escapeHtml(getSeatDisplayLabel(b.seat))}</td><td>${isCharter ? 'Charter' : escapeHtml(b.cls)}</td><td>${money(b.price)}</td>
      <td class="actions"><button data-edit-booking="${escapeHtml(b.id)}">Edit</button><button data-del="${escapeHtml(b.id)}">Delete</button></td>
    </tr>`;
  }).join('');
  capacitySummary.innerHTML = bookableFlights.map(flight => {
    const aircraft = state.aircraft.find(item => item.id === flight.aircraft);
    const booked = state.bookings
      .filter(booking => booking.flight === flight.id && booking.bookingType !== 'Charter')
      .reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
    const capacity = aircraft?.capacity || 0;
    const loadFactor = capacity ? Math.min(100, Math.round((booked / capacity) * 100)) : 0;
    return `<div class="booking-capacity-card"><div><strong>${escapeHtml(flight.number)}</strong><span>${booked} / ${capacity || '—'} seats</span></div><i><b style="width: ${loadFactor}%"></b></i><small>${loadFactor}% load</small></div>`;
  }).join('') || '<div class="booking-capacity-empty">No active flights available.</div>';
  body.querySelectorAll('[data-del]').forEach(button => button.onclick = () => {
    const booking = state.bookings.find(item => item.id === button.dataset.del);
    if (!booking) return;
    state.bookings = state.bookings.filter(item => item.id !== booking.id);
    logActivity(`Booking for ${booking.passenger} deleted`);
    saveData();
    renderBookings();
  });
  const updateCapacityNote = () => {
    const flight = state.flights.find(item => item.id === flightSel.value);
    const aircraft = flight && state.aircraft.find(item => item.id === flight.aircraft);
    const otherBookings = state.bookings.filter(booking => booking.flight === flight?.id && booking.id !== editingBookingId);
    const seatBookings = otherBookings.filter(booking => booking.bookingType !== 'Charter');
    const bookedInClass = seatBookings
      .filter(booking => booking.cls === bookingClassSelect.value)
      .reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
    const classCapacity = Number(aircraft?.seatConfiguration?.[bookingClassSelect.value]?.seats || 0);
    const bookedOverall = seatBookings.reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
    const remaining = aircraft ? Math.max(0, aircraft.capacity - bookedOverall) : 0;
    const isCharter = bookingTypeSelect.value === 'Charter';
    capacityNote.textContent = !aircraft
      ? 'Aircraft capacity unavailable'
      : aircraft.status !== 'Active'
        ? `Aircraft is ${aircraft.status.toLowerCase()}; new bookings are unavailable`
        : isCharter
          ? otherBookings.length
            ? 'A whole-aircraft charter requires an otherwise empty flight.'
            : `Exclusive whole-aircraft charter · ${money(aircraft.charterPrice)}`
          : otherBookings.some(booking => booking.bookingType === 'Charter')
            ? 'This flight is already reserved as a whole-aircraft charter.'
            : `${remaining} seats remaining overall · ${Math.max(0, classCapacity - bookedInClass)} ${bookingClassSelect.value} seats remaining`;
    capacityNote.classList.toggle('capacity-full', Boolean(aircraft && (
      aircraft.status !== 'Active' ||
      (isCharter && otherBookings.length > 0) ||
      (!isCharter && (remaining === 0 || classCapacity <= bookedInClass || otherBookings.some(booking => booking.bookingType === 'Charter')))
    )));
  };
  const updateBookingFields = () => {
    const flight = state.flights.find(item => item.id === flightSel.value);
    const aircraft = flight && state.aircraft.find(item => item.id === flight.aircraft);
    const preferredClass = bookingClassSelect.value;
    const isPrivate = aircraft?.aircraftType === 'Private';
    bookingTypeField.hidden = !isPrivate;
    if (!isPrivate) bookingTypeSelect.value = 'Seat';
    const isCharter = isPrivate && bookingTypeSelect.value === 'Charter';
    const cabinClasses = isPrivate ? [PRIVATE_CABIN_CLASS] : COMMERCIAL_CABIN_CLASSES;
    const availableClasses = aircraft
      ? cabinClasses.filter(cabinClass => Number(aircraft.seatConfiguration?.[cabinClass]?.seats) > 0)
      : [];
    bookingClassSelect.innerHTML = availableClasses.length
      ? availableClasses.map(cabinClass => `<option value="${escapeHtml(cabinClass)}">${escapeHtml(cabinClass)}</option>`).join('')
      : '<option value="">No seats configured</option>';
    bookingClassSelect.value = availableClasses.includes(preferredClass) ? preferredClass : (availableClasses[0] || '');
    if (isCharter) bookingClassSelect.value = PRIVATE_CABIN_CLASS;
    bookingClassSelect.disabled = isCharter || availableClasses.length === 0;
    bookingClassField.hidden = isCharter;
    bookingSeatField.hidden = isCharter;
    bookingSeatInput.disabled = isCharter;
    bookingSeatDisplay.disabled = isCharter;
    bookingSeatDisplay.required = !isCharter;
    bookingSeatCount.hidden = isCharter;
    const bookingType = isCharter ? 'Charter' : 'Seat';
    const context = `${flight?.id || ''}|${bookingClassSelect.value}|${bookingType}`;
    if (seatMapContext && seatMapContext !== context) {
      bookingSeatInput.value = '';
      bookingSeatDisplay.value = '';
    }
    seatMapContext = context;
    if (isCharter) {
      bookingSeatInput.value = '';
      bookingSeatDisplay.value = '';
    } else {
      bookingSeatDisplay.value = getSeatDisplayLabel(bookingSeatInput.value);
    }
    const selectedSeatCount = getSeatIds(bookingSeatInput.value).length;
    bookingSeatCount.textContent = selectedSeatCount
      ? `${selectedSeatCount} seat${selectedSeatCount === 1 ? '' : 's'} selected · Click a selected seat to remove it.`
      : 'Choose one or more seats from the cabin map.';
    const existing = state.bookings.find(item => item.id === editingBookingId);
    const keepsHistoricalPrice = existing &&
      existing.flight === flight?.id &&
      (existing.bookingType || 'Seat') === bookingType &&
      existing.cls === bookingClassSelect.value &&
      Number.isFinite(Number(existing.price));
    const configuredPrice = getConfiguredBookingPrice(aircraft, bookingType, bookingClassSelect.value);
    const price = keepsHistoricalPrice
      ? isCharter
        ? Number(existing.price)
        : selectedSeatCount
          ? selectedSeatCount === getBookingSeatCount(existing)
            ? Number(existing.price)
            : Number(existing.price) / getBookingSeatCount(existing) * selectedSeatCount
          : null
      : isCharter
        ? configuredPrice
        : configuredPrice != null && selectedSeatCount
          ? configuredPrice * selectedSeatCount
          : null;
    bookingPriceInput.value = price == null ? '' : price.toFixed(2);
    bookingPriceNote.textContent = keepsHistoricalPrice
      ? isCharter
        ? 'Stored charter price; it is retained unless the flight or booking type changes.'
        : 'Stored per-seat fare is retained; total adjusts with the selected seat count.'
      : isCharter
        ? "Calculated from the aircraft's whole-aircraft charter price."
        : price == null
          ? configuredPrice == null
            ? 'No fare is configured for this cabin.'
            : 'Select one or more seats to calculate the total fare.'
          : `${money(configuredPrice)} per seat × ${selectedSeatCount} seat${selectedSeatCount === 1 ? '' : 's'}.`;
    const cabinSeats = Number(aircraft?.seatConfiguration?.[bookingClassSelect.value]?.seats || 0);
    const canShowSeatMap = !isCharter && Boolean(flight && aircraft && cabinSeats > 0);
    seatMapPanel.hidden = !canShowSeatMap;
    if (canShowSeatMap) renderSeatMap(flight, aircraft, bookingClassSelect.value, cabinSeats);
  };
  const renderSeatMap = (flight, aircraft, cabinClass, seatCount) => {
    const flightBookings = state.bookings.filter(booking => booking.flight === flight.id);
    const seats = getSeatMapSeats(seatCount, cabinClass, aircraft.aircraftType, flightBookings, editingBookingId, bookingSeatInput.value);
    const rows = new Map();
    seats.forEach(seat => {
      if (!rows.has(seat.row)) rows.set(seat.row, []);
      rows.get(seat.row).push(seat);
    });
    const aisleLetter = aircraft.aircraftType === 'Private' ? 'C' : 'D';
    seatMapTitle.textContent = `${cabinClass} cabin · ${seatCount} seats`;
    seatMapAvailability.textContent = `${seats.filter(seat => !seat.occupied).length} available · ${seats.filter(seat => seat.occupied).length} booked`;
    seatMapGrid.innerHTML = [...rows.entries()].map(([row, rowSeats]) => `
      <div class="seat-map-row">
        <span class="seat-map-row-number">${row}</span>
        ${rowSeats.map(seat => {
          const stateName = seat.occupied ? 'occupied' : seat.selected ? 'selected' : 'available';
          const aisleClass = seat.letter === aisleLetter ? ' aisle' : '';
          return `<button type="button" class="seat-map-seat ${stateName}${aisleClass}" data-seat-id="${escapeHtml(seat.id)}" aria-label="Seat ${escapeHtml(seat.label)}, ${stateName}" aria-pressed="${seat.selected}" title="${escapeHtml(cabinClass)} ${escapeHtml(seat.label)} · ${stateName}" ${seat.occupied ? 'disabled' : ''}>${escapeHtml(seat.label)}</button>`;
        }).join('')}
      </div>`).join('');
  };
  seatMapGrid.onclick = event => {
    const seatButton = event.target.closest('button[data-seat-id]') ||
      (seatMap3dEnabled ? getSeatButtonAtPoint(event.clientX, event.clientY) : null);
    if (!seatButton || seatButton.disabled) return;
    const selectedSeats = getSeatIds(bookingSeatInput.value);
    const selectedIndex = selectedSeats.indexOf(seatButton.dataset.seatId.toUpperCase());
    if (selectedIndex >= 0) selectedSeats.splice(selectedIndex, 1);
    else selectedSeats.push(seatButton.dataset.seatId.toUpperCase());
    bookingSeatInput.value = selectedSeats.join(',');
    updateBookingFields();
    updateCapacityNote();
  };
  const openBookingEditor = bookingId => {
    const booking = bookingId ? state.bookings.find(item => item.id === bookingId) : null;
    if (bookingId && !booking) return;
    editingBookingId = booking?.id || null;
    seatMapContext = null;
    form.reset();
    renderFlightOptions(booking);
    dialogTitle.textContent = booking ? `Edit booking for ${booking.passenger}` : 'Add Booking';
    saveButton.textContent = booking ? 'Save Changes' : 'Add Booking';
    saveButton.disabled = !booking && bookableFlights.length === 0;
    if (booking) {
      form.elements.passenger.value = booking.passenger;
      flightSel.value = booking.flight;
      bookingTypeSelect.value = booking.bookingType || 'Seat';
      bookingSeatInput.value = booking.bookingType === 'Charter' ? '' : getSeatIds(booking.seat).join(',');
      bookingSeatDisplay.value = booking.bookingType === 'Charter' ? '' : getSeatDisplayLabel(bookingSeatInput.value);
      bookingClassSelect.value = booking.cls;
    }
    updateBookingFields();
    updateCapacityNote();
    document.getElementById('booking-dialog').showModal();
  };
  body.querySelectorAll('[data-edit-booking]').forEach(button => button.onclick = () => openBookingEditor(button.dataset.editBooking));
  flightSel.onchange = () => {
    updateBookingFields();
    updateCapacityNote();
  };
  bookingTypeSelect.onchange = () => {
    updateBookingFields();
    updateCapacityNote();
  };
  bookingClassSelect.onchange = () => {
    updateBookingFields();
    updateCapacityNote();
  };
  const addBookingButton = document.getElementById('add-booking');
  addBookingButton.disabled = bookableFlights.length === 0;
  addBookingButton.title = bookableFlights.length ? '' : 'Add a non-cancelled flight with an aircraft that has capacity first.';
  addBookingButton.onclick = () => openBookingEditor();
  form.onsubmit = (e) => {
    const v = Object.fromEntries(new FormData(form));
    if (isCancelSubmission(e)) return;
    const existing = state.bookings.find(item => item.id === editingBookingId);
    const flight = state.flights.find(item => item.id === v.flight);
    const aircraft = flight && state.aircraft.find(item => item.id === flight.aircraft);
    const bookingType = v.bookingType || 'Seat';
    const isCharter = bookingType === 'Charter';
    const cabinClass = isCharter ? PRIVATE_CABIN_CLASS : v.cls;
    const requestedSeats = isCharter ? [] : getSeatIds(v.seat);
    const seat = isCharter ? 'Whole aircraft' : requestedSeats.join(',');
    const canKeepFlight = existing?.flight === v.flight;
    const isBookable = getBookableFlights(state.flights, state.aircraft, state.bookings).some(item => item.id === v.flight);
    const otherBookings = state.bookings.filter(booking => booking.flight === v.flight && booking.id !== editingBookingId);
    const seatBookings = otherBookings.filter(booking => booking.bookingType !== 'Charter');
    const capacity = Number(aircraft?.capacity);
    if (!flight || !aircraft || !Number.isFinite(capacity) || capacity <= 0 || (!isBookable && !canKeepFlight)) {
      e.preventDefault();
      capacityNote.textContent = 'Choose a non-cancelled flight with an aircraft that has seat capacity.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    if (isCharter && aircraft.aircraftType !== 'Private') {
      e.preventDefault();
      capacityNote.textContent = 'Whole-aircraft charters are available only for private aircraft.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    if (isCharter && otherBookings.length > 0) {
      e.preventDefault();
      capacityNote.textContent = 'A whole-aircraft charter requires an otherwise empty flight.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    if (!isCharter && otherBookings.some(booking => booking.bookingType === 'Charter')) {
      e.preventDefault();
      capacityNote.textContent = 'This flight is already reserved as a whole-aircraft charter.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    const classCapacity = Number(aircraft.seatConfiguration?.[cabinClass]?.seats || 0);
    const bookedSeatCount = seatBookings.reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
    const bookedInClass = seatBookings
      .filter(booking => booking.cls === cabinClass)
      .reduce((sum, booking) => sum + getBookingSeatCount(booking), 0);
    if (!isCharter && !requestedSeats.length) {
      e.preventDefault();
      capacityNote.textContent = 'Select one or more available seats from the cabin map.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    if (!isCharter && (
      bookedSeatCount + requestedSeats.length > capacity ||
      bookedInClass + requestedSeats.length > classCapacity
    )) {
      e.preventDefault();
      capacityNote.textContent = bookedInClass + requestedSeats.length > classCapacity
        ? `No ${cabinClass} seats remain on this aircraft.`
        : 'This flight is full. Choose another flight.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    const seatConflict = !isCharter && findSeatConflict(state.bookings, v.flight, seat, editingBookingId);
    if (seatConflict) {
      const conflictingSeat = getSeatIds(seatConflict.seat).find(seatId => requestedSeats.includes(seatId));
      e.preventDefault();
      capacityNote.textContent = `Seat ${getSeatDisplayLabel(conflictingSeat)} is already assigned on this flight.`;
      capacityNote.classList.add('capacity-full');
      return;
    }
    const keepsHistoricalPrice = existing &&
      existing.flight === v.flight &&
      (existing.bookingType || 'Seat') === bookingType &&
      existing.cls === cabinClass &&
      Number.isFinite(Number(existing.price));
    const configuredPrice = getConfiguredBookingPrice(aircraft, bookingType, cabinClass);
    const price = keepsHistoricalPrice
      ? isCharter
        ? Number(existing.price)
        : requestedSeats.length === getBookingSeatCount(existing)
          ? Number(existing.price)
          : Number(existing.price) / getBookingSeatCount(existing) * requestedSeats.length
      : isCharter
        ? configuredPrice
        : configuredPrice == null
          ? null
          : configuredPrice * requestedSeats.length;
    if (price == null) {
      e.preventDefault();
      capacityNote.textContent = 'No valid fare is configured for this aircraft and booking type.';
      capacityNote.classList.add('capacity-full');
      return;
    }
    if (existing) {
      Object.assign(existing, { passenger: v.passenger, flight: v.flight, seat, cls: cabinClass, price, bookingType });
      logActivity(`Booking for ${v.passenger} updated`);
    } else {
      state.bookings.push({ id: uid(), passenger: v.passenger, flight: v.flight, seat, cls: cabinClass, price, bookingType });
      logActivity('Booking for ' + v.passenger);
    }
    saveData();
    renderBookings();
  };
}

document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => renderView(b.dataset.view)));
applyTheme(localStorage.getItem(THEME_KEY) || 'light');
document.getElementById('theme-toggle').addEventListener('click', () => {
  const nextTheme = document.body.classList.contains('dark-theme') ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, nextTheme);
  applyTheme(nextTheme);
});
document.getElementById('notification-toggle').addEventListener('click', () => {
  renderNotifications();
  document.getElementById('notification-dialog').showModal();
});
document.getElementById('export-toggle').addEventListener('click', () => document.getElementById('export-dialog').showModal());
document.querySelectorAll('[data-export]').forEach(button => button.addEventListener('click', () => downloadExport(button.dataset.export)));
configureAuthUi();
setInterval(() => { document.getElementById('clock').textContent = new Date().toLocaleString(); }, 1000);
setInterval(() => refreshFlightStatuses(), 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshFlightStatuses();
});
renderView('dashboard');
refreshFlightStatuses();
