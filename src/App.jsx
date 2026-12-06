import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { configured, supabase } from './supabase';
import logoMaleta from './assets/logo-maleta.png';
import heroBus from './assets/bus-hero.webp';
import { findPlaceByInput, normalizeText, placeLabel } from './places';
import { seatColumnTemplate } from './seatGrid';
import Select from './Select';
import { DestinationCards, DestinationsPage, FollowPage, FaqPage, ContactPage, destinationPhoto } from './InfoPages';
import { printTicketA4 } from './ticketPrint';

const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const TODAY = today();
const COMPANY_TRIP_PAGE_SIZE = 10;
const NO_FILTERS = { fromPlace: null, toPlace: null, date: null };
const NO_DESTINATION_FILTERS = { companyId: '', fromPlace: '', toPlace: '', date: '', seatClasses: [] };
const SERVICE_CLASS_OPTIONS = ['Común', 'Semicama', 'Cama', 'Premium', 'Cama premium'];
const AMENITY_LABELS = { wifi: ['Wi-Fi', 'wifi'], ac: ['A/A', 'snow'], tv: ['TV', 'tv'], bano: ['Baño', 'toilet'] };
const MAX_BOOKING_DATE = (() => {
  const maxDate = new Date(`${TODAY}T12:00:00`);
  maxDate.setDate(maxDate.getDate() + 180);
  return `${maxDate.getFullYear()}-${String(maxDate.getMonth() + 1).padStart(2, '0')}-${String(maxDate.getDate()).padStart(2, '0')}`;
})();
const seatClassNames = {
  common: 'Común',
  semicama: 'Semicama',
  cama: 'Cama',
  premium: 'Cama premium',
  cama_premium: 'Cama premium'
};

// Nombres de las franjas horarias de cada empresa (las tarifas y los abonos guardan el código de la franja)
const fareBandCache = { byCompany: {}, loaded: false };
const LEGACY_BAND_NAMES = { weekday: 'días hábiles', saturday: 'sábados', sunday: 'domingos', holiday: 'feriados' };
const humanizeBand = (code) => LEGACY_BAND_NAMES[code] ?? String(code).replace(/-/g, ' ');
function loadFareBands() {
  if (fareBandCache.loaded) return Promise.resolve();
  fareBandCache.loaded = true;
  return supabase.from('fare_bands').select('company_id,code,name,sort').order('sort').then(({ data }) => {
    for (const band of data ?? []) (fareBandCache.byCompany[band.company_id] ??= []).push(band);
  });
}
// Para qué franjas vale un abono ("todos los días" si vale en todas las de la empresa)
function passDaysText(days, companyId) {
  const own = days ?? [];
  const bands = fareBandCache.byCompany[companyId] ?? [];
  const all = bands.length > 0 ? bands.every((band) => own.includes(band.code)) : ['weekday', 'saturday', 'sunday', 'holiday'].every((code) => own.includes(code));
  if (own.length === 0 || all) return 'Todos los días';
  const name = (code) => (bands.find((band) => band.code === code)?.name ?? humanizeBand(code)).toLowerCase();
  return `Solo ${own.map(name).join(', ')}`;
}

// Origen/destino con sugerencias que ignoran acentos y mayúsculas ("parana" encuentra "Paraná")
function PlaceInput({ label, value, onChange, places, placeholder, required, disabled, inputClassName = '' }) {
  const [open, setOpen] = useState(false);
  const needle = normalizeText(value);
  const options = places.filter((place) => !needle || normalizeText(placeLabel(place)).includes(needle));
  const exact = options.length === 1 && normalizeText(placeLabel(options[0])) === needle;
  return <>
    <input className={inputClassName} aria-label={label} aria-autocomplete="list" aria-expanded={open && options.length > 0 && !exact} value={value} placeholder={placeholder} required={required} disabled={disabled} autoComplete="off"
      onChange={(event) => { onChange(event.target.value); setOpen(true); }}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} />
    {open && !disabled && options.length > 0 && !exact && <ul className="place-suggestions" role="listbox" aria-label={`Sugerencias de ${label.toLowerCase()}`}>
      {options.map((place) => <li key={place.place_id} role="option" aria-selected="false"
        onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(placeLabel(place)); setOpen(false); }}>{placeLabel(place)}</li>)}
    </ul>}
  </>;
}

function formatPrice(value) {
  if (value == null) return 'Consultar';
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).format(Number(value));
}

// Pantallas principales que se recuerdan en la dirección (?seccion=...) para que F5 no vuelva al inicio
const URL_SECTIONS = ['tickets', 'account', 'passes', 'companies', 'destinations', 'follow', 'faq', 'contact'];
const sectionFromUrl = () => {
  const query = new URLSearchParams(window.location.search);
  if (query.get('viaje')) return 'tracking';
  const saved = query.get('seccion');
  return URL_SECTIONS.includes(saved) ? saved : 'search';
};

const DEFAULT_VIEW = { section: 'search', stage: 'results', trip: null, tracking: null, back: 'tickets', step: 2 };
const viewKeyOf = (v) => `${v.section}|${v.stage}|${v.trip?.trip_id ?? ''}|${v.trip?.from_stop_id ?? ''}|${v.tracking ?? ''}|${v.step ?? 2}`;
const defaultViewState = () => ({ view: DEFAULT_VIEW, viewKey: viewKeyOf(DEFAULT_VIEW) });

function formatLongDate(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('es-AR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' })
    .format(new Date(value));
}

// Fecha real de salida (un servicio nocturno sale 00:45 ya en el día siguiente al del servicio)
function departureDay(row) {
  if (!row?.scheduled_departure) return row?.service_date;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(row.scheduled_departure));
}

function formatDate(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('es-AR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(`${String(value).slice(0, 10)}T12:00:00`));
}

function formatTime(value) {
  return new Date(value).toLocaleTimeString('es-AR', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires'
  });
}

function errorText(error) {
  const raw = error?.message ?? String(error ?? '');
  if (raw.includes('INVALID_LOGIN_CREDENTIALS')) return 'El correo o la contraseña no son correctos.';
  if (raw.includes('EMAIL_NOT_CONFIRMED')) return 'Confirmá tu correo antes de iniciar sesión.';
  if (raw.includes('PASSENGER_PROFILE_INVALID')) return 'Revisá el nombre, apellido, DNI, fecha de nacimiento y correo.';
  if (raw.includes('23505')) return 'Ya existe una cuenta registrada con ese DNI o correo.';
  if (raw.includes('DATE_INVALID')) return 'La fecha debe estar dentro de los próximos 180 días.';
  if (raw.includes('PLACES_INVALID')) return 'Elegí un origen y un destino distintos.';
  const coded = raw.match(/^[A-Z_]{4,}:\s*(.+)$/s);
  if (coded) return coded[1];
  if (raw.includes('TRIP_UNAVAILABLE')) return 'El viaje ya no está disponible para reservar.';
  if (raw.includes('SEAT_TAKEN')) return 'Ese asiento ya fue tomado. Elegí otro.';
  return 'No se pudo completar la operación. Intentá nuevamente.';
}

// mensaje de una función de borde (usa el texto que devuelve el servidor si lo hay)
async function functionErrorText(error) {
  if (error.context instanceof Response) {
    try {
      const response = await error.context.clone().json();
      if (typeof response.error === 'string') return response.error;
    } catch { /* sin cuerpo */ }
  }
  return errorText(error);
}

// Datos de contacto públicos de las empresas: los reclamos se hacen directamente con ellas.
const CLAIMS_TEXT = 'Los reclamos por el servicio de transporte se hacen directamente con la empresa que lo presta. pasajeros.ar es una plataforma de venta de pasajes y no interviene en esos reclamos.';
let contactsPromise;
function useCompanyContacts() {
  const [list, setList] = useState([]);
  useEffect(() => {
    let active = true;
    contactsPromise ??= supabase.rpc('public_company_contacts').then(({ data }) => data ?? []);
    void contactsPromise.then((rows) => { if (active) setList(rows); });
    return () => { active = false; };
  }, []);
  return list;
}
const contactText = (c) => [[c?.address, c?.city, c?.province].filter(Boolean).join(', '), c?.contact_email, c?.contact_phone].filter(Boolean).join(' · ');
function ClaimsNote({ company }) {
  const contact = useCompanyContacts().find((c) => c.company_name === company);
  return <p className="claims-note"><strong>Reclamos:</strong> {CLAIMS_TEXT} <strong>Empresa {company}</strong>{contactText(contact) ? `: ${contactText(contact)}` : '. Pedile sus datos de contacto a la empresa.'}</p>;
}

function Icon({ name, size = 18 }) {
  const paths = {
    arrow: <><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></>,
    back: <path d="m15 18-6-6 6-6" />,
    bus: <><path d="M8 6v6m8-6v6M3 12h18M5 19h14a2 2 0 0 0 2-2V7a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v10a2 2 0 0 0 2 2Zm1 0v2m12-2v2" /></>,
    card: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20M6 15h4" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /></>,
    bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />,
    headset: <><path d="M4 14v-2a8 8 0 0 1 16 0v2" /><rect x="2" y="14" width="4" height="6" rx="1.5" /><rect x="18" y="14" width="4" height="6" rx="1.5" /><path d="M20 20c0 1.5-2 2-5 2" /></>,
    checkCircle: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
    wifi: <><path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0" /><circle cx="12" cy="19.5" r="1" /></>,
    snow: <><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7" /></>,
    tv: <><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M8 21h8M12 17v4" /></>,
    toilet: <><path d="M7 3h10v7H7zM6 10h12l-1 5a5 5 0 0 1-10 0z" /><path d="M10 20l-1 2M14 20l1 2" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    chevron: <path d="m6 9 6 6 6-6" />,
    help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01" /></>,
    home: <><path d="M3 11 12 3l9 8" /><path d="M5 10v10h5v-6h4v6h5V10" /></>,
    eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
    eyeOff: <><path d="M3 3l18 18" /><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 4.1-.9" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>,
    filter: <><path d="M4 5h16M7 12h10m-7 7h4" /><circle cx="7" cy="5" r="1.5" /><circle cx="16" cy="12" r="1.5" /><circle cx="10" cy="19" r="1.5" /></>,
    lock: <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
    mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
    pin: <><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></>,
    track: <><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="8" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    seat: <><path d="M7 18v-5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v5" /><path d="M5 18h14v3H5zM8 11V7a2 2 0 1 1 4 0v4" /></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" /><path d="m9 12 2 2 4-4" /></>,
    swap: <><path d="m16 3 4 4-4 4" /><path d="M4 7h16" /><path d="m8 21-4-4 4-4" /><path d="M20 17H4" /></>,
    ticket: <><path d="M3 8a2 2 0 0 0 0 4v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4a2 2 0 0 1 0-4V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2z" /><path d="M13 5v2m0 4v2m0 4v2" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function Notice({ kind = 'info', children }) {
  return <div className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}><Icon name="info" size={17} />{children}</div>;
}

export default function App() {
  if (!configured) {
    return <div className="app"><main className="setup-page"><Notice kind="warning">Para conectar el portal, configurá VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env.local. No uses claves secretas en esta web.</Notice></main></div>;
  }
  return <ConnectedApp />;
}

function ConnectedApp() {
  const [section, setSection] = useState(sectionFromUrl);
  const [stage, setStage] = useState('results');
  const [session, setSession] = useState(null);
  useEffect(() => { window.scrollTo(0, 0); }, [section, stage]);
  const [places, setPlaces] = useState([]);
  const [placesLoading, setPlacesLoading] = useState(true);
  const [companies, setCompanies] = useState([]);
  const [, setBandsReady] = useState(false);
  useEffect(() => { void loadFareBands().then(() => setBandsReady(true)); }, []);
  const [companiesLoading, setCompaniesLoading] = useState(true);
  const [companiesError, setCompaniesError] = useState('');
  const [companySearch, setCompanySearch] = useState('');
  const [companyId, setCompanyId] = useState(() => new URLSearchParams(window.location.search).get('empresa') ?? '');
  const [origin, setOrigin] = useState('');
  const [originInput, setOriginInput] = useState('');
  const [destination, setDestination] = useState('');
  const [destinationInput, setDestinationInput] = useState('');
  const [date, setDate] = useState(() => new URLSearchParams(window.location.search).has('empresa') ? '' : TODAY);
  const [passengerCount, setPassengerCount] = useState('1');
  const [sortBy, setSortBy] = useState('recommended');
  const [trips, setTrips] = useState([]);
  const [totalTrips, setTotalTrips] = useState(0);
  const [companyPage, setCompanyPage] = useState(1);
  const [companyFilters, setCompanyFilters] = useState({ fromPlace: null, toPlace: null, date: null });
  const companyRequest = useRef(0);
  // al entrar (sin empresa elegida ni búsqueda) se listan los próximos viajes de todas las empresas por hora de salida
  const [listAll, setListAll] = useState(false);
  const [searchResultsVisible, setSearchResultsVisible] = useState(false);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [selectedTrip, setSelectedTrip] = useState(null);
  const [checkoutStep, setCheckoutStep] = useState(2); // 2 = elegir asientos, 3 = confirmar y pagar
  const [tripStops, setTripStops] = useState([]);
  const [boardingStop, setBoardingStop] = useState('');
  const [alightingStop, setAlightingStop] = useState('');
  const [seatOptions, setSeatOptions] = useState([]);
  const [selectedSeats, setSelectedSeats] = useState([]);
  const [stopsBusy, setStopsBusy] = useState(false);
  const [seatsBusy, setSeatsBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');
  const [accountMode, setAccountMode] = useState('login');
  const [authMessage, setAuthMessage] = useState('');
  const [trackingTrip, setTrackingTrip] = useState(() => new URLSearchParams(window.location.search).get('viaje') || null);
  const [trackingBack, setTrackingBack] = useState(() => (new URLSearchParams(window.location.search).get('viaje') ? 'search' : 'tickets'));
  const openedFromLink = useRef(Boolean(new URLSearchParams(window.location.search).get('viaje')));
  const [checkoutOrderId, setCheckoutOrderId] = useState('');
  const [checkoutKind, setCheckoutKind] = useState('ticket');
  const [paymentBusy, setPaymentBusy] = useState(false);

  const loadCompanyTrips = useCallback(async (targetCompanyId, page, filters) => {
    const requestId = ++companyRequest.current;
    setSearchBusy(true);
    setSearchError('');
    const { data, error } = await supabase.rpc('public_company_trips', {
      p_company: targetCompanyId,
      p_from_place: filters.fromPlace,
      p_to_place: filters.toPlace,
      p_date: filters.date,
      p_page: page,
      p_page_size: COMPANY_TRIP_PAGE_SIZE
    });
    if (requestId !== companyRequest.current) return false;
    setSearchBusy(false);
    if (error) {
      setTrips([]);
      setTotalTrips(0);
      setSearchError(errorText(error));
      return false;
    }
    const rows = data ?? [];
    setTrips(rows);
    setTotalTrips(Number(rows[0]?.total_count ?? 0));
    return true;
  }, []);

  useEffect(() => {
    if (listAll) void loadCompanyTrips(null, 1, NO_FILTERS);
  }, [listAll, loadCompanyTrips]);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get('checkout') && query.get('order_id')) {
      setCheckoutOrderId(query.get('order_id'));
      setSection('checkoutResult');
    } else if (query.get('pass_checkout') && query.get('order_id')) {
      setCheckoutKind('pass');
      setCheckoutOrderId(query.get('order_id'));
      setSection('checkoutResult');
    }
  }, []);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setAuthMessage(errorText(error));
      setSession(data.session);
    });
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, currentSession) => setSession(currentSession));
    return () => { active = false; authListener.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    let active = true;
    void supabase.rpc('passenger_places').then(({ data, error }) => {
      if (!active) return;
      setPlacesLoading(false);
      if (error) setSearchError(errorText(error));
      else setPlaces(data ?? []);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    void supabase.rpc('passenger_companies').then(({ data, error }) => {
      if (!active) return;
      setCompaniesLoading(false);
      if (error) setCompaniesError(errorText(error));
      else setCompanies(data ?? []);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!companyId || companiesLoading) return;
    const match = companies.find((c) => c.company_id === companyId || c.slug?.toLowerCase() === companyId.toLowerCase());
    if (!match) return;
    if (match.company_id !== companyId) setCompanyId(match.company_id);
    const url = new URL(window.location.href);
    if (match.slug && url.searchParams.get('empresa') !== match.slug) {
      url.searchParams.set('empresa', match.slug);
      window.history.replaceState({}, '', url);
    }
  }, [companyId, companies, companiesLoading]);

  useEffect(() => {
    if (!companyId || companiesLoading) return;
    if (companies.some((c) => c.slug?.toLowerCase() === companyId.toLowerCase())) return;
    if (!companies.some((company) => company.company_id === companyId)) {
      setTrips([]);
      setTotalTrips(0);
      setSearchError('La empresa de este enlace no está disponible.');
      return;
    }
    const emptyFilters = { fromPlace: null, toPlace: null, date: null };
    setCompanyFilters(emptyFilters);
    setCompanyPage(1);
    void loadCompanyTrips(companyId, 1, emptyFilters);
  }, [companyId, companies, companiesLoading, loadCompanyTrips]);

  const companiesRef = useRef([]);
  const companyIdRef = useRef('');
  companiesRef.current = companies;
  companyIdRef.current = companyId;

  // Botones atras/adelante del navegador: cada pantalla (resultados, asientos, seguimiento, mis pasajes...) es una entrada del historial.
  const firstView = useRef(true);
  useEffect(() => {
    const view = { section, stage, trip: selectedTrip, tracking: trackingTrip, back: trackingBack, step: checkoutStep };
    const state = { view, viewKey: viewKeyOf(view) };
    // el seguimiento tiene su propio enlace (?viaje=...) para poder compartirlo
    const url = new URL(window.location.href);
    if (section === 'tracking' && trackingTrip) url.searchParams.set('viaje', trackingTrip);
    else url.searchParams.delete('viaje');
    if (URL_SECTIONS.includes(section)) url.searchParams.set('seccion', section);
    else url.searchParams.delete('seccion');
    if (firstView.current) {
      firstView.current = false;
      window.history.replaceState({ ...(window.history.state ?? {}), ...state }, '', url);
      return;
    }
    if (window.history.state?.viewKey === state.viewKey) return;
    window.history.pushState(state, '', url);
  }, [section, stage, selectedTrip, trackingTrip, trackingBack, checkoutStep]);
  useEffect(() => {
    const restoreView = (event) => {
      const view = event.state?.view ?? DEFAULT_VIEW;
      setSection(view.section);
      setStage(view.stage);
      // mismo viaje: se conserva el objeto para no perder los asientos elegidos al volver del paso 3 al 2
      setSelectedTrip((current) => (current && view.trip && current.trip_id === view.trip.trip_id && current.from_stop_id === view.trip.from_stop_id ? current : view.trip));
      setCheckoutStep(view.step ?? 2);
      setTrackingTrip(view.tracking);
      setTrackingBack(view.back);
    };
    window.addEventListener('popstate', restoreView);
    return () => window.removeEventListener('popstate', restoreView);
  }, []);

  useEffect(() => {
    const updateCompanyFromUrl = () => {
      const nextCompanyId = new URLSearchParams(window.location.search).get('empresa') ?? '';
      const currentCompany = companiesRef.current.find((c) => c.company_id === companyIdRef.current);
      const currentParam = currentCompany ? (currentCompany.slug || currentCompany.company_id) : companyIdRef.current;
      if (nextCompanyId.toLowerCase() === currentParam.toLowerCase() || nextCompanyId === companyIdRef.current) return;
      setCompanyId(nextCompanyId);
      setOrigin('');
      setOriginInput('');
      setDestination('');
      setDestinationInput('');
      setDate(nextCompanyId ? '' : TODAY);
      setCompanyPage(1);
      setCompanyFilters({ fromPlace: null, toPlace: null, date: null });
      setTrips([]);
      setTotalTrips(0);
      if (!nextCompanyId) {
        companyRequest.current += 1;
        setSearchBusy(false);
      }
    };
    window.addEventListener('popstate', updateCompanyFromUrl);
    return () => window.removeEventListener('popstate', updateCompanyFromUrl);
  }, []);

  useEffect(() => {
    if (!selectedTrip) return undefined;
    let active = true;
    setStopsBusy(true);
    setTripStops([]);
    setSeatOptions([]);
    setSelectedSeats([]);
    setBoardingStop('');
    setAlightingStop('');
    setCheckoutError('');
    void supabase.rpc('public_trip_city_stops', {
      p_trip: selectedTrip.trip_id,
      p_from_place: selectedTrip.origin_place_id,
      p_to_place: selectedTrip.destination_place_id
    }).then(({ data, error }) => {
      if (!active) return;
      setStopsBusy(false);
      if (error) { setCheckoutError(errorText(error)); return; }
      const nextStops = data ?? [];
      setTripStops(nextStops);
      const destinationStops = nextStops.filter((stop) => stop.place_id === selectedTrip.destination_place_id);
      const boardingIsValid = (stop) => stop?.place_id === selectedTrip.origin_place_id
        && destinationStops.some((destinationStop) => destinationStop.stop_position > stop.stop_position);
      const firstBoarding = nextStops.find((stop) => stop.stop_id === selectedTrip.from_stop_id && boardingIsValid(stop))
        ?? nextStops.find(boardingIsValid);
      const selectedAlighting = destinationStops.find((stop) =>
        stop.stop_id === selectedTrip.to_stop_id && stop.stop_position > (firstBoarding?.stop_position ?? Infinity));
      const firstAlighting = selectedAlighting
        ?? destinationStops.find((stop) => stop.stop_position > (firstBoarding?.stop_position ?? Infinity));
      if (!firstBoarding || !firstAlighting) {
        setCheckoutError('Este servicio no tiene paradas habilitadas para esas localidades en ese sentido.');
        return;
      }
      setBoardingStop(firstBoarding.stop_id);
      setAlightingStop(firstAlighting.stop_id);
    });
    return () => { active = false; };
  }, [selectedTrip]);

  useEffect(() => {
    if (!selectedTrip || !boardingStop || !alightingStop) return undefined;
    let active = true;
    setSeatsBusy(true);
    setSeatOptions([]);
    setSelectedSeats([]);
    setCheckoutError('');
    void supabase.rpc('public_trip_seats', {
      p_trip: selectedTrip.trip_id,
      p_from_stop: boardingStop,
      p_to_stop: alightingStop
    }).then(({ data, error }) => {
      if (!active) return;
      setSeatsBusy(false);
      if (error) setCheckoutError(errorText(error));
      else setSeatOptions(data ?? []);
    });
    // los asientos se actualizan solos: ventas de la taquilla, de la ventanilla u otras compras
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void supabase.rpc('public_trip_seats', {
        p_trip: selectedTrip.trip_id,
        p_from_stop: boardingStop,
        p_to_stop: alightingStop
      }).then(({ data, error }) => {
        if (!active || error || !data) return;
        setSeatOptions(data);
        setSelectedSeats((current) => {
          const still = current.filter((seat) => data.some((item) => item.cell_id === seat.cell_id && item.available));
          if (still.length !== current.length) setCheckoutError('Algún asiento que elegiste se acaba de ocupar. Elegí otro.');
          return still.length === current.length ? current : still;
        });
      });
    }, 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [selectedTrip, boardingStop, alightingStop]);

  const sortedTrips = useMemo(() => {
    const copy = [...trips];
    if (companyId || listAll) return copy;
    if (sortBy === 'price') return copy.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
    if (sortBy === 'time') return copy.sort((a, b) => a.scheduled_departure.localeCompare(b.scheduled_departure));
    return copy.sort((a, b) => a.scheduled_departure.localeCompare(b.scheduled_departure));
  }, [trips, sortBy, companyId, listAll]);

  const search = async (event) => {
    event.preventDefault();
    setSearchResultsVisible(true);
    setSearchError('');
    if (companyId && !companies.some((company) => company.company_id === companyId)) {
      setSearchError('La empresa de este enlace no está disponible.');
      return;
    }
    if (companyId) {
      if ((originInput.trim() && !origin) || (destinationInput.trim() && !destination)) {
        setSearchError('No pudimos identificar una localidad. Escribí su nombre completo o elegí una sugerencia.');
        return;
      }
      if (Boolean(origin) !== Boolean(destination)) {
        setSearchError('Completá origen y destino, o dejalos vacíos para ver todos los viajes.');
        return;
      }
      if (origin && origin === destination) {
        setSearchError('Elegí localidades distintas para el origen y el destino.');
        return;
      }
      const filters = { fromPlace: origin || null, toPlace: destination || null, date: date || null };
      setCompanyFilters(filters);
      setCompanyPage(1);
      return await loadCompanyTrips(companyId, 1, filters);
    }
    if (!origin || !destination) {
      setSearchError('No pudimos identificar una localidad. Escribí su nombre completo o elegí una sugerencia.');
      return false;
    }
    if (origin === destination) {
      setSearchError('Elegí localidades distintas para el origen y el destino.');
      return false;
    }
    setListAll(false);
    setSearchBusy(true);
    const { data, error } = await supabase.rpc('public_search_trips', {
      p_from_place: origin,
      p_to_place: destination,
      p_date: date,
      p_company: companyId || null
    });
    setSearchBusy(false);
    if (error) { setTrips([]); setTotalTrips(0); setSearchError(errorText(error)); return false; }
    setTrips(data ?? []);
    setTotalTrips(data?.length ?? 0);
    return true;
  };

  const setOriginFromPlace = (placeId) => {
    setOrigin(placeId);
    const place = places.find((item) => item.place_id === placeId);
    setOriginInput(place ? placeLabel(place) : '');
  };
  const setDestinationFromPlace = (placeId) => {
    setDestination(placeId);
    const place = places.find((item) => item.place_id === placeId);
    setDestinationInput(place ? placeLabel(place) : '');
  };
  const typePlace = (value, setText, setPlace) => {
    setText(value);
    const match = findPlaceByInput(value, places);
    setPlace(match?.place_id ?? '');
  };
  const selectCompany = (company) => {
    const sameCompany = company.company_id === companyId;
    const url = new URL(window.location.href);
    url.searchParams.set('empresa', company.slug || company.company_id);
    url.searchParams.delete('checkout');
    url.searchParams.delete('order_id');
    window.history.pushState(defaultViewState(), '', url);
    companyRequest.current += 1;
    setListAll(false);
    setCompanyId(company.company_id);
    setSection('search');
    setStage('results');
    setSelectedTrip(null);
    setOrigin('');
    setOriginInput('');
    setDestination('');
    setDestinationInput('');
    setDate('');
    setCompanyPage(1);
    setCompanyFilters({ fromPlace: null, toPlace: null, date: null });
    setTrips([]);
    setTotalTrips(0);
    setSearchError('');
    if (sameCompany) {
      void loadCompanyTrips(company.company_id, 1, { fromPlace: null, toPlace: null, date: null });
    }
  };
  const clearCompany = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('empresa');
    window.history.pushState(defaultViewState(), '', url);
    companyRequest.current += 1;
    setSearchBusy(false);
    setCompanyId('');
    setDate(TODAY);
    setTrips([]);
    setTotalTrips(0);
    setCompanyPage(1);
    setCompanyFilters(NO_FILTERS);
    setListAll(true);
  };
  const changeCompanyPage = (page) => {
    if ((!companyId && !listAll) || searchBusy) return;
    setCompanyPage(page);
    void loadCompanyTrips(companyId || null, page, companyFilters);
  };
  const companyShareUrl = (company) => {
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('empresa', company.slug || company.company_id);
    return url.toString();
  };
  const copyCompanyLink = async (company) => {
    try {
      await navigator.clipboard.writeText(companyShareUrl(company));
      setAuthMessage(`Copiaste el enlace de ${company.company_name}.`);
    } catch {
      setAuthMessage(`Copiá este enlace para compartir los viajes de ${company.company_name}: ${companyShareUrl(company)}`);
    }
  };

  const navigate = (nextSection, nextDestinationFilters = NO_DESTINATION_FILTERS) => {
    setAuthMessage('');
    if (nextSection === 'destinations') {
      setDestinationFilters(nextDestinationFilters);
      setDestinationPage(1);
    }
    if ((nextSection === 'tickets' || nextSection === 'account') && !session) {
      setSection('account');
      setAccountMode('login');
      if (nextSection === 'tickets') setAuthMessage('Ingresá o creá una cuenta para consultar tus pasajes.');
      return;
    }
    setSection(nextSection);
    if (nextSection === 'search') {
      setStage('results');
      setSelectedTrip(null);
    } else {
      setStage('results');
    }
  };
  const searchDestinations = (event) => {
    event.preventDefault();
    setSearchError('');
    if ((originInput.trim() && !origin) || (destinationInput.trim() && !destination)) {
      setSearchError('No pudimos identificar una localidad. Escribí su nombre completo o elegí una sugerencia.');
      return false;
    }
    if (!origin || !destination) {
      setSearchError('Elegí un origen y un destino para buscar viajes en Destinos.');
      return false;
    }
    if (origin === destination) {
      setSearchError('Elegí localidades distintas para el origen y el destino.');
      return false;
    }
    if (!date) {
      setSearchError('Elegí una fecha para buscar viajes en Destinos.');
      return false;
    }
    navigate('destinations', { ...NO_DESTINATION_FILTERS, fromPlace: origin, toPlace: destination, date });
    return true;
  };

  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) setAuthMessage(errorText(error));
    else { setSection('search'); setAuthMessage(''); }
  };

  const [followTrips, setFollowTrips] = useState([]);
  const [followLoading, setFollowLoading] = useState(false);
  useEffect(() => {
    if (section !== 'follow') return;
    setFollowLoading(true);
    void supabase.rpc('public_company_trips', { p_company: null, p_from_place: null, p_to_place: null, p_date: null, p_page: 1, p_page_size: 40 })
      .then(({ data }) => { setFollowTrips(data ?? []); setFollowLoading(false); });
  }, [section]);
  const [destinationTrips, setDestinationTrips] = useState([]);
  const [destinationTotalTrips, setDestinationTotalTrips] = useState(0);
  const [destinationPage, setDestinationPage] = useState(1);
  const [destinationFilters, setDestinationFilters] = useState(NO_DESTINATION_FILTERS);
  const [destinationLoading, setDestinationLoading] = useState(false);
  const [destinationError, setDestinationError] = useState('');
  useEffect(() => {
    if (section !== 'destinations') return undefined;
    let active = true;
    setDestinationLoading(true);
    setDestinationError('');
    void supabase.rpc('public_company_trips', {
      p_company: destinationFilters.companyId || null,
      p_from_place: destinationFilters.fromPlace || null,
      p_to_place: destinationFilters.toPlace || null,
      p_date: destinationFilters.date || null,
      p_seat_classes: destinationFilters.seatClasses.length ? destinationFilters.seatClasses : null,
      p_page: destinationPage,
      p_page_size: COMPANY_TRIP_PAGE_SIZE
    }).then(({ data, error }) => {
      if (!active) return;
      setDestinationLoading(false);
      if (error) {
        setDestinationTrips([]);
        setDestinationTotalTrips(0);
        setDestinationError(errorText(error));
        return;
      }
      const rows = data ?? [];
      setDestinationTrips(rows);
      setDestinationTotalTrips(Number(rows[0]?.total_count ?? 0));
    });
    return () => { active = false; };
  }, [section, destinationPage, destinationFilters]);
  const pickDestination = (place) => {
    setDestinationFilters({ ...NO_DESTINATION_FILTERS, toPlace: place.place_id });
    setDestinationPage(1);
    setSection('destinations');
    setStage('results');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const chooseTrip = (trip) => {
    const originPlaceId = trip.origin_place_id ?? origin;
    const destinationPlaceId = trip.destination_place_id ?? destination;
    setSelectedTrip({
      ...trip,
      origin_place_id: originPlaceId,
      destination_place_id: destinationPlaceId,
      origin_place_name: places.find((place) => place.place_id === originPlaceId)?.place_name ?? trip.from_stop_name,
      destination_place_name: places.find((place) => place.place_id === destinationPlaceId)?.place_name ?? trip.to_stop_name
    });
    setCheckoutStep(2);
    setSection('search');
    setStage('checkout');
    if (!session) {
      setAccountMode('login');
      setAuthMessage('Ingresá o registrate para continuar con la selección de asientos.');
      setSection('account');
    }
  };

  const resetSearch = () => {
    setSelectedTrip(null);
    setStage('results');
    setCheckoutError('');
    setSelectedSeats([]);
  };
  const goHome = () => {
    const url = new URL(window.location.href);
    ['empresa', 'viaje', 'checkout', 'order_id', 'seccion'].forEach((key) => url.searchParams.delete(key));
    window.history.pushState(defaultViewState(), '', url);
    companyRequest.current += 1;
    setCompanyId('');
    setOrigin('');
    setOriginInput('');
    setDestination('');
    setDestinationInput('');
    setDate(TODAY);
    setPassengerCount('1');
    setListAll(false);
    setSearchResultsVisible(false);
    setTrips([]);
    setTotalTrips(0);
    setCompanyPage(1);
    setCompanyFilters(NO_FILTERS);
    setSearchBusy(false);
    setSearchError('');
    setSelectedTrip(null);
    setSelectedSeats([]);
    setCheckoutOrderId('');
    setTrackingTrip(null);
    setSection('search');
    setStage('results');
    setAuthMessage('');
  };

  // pagar un pasaje con el abono (viaje del saldo, sin pasar por Mercado Pago)
  const usePass = async (passId) => {
    if (!selectedTrip || selectedSeats.length !== 1) {
      setCheckoutError('Elegí un asiento para usar el abono.');
      return;
    }
    setPaymentBusy(true);
    setCheckoutError('');
    const { data: redeemed, error } = await supabase.rpc('pass_redeem_web', {
      p_pass: passId, p_trip: selectedTrip.trip_id, p_from: boardingStop, p_to: alightingStop, p_seat_label: selectedSeats[0].seat_label
    });
    setPaymentBusy(false);
    if (error) { setCheckoutError(errorText(error)); return; }
    // el pasaje también llega por correo; si falla, igual queda en Mis pasajes
    if (redeemed?.sale_id) void supabase.functions.invoke('email-tickets', { body: { sale_id: redeemed.sale_id } });
    resetSearch();
    setAuthMessage('Listo: reservaste el pasaje con tu abono. Lo ves en Mis pasajes.');
    setSection('tickets');
  };

  // comprar un abono online: paga con Mercado Pago y el abono queda a nombre del DNI de la cuenta
  const buyPass = async (productId) => {
    if (!session) {
      setAuthMessage('Ingresá a tu cuenta para comprar un abono.');
      setAccountMode('login');
      setSection('account');
      return '';
    }
    const { data, error } = await supabase.functions.invoke('create-pass-checkout', { body: { product_id: productId } });
    if (error) return functionErrorText(error);
    if (typeof data?.checkout_url !== 'string') return 'No se recibió el enlace de pago de prueba.';
    setCheckoutKind('pass');
    setCheckoutOrderId(data.order_id);
    window.location.assign(data.checkout_url);
    return '';
  };

  const startTracking = (tripId, back = 'tickets') => {
    openedFromLink.current = false;
    setTrackingTrip(tripId);
    setTrackingBack(back);
    setSection('tracking');
  };

  const startPayment = async (phone, additionalPassengers, primaryPassenger, passId = '') => {
    if (!session) {
      setAuthMessage('Ingresá a tu cuenta para continuar con la compra.');
      setAccountMode('login');
      setSection('account');
      return;
    }
    if (!selectedTrip || selectedSeats.length !== Number(passengerCount)) {
      setCheckoutError(`Elegí ${passengerCount} ${Number(passengerCount) === 1 ? 'asiento' : 'asientos'} para continuar.`);
      return;
    }
    setPaymentBusy(true);
    setCheckoutError('');
    const { error: profileError } = await supabase.rpc('save_passenger_profile', {
      p_first_name: primaryPassenger.first_name,
      p_last_name: primaryPassenger.last_name,
      p_dni: primaryPassenger.dni,
      p_birth_date: primaryPassenger.birth_date
    });
    if (profileError) {
      setPaymentBusy(false);
      setCheckoutError(errorText(profileError));
      return;
    }
    const { data, error } = await supabase.functions.invoke('create-passenger-checkout', {
      body: {
        trip_id: selectedTrip.trip_id,
        from_stop_id: boardingStop,
        to_stop_id: alightingStop,
        passenger_phone: phone,
        tickets: selectedSeats.map((seat, index) => ({
          layout_cell_id: seat.cell_id,
          ...(index === 0 && passId ? { use_pass: passId } : {}),
          ...(index > 0 ? {
            passenger_name: additionalPassengers[index - 1]?.passenger_name,
            passenger_dni: additionalPassengers[index - 1]?.passenger_dni,
            passenger_email: additionalPassengers[index - 1]?.passenger_email
          } : {})
        }))
      }
    });
    setPaymentBusy(false);
    if (error) {
      setCheckoutError(await functionErrorText(error));
      return;
    }
    if (typeof data?.checkout_url !== 'string') {
      setCheckoutError('No se recibió el enlace de pago de prueba.');
      return;
    }
    setCheckoutOrderId(data.order_id);
    window.location.assign(data.checkout_url);
  };

  const destinationOrigin = places.find((place) => place.place_id === destinationFilters.fromPlace);
  const destinationTarget = places.find((place) => place.place_id === destinationFilters.toPlace);

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <button className="brand" onClick={goHome} aria-label="Pasajeros.ar, ir al inicio">
            <img className="brand-mark" src={logoMaleta} alt="" width="30" height="46" /><span>Pasajeros<span className="brand-dot">.ar</span></span>
          </button>
          <nav className="desktop-nav" aria-label="Navegación principal">
            <button className={section === 'search' ? 'nav-link active' : 'nav-link'} onClick={goHome}><Icon name="home" size={18} />Inicio</button>
            <button className={section === 'destinations' ? 'nav-link active' : 'nav-link'} onClick={() => navigate('destinations')}>Destinos</button>
            <button className={section === 'faq' ? 'nav-link active' : 'nav-link'} onClick={() => navigate('faq')}>Preguntas Frecuentes</button>
            <button className={section === 'contact' ? 'nav-link active' : 'nav-link'} onClick={() => navigate('contact')}>Contacto</button>
          </nav>
          <div className="topbar-quick">
            <button type="button" className={section === 'search' ? 'quick-link active' : 'quick-link'} onClick={goHome} aria-label="Inicio"><Icon name="home" size={22} /></button>
            <button type="button" className={section === 'faq' ? 'quick-link active' : 'quick-link'} onClick={() => navigate('faq')} aria-label="Preguntas frecuentes"><Icon name="help" size={22} /></button>
          </div>
          <span className="secure-badge"><Icon name="shield" size={18} />Compra segura</span>
          <AccountMenu session={session} section={section} onNavigate={navigate} onLogout={signOut} />
        </div>
      </header>

      <main className={section === 'search' && stage === 'results' && !searchResultsVisible && !companyId && !listAll ? 'home-main' : ''}>
        {authMessage && !(section === 'account' && !session) && <Notice kind="info">{authMessage}</Notice>}
        {section === 'search' && stage === 'results' && (
          <SearchResults
            places={places} placesLoading={placesLoading} origin={origin} originInput={originInput}
            destination={destination} destinationInput={destinationInput} date={date}
            passengerCount={passengerCount} sortBy={sortBy} trips={sortedTrips} busy={searchBusy} error={searchError}
            totalTrips={companyId || listAll ? totalTrips : sortedTrips.length} page={companyPage}
            totalPages={companyId || listAll ? Math.ceil(totalTrips / COMPANY_TRIP_PAGE_SIZE) : 1} listAll={listAll}
            searchResultsVisible={searchResultsVisible}
            companies={companies}
            company={companies.find((company) => company.company_id === companyId) ?? null}
            onShowAllDestinations={() => navigate('destinations')}
            onOrigin={setOriginFromPlace} onOriginInput={(value) => typePlace(value, setOriginInput, setOrigin)}
            onDestination={setDestinationFromPlace}
            onDestinationInput={(value) => typePlace(value, setDestinationInput, setDestination)}
            onPickPlace={pickDestination} onClearCompany={clearCompany} onDate={setDate} onPassengerCount={setPassengerCount}
            onSort={setSortBy} onSearch={search} onSearchToDestinations={searchDestinations} onPage={changeCompanyPage} onTrack={(tripId) => startTracking(tripId, 'search')} onChoose={chooseTrip}
          />
        )}
        {section === 'companies' && (
          <CompaniesPage
            companies={companies}
            loading={companiesLoading}
            error={companiesError}
            search={companySearch}
            onSearch={setCompanySearch}
            onSelect={selectCompany}
            onCopyLink={copyCompanyLink}
          />
        )}
        {section === 'search' && stage === 'checkout' && selectedTrip && (
          <CheckoutPage
            step={checkoutStep} onStep={setCheckoutStep} companies={companies} trip={selectedTrip} stops={tripStops} stopsBusy={stopsBusy} seats={seatOptions} seatsBusy={seatsBusy}
            boardingStop={boardingStop} alightingStop={alightingStop} selectedSeats={selectedSeats}
            passengerCount={Number(passengerCount)} error={checkoutError}
            session={session} paymentBusy={paymentBusy} onLogin={() => { setAccountMode('login'); setSection('account'); }}
            onStartPayment={startPayment} onUsePass={usePass}
            onBoarding={setBoardingStop} onAlighting={setAlightingStop}
            onToggleSeat={(seat) => setSelectedSeats((current) => {
              if (current.some((selected) => selected.cell_id === seat.cell_id)) {
                return current.filter((selected) => selected.cell_id !== seat.cell_id);
              }
              return current.length < Number(passengerCount) ? [...current, seat] : current;
            })}
            onPassengerCount={(count) => { setPassengerCount(String(count)); setSelectedSeats((current) => current.slice(0, count)); }}
            onBack={resetSearch}
          />
        )}
        {section === 'account' && (
          session
            ? <AccountPage session={session} onTickets={() => navigate('tickets')} onLogout={signOut} />
            : <AuthPage notice={authMessage} mode={accountMode} setMode={setAccountMode} onSuccess={() => {
              setSection(checkoutOrderId ? 'checkoutResult' : selectedTrip ? 'search' : 'account');
              setAuthMessage('');
            }} />
        )}
        {section === 'destinations' && <DestinationsPage>
          {destinationError && <Notice kind="error">{destinationError}</Notice>}
          {destinationLoading && <p className="loading-state">Buscando viajes disponibles...</p>}
          {!destinationLoading && !destinationError && <DestinationTripResults
            trips={destinationTrips}
            totalTrips={destinationTotalTrips}
            page={destinationPage}
            totalPages={Math.ceil(destinationTotalTrips / COMPANY_TRIP_PAGE_SIZE)}
            loading={destinationLoading}
            companies={companies}
            places={places}
            filters={destinationFilters}
            originName={destinationOrigin?.place_name ?? 'Todos los orígenes'}
            destinationName={destinationTarget?.place_name ?? 'Todos los destinos'}
            passengerCount={passengerCount}
            onPassengerCount={setPassengerCount}
            onPage={setDestinationPage}
            onFilter={(filters) => { setDestinationFilters(filters); setDestinationPage(1); }}
            onChoose={chooseTrip}
            onTrack={(tripId) => startTracking(tripId, 'destinations')}
          />}
        </DestinationsPage>}
        {section === 'follow' && <FollowPage trips={followTrips} loading={followLoading} Icon={Icon} formatTime={formatTime} formatDate={formatDate} departureDay={departureDay} onTrack={(tripId) => startTracking(tripId, 'follow')} />}
        {section === 'faq' && <FaqPage Icon={Icon} />}
        {section === 'contact' && <ContactPage Icon={Icon} />}
        {section === 'passes' && <PassesPage onBuy={buyPass} onMine={() => navigate('tickets')} />}
        {section === 'tickets' && session && <TicketsPage onTrack={startTracking} />}
        {section === 'tracking' && trackingTrip && <TrackingPage tripId={trackingTrip} backLabel={trackingBack === 'search' ? 'Volver a los resultados' : trackingBack === 'follow' ? 'Volver a seguimiento' : trackingBack === 'destinations' ? 'Volver a destinos' : 'Volver a mis pasajes'} onBack={() => {
          if (openedFromLink.current) { openedFromLink.current = false; setSection('search'); setTrackingTrip(null); }
          else window.history.back();
        }} />}
        {section === 'checkoutResult' && <CheckoutResultPage
          orderId={checkoutOrderId} kind={checkoutKind}
          onTickets={() => { setSection(session ? 'tickets' : 'account'); setAccountMode('login'); }}
          onSearch={() => { setCheckoutOrderId(''); setCheckoutKind('ticket'); setSection('search'); setStage('results'); setSelectedTrip(null); }}
        />}
      </main>

      <footer className="footer">
        <svg className="footer-wave" viewBox="0 0 1440 70" preserveAspectRatio="none" aria-hidden="true">
          <path fill="var(--green)" d="M0 38 C220 4 350 4 600 29 S1000 76 1440 18 V70 H0 Z" />
          <path fill="var(--ink)" d="M0 46 C220 12 350 12 600 37 S1000 84 1440 26 V70 H0 Z" />
        </svg>
        <div className="footer-brand">
          <button className="brand" onClick={goHome} aria-label="Pasajeros.ar, ir al inicio">
            <img className="brand-mark" src={logoMaleta} alt="" width="30" height="46" /><span>pasajeros<span className="brand-dot">.ar</span></span>
          </button>
          <span className="footer-tagline">Una forma más simple de viajar.</span>
        </div>
        <span className="footer-demo"><Icon name="info" size={15} /> Compras web en modo de prueba · hasta 4 pasajes por operación</span>
      </footer>
      <nav className="mobile-nav" aria-label="Navegación inferior">
        <button className={section === 'destinations' ? 'mobile-nav-item active' : 'mobile-nav-item'} onClick={() => navigate('destinations')}><Icon name="pin" size={20} /><span>Destinos</span></button>
        <button className={section === 'companies' ? 'mobile-nav-item active' : 'mobile-nav-item'} onClick={() => { setAuthMessage(''); setSection('companies'); }}><Icon name="bus" size={20} /><span>Empresas</span></button>
        <button className={section === 'passes' ? 'mobile-nav-item active' : 'mobile-nav-item'} onClick={() => navigate('passes')}><Icon name="ticket" size={20} /><span>Abonos</span></button>
        <button className={section === 'tickets' ? 'mobile-nav-item active' : 'mobile-nav-item'} onClick={() => navigate('tickets')}><Icon name="ticket" size={20} /><span>Mis pasajes</span></button>
        <button className={section === 'account' ? 'mobile-nav-item active' : 'mobile-nav-item'} onClick={() => navigate('account')}><Icon name="user" size={20} /><span>Cuenta</span></button>
      </nav>
    </div>
  );
}

function SearchResults(props) {
  const { places, placesLoading, origin, originInput, destination, destinationInput, date, passengerCount,
    sortBy, trips, busy, error, company, totalTrips, page, totalPages, onOrigin, onOriginInput,
    onDestination, onDestinationInput, onDate, onPassengerCount, onSort, onSearch, onSearchToDestinations, onChoose, onTrack,
    onClearCompany, onPage, listAll, searchResultsVisible, onPickPlace, onShowAllDestinations, companies } = props;
  const [searchEditing, setSearchEditing] = useState(false);
  const [selectedCompanies, setSelectedCompanies] = useState([]);
  const [selectedDepartureBands, setSelectedDepartureBands] = useState([]);
  const [priceLimit, setPriceLimit] = useState(null);
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  useEffect(() => {
    setSelectedCompanies([]);
    setSelectedDepartureBands([]);
    setPriceLimit(null);
    setOnlyAvailable(false);
  }, [origin, destination, date]);
  const popular = places.filter((place) => destinationPhoto(place.place_name));
  const listMode = Boolean(company) || listAll;
  const showResults = listMode || searchResultsVisible;
  const homeMode = !showResults;
  const originName = places.find((place) => place.place_id === origin)?.place_name;
  const destinationName = places.find((place) => place.place_id === destination)?.place_name;
  const resultCount = listMode ? totalTrips : trips.length;
  const firstResult = resultCount === 0 ? 0 : (page - 1) * COMPANY_TRIP_PAGE_SIZE + 1;
  const lastResult = Math.min(page * COMPANY_TRIP_PAGE_SIZE, resultCount);
  const priceValues = trips.map((trip) => Number(trip.price)).filter(Number.isFinite);
  const maxTripPrice = Math.max(1000, ...priceValues);
  const companyNames = [...new Set(trips.map((trip) => trip.company_name))];
  const departureBands = [
    { key: 'morning', label: 'Mañana (06:00 – 12:00)', test: (hour) => hour >= 6 && hour < 12 },
    { key: 'afternoon', label: 'Tarde (12:00 – 18:00)', test: (hour) => hour >= 12 && hour < 18 },
    { key: 'night', label: 'Noche (18:00 – 06:00)', test: (hour) => hour >= 18 || hour < 6 }
  ];
  const extras = useTripExtras(trips);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filteredTrips = trips.filter((trip) => {
    const hour = Number(formatTime(trip.scheduled_departure).slice(0, 2));
    return (!selectedCompanies.length || selectedCompanies.includes(trip.company_name))
      && (!selectedDepartureBands.length || selectedDepartureBands.some((band) => departureBands.find((item) => item.key === band)?.test(hour)))
      && (priceLimit == null || (trip.price != null && Number(trip.price) <= priceLimit))
      && (!onlyAvailable || (!trip.in_transit && Number(trip.available_seats) > 0));
  });
  const filtersActive = selectedCompanies.length > 0 || selectedDepartureBands.length > 0 || priceLimit != null || onlyAvailable;
  const resetFilters = () => {
    setSelectedCompanies([]);
    setSelectedDepartureBands([]);
    setPriceLimit(null);
    setOnlyAvailable(false);
  };
  const swap = () => { onOrigin(destination); onDestination(origin); };
  const searchForm = <section className="search-panel" aria-label="Buscar servicios">
    <form className="search-form" onSubmit={async (event) => {
      const succeeded = await (homeMode ? onSearchToDestinations(event) : onSearch(event));
      if (succeeded) setSearchEditing(false);
    }}>
      <label className="field location-field"><span className="field-label">Origen</span><span className="field-control"><Icon name="pin" size={18} /><PlaceInput label="Origen" value={originInput} onChange={onOriginInput} places={places} placeholder="Seleccioná origen" required={!company} disabled={placesLoading} /></span></label>
      <button className="swap-button" type="button" onClick={swap} aria-label="Intercambiar origen y destino"><Icon name="swap" size={18} /></button>
      <label className="field location-field"><span className="field-label">Destino</span><span className="field-control"><Icon name="pin" size={18} /><PlaceInput label="Destino" value={destinationInput} onChange={onDestinationInput} places={places} placeholder="Seleccioná destino" required={!company} disabled={placesLoading} /></span></label>
      <label className="field date-field"><span className="field-label">Fecha</span><span className="field-control"><Icon name="calendar" size={18} /><input aria-label="Fecha de viaje" type="date" min={TODAY} max={MAX_BOOKING_DATE} value={date} onChange={(event) => onDate(event.target.value)} required={!company} /></span></label>
      <div className="field passenger-field"><span className="field-label">Pasajeros</span><span className="field-control"><Icon name="user" size={18} /><Select ariaLabel="Cantidad de pasajeros" value={passengerCount} onChange={onPassengerCount} options={[1, 2, 3, 4].map((count) => ({ value: String(count), label: `${count} ${count === 1 ? 'pasajero' : 'pasajeros'}` }))} /></span></div>
      <button className="button button-primary search-button" type="submit" disabled={busy || placesLoading}>{busy ? 'Buscando...' : <><Icon name="search" size={20} /> Buscar Pasajes</>}</button>
    </form>
  </section>;
  return <>
    <div className={`home-top${homeMode ? '' : ' results-top'}`} style={{ '--hero-image': `url(${heroBus})` }}><div className="home-top-inner">
    {homeMode && <section className="hero">
      <div className="hero-copy"><span className="hero-kicker">Tu próximo viaje, más cerca</span><h1>Comprá tus pasajes<br className="desktop-hero-break" /> de forma <span>fácil, rápida<br className="desktop-hero-break" /> y segura</span></h1><p>Viajá tranquilo, nosotros te llevamos.</p></div>
    </section>}
    {homeMode && searchForm}
    {!homeMode && <section className="hero results-hero">
      <div className="hero-copy"><span className="hero-kicker">Tu próximo viaje, más cerca</span><h1>Comprá fácil, <span>viajá tranquilo</span></h1></div>
    </section>}
    </div></div>
    {homeMode && <ul className="trust-strip" aria-label="Compra segura">
      <li><Icon name="shield" size={38} /><div><strong>Compra 100% Segura</strong><span>Tus datos protegidos</span></div></li>
      <li><Icon name="card" size={38} /><div><strong>Pagá como quieras</strong><span>Mercado Pago y más</span></div></li>
      <li><Icon name="headset" size={38} /><div><strong>Atención Personalizada</strong><span>Estamos para ayudarte</span></div></li>
      <li><Icon name="checkCircle" size={38} /><div><strong>Empresas Verificadas</strong><span>Viajá con confianza</span></div></li>
    </ul>}
    {homeMode && <ul className="feature-row" aria-label="Beneficios">
      <li><Icon name="bolt" size={38} /><div><strong>Reserva en segundos</strong><span>Sin complicaciones</span></div></li>
      <li><Icon name="ticket" size={38} /><div><strong>Tus pasajes al instante</strong><span>Por email y en tu celular</span></div></li>
      <li><Icon name="pin" size={38} /><div><strong>Seguimiento en tiempo real</strong><span>Conocé el estado de tu viaje</span></div></li>
      <li><Icon name="headset" size={38} /><div><strong>Soporte 24/7</strong><span>Siempre disponibles</span></div></li>
    </ul>}
    {company && <div className="company-filter-banner" role="status">
      <span>Mostrando pasajes de <strong>{company.company_name}</strong></span>
      <button className="text-button" onClick={onClearCompany}>Ver todas las empresas</button>
    </div>}
    {error && <Notice kind="error">{error}</Notice>}
    {showResults && <PurchaseProgress currentStep={2} steps={['Origen y destino', 'Seleccioná tu viaje', 'Tus datos y pago']} />}
    {!homeMode && <div className="search-summary">
      <div><strong>{listAll ? 'Próximas salidas' : `${originName ?? (company ? 'Todos los orígenes' : 'Origen')} → ${destinationName ?? (company ? 'Todos los destinos' : 'Destino')}`}</strong>
        <span>{date ? formatDate(date) : 'Próximas fechas disponibles'} · {passengerCount} {passengerCount === '1' ? 'pasajero' : 'pasajeros'}</span>
      </div>
      <button type="button" className="button button-secondary" onClick={() => setSearchEditing((current) => !current)}>{searchEditing ? 'Cerrar búsqueda' : 'Modificar búsqueda'}</button>
    </div>}
    {!homeMode && searchEditing && <div className="results-search-edit">{searchForm}</div>}
    {showResults && <div className={`content-grid${listMode ? ' list-mode' : ''}`}>
      {!listMode && <aside className={`results-filters${filtersOpen ? ' is-open' : ''}`} aria-label="Filtros de viajes">
        <h3><button type="button" className="filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}><Icon name="filter" size={18} />Filtros<Icon name="chevron" size={16} /></button></h3>
        <fieldset><legend>Empresa</legend>
          <label><input type="checkbox" checked={selectedCompanies.length === 0} onChange={() => setSelectedCompanies([])} />Todas las empresas</label>
          {companyNames.map((name) => <label key={name}><input type="checkbox" checked={selectedCompanies.includes(name)} onChange={() => setSelectedCompanies((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name])} />{name}</label>)}
        </fieldset>
        <fieldset><legend>Horario de salida</legend>
          {departureBands.map((band) => <label key={band.key}><input type="checkbox" checked={selectedDepartureBands.includes(band.key)} onChange={() => setSelectedDepartureBands((current) => current.includes(band.key) ? current.filter((item) => item !== band.key) : [...current, band.key])} />{band.label}</label>)}
        </fieldset>
        <fieldset><legend>Precio máximo</legend>
          <label className="price-filter"><span>{formatPrice(priceLimit ?? maxTripPrice)}</span><input type="range" min="0" max={maxTripPrice} step="100" value={priceLimit ?? maxTripPrice} onChange={(event) => setPriceLimit(Number(event.target.value))} /></label>
        </fieldset>
        <label className="available-filter"><input type="checkbox" checked={onlyAvailable} onChange={(event) => setOnlyAvailable(event.target.checked)} />Solo con lugares disponibles</label>
        <button className="clear-filters" type="button" onClick={resetFilters} disabled={!filtersActive}>Limpiar filtros</button>
      </aside>}
      <section className="results-section">
        <div className="section-heading"><div><h2>{listAll ? 'Próximas salidas' : 'Servicios disponibles'}</h2></div>
          {!listMode && <div className="sort-control"><span>Ordenar por</span><Select ariaLabel="Ordenar servicios" value={sortBy} onChange={onSort} options={[{ value: 'recommended', label: 'Horario' }, { value: 'price', label: 'Menor precio' }]} /></div>}
        </div>
        <div className="results-count">{listMode ? resultCount : filteredTrips.length} {listMode ? 'viajes' : 'servicios'} encontrados <span>{listMode && resultCount > 0 ? `Mostrando ${firstResult}–${lastResult} de ${resultCount}` : filtersActive ? `de ${resultCount} según tus filtros` : 'Precios por pasajero'}</span></div>
        {busy && <p className="loading-state">Buscando salidas disponibles...</p>}
        {!busy && filteredTrips.length === 0 && <div className="empty-search"><Icon name="search" size={24} /><h3>{resultCount > 0 ? 'No hay viajes con esos filtros' : listMode ? 'No encontramos salidas' : origin && destination ? 'No encontramos servicios para esta ruta' : 'Completá la búsqueda'}</h3><p>{resultCount > 0 ? 'Quitá algún filtro o elegí otra opción.' : listMode ? 'Probá cambiando la fecha o los filtros de búsqueda.' : origin && destination ? 'Probá con otra fecha o revisá más tarde; solo mostramos servicios publicados por las empresas.' : 'Elegí un origen, un destino y una fecha para consultar los servicios.'}</p></div>}
        <div className="trip-list">{filteredTrips.map((trip) => <TripCard key={trip.trip_id} trip={trip} extra={extras[trip.trip_id]} companies={companies} onChoose={onChoose} onTrack={onTrack} />)}</div>
        {listMode && <Pagination page={page} totalPages={totalPages} onPage={onPage} disabled={busy} />}
        <div className="trust-row"><span><Icon name="shield" size={16} /> Consulta directa al sistema de viajes</span><span><Icon name="ticket" size={16} /> Pasajes vinculados a tu cuenta</span><span><Icon name="info" size={16} /> Checkout seguro en modo de prueba</span></div>
      </section>
      <aside className="aside-card"><div className="aside-icon"><Icon name="ticket" size={21} /></div><h3>Tu viaje, en un solo lugar</h3><p>Consultá tus pasajes desde tu cuenta y seguí la unidad durante el viaje.</p><div className="aside-divider" /><div className="aside-note"><Icon name="shield" size={16} /><span>Las compras se prueban con Mercado Pago en modo test y dependen de la conexión de cada empresa.</span></div></aside>
    </div>}
    {homeMode && popular.length > 0 && <section className="popular-destinations" aria-label="Destinos populares">
      <div className="popular-head"><h2>Destinos populares</h2><button className="view-all-destinations" onClick={onShowAllDestinations}>Ver todos los destinos <Icon name="arrow" size={15} /></button></div>
      <DestinationCards places={popular} onPick={onPickPlace} Icon={Icon} />
    </section>}
  </>;
}

function DestinationTripResults({ trips, totalTrips, page, totalPages, loading, companies, places, filters, originName, destinationName, passengerCount, onPassengerCount, onFilter, onPage, onChoose, onTrack }) {
  const [draftFilters, setDraftFilters] = useState(filters);
  const extras = useTripExtras(trips);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showAllCompanies, setShowAllCompanies] = useState(false);
  const [searchEditing, setSearchEditing] = useState(false);
  const [originInput, setOriginInput] = useState('');
  const [destinationInput, setDestinationInput] = useState('');
  const [routeError, setRouteError] = useState('');
  useEffect(() => {
    setDraftFilters(filters);
    setOriginInput(places.find((place) => place.place_id === filters.fromPlace) ? placeLabel(places.find((place) => place.place_id === filters.fromPlace)) : '');
    setDestinationInput(places.find((place) => place.place_id === filters.toPlace) ? placeLabel(places.find((place) => place.place_id === filters.toPlace)) : '');
  }, [filters, places]);
  const updateFilter = (key, value) => setDraftFilters((current) => ({ ...current, [key]: value }));
  const selectedOrigin = places.find((place) => place.place_id === filters.fromPlace);
  const selectedDestination = places.find((place) => place.place_id === filters.toPlace);
  const firstResult = totalTrips === 0 ? 0 : (page - 1) * COMPANY_TRIP_PAGE_SIZE + 1;
  const lastResult = Math.min(page * COMPANY_TRIP_PAGE_SIZE, totalTrips);
  const applyFilters = (event) => {
    event.preventDefault();
    onFilter(draftFilters);
  };
  const clearFilters = () => {
    setDraftFilters(NO_DESTINATION_FILTERS);
    setOriginInput('');
    setDestinationInput('');
    setRouteError('');
    onFilter(NO_DESTINATION_FILTERS);
  };
  const applyRouteSearch = (event) => {
    event.preventDefault();
    const origin = findPlaceByInput(originInput, places);
    const destination = findPlaceByInput(destinationInput, places);
    if (originInput.trim() && !origin) {
      setRouteError('Elegí un origen de la lista o escribí el nombre completo.');
      return;
    }
    if (destinationInput.trim() && !destination) {
      setRouteError('Elegí un destino de la lista o escribí el nombre completo.');
      return;
    }
    setRouteError('');
    onFilter({
      ...draftFilters,
      fromPlace: origin?.place_id ?? '',
      toPlace: destination?.place_id ?? ''
    });
    setSearchEditing(false);
  };
  const closeRouteSearch = () => {
    setDraftFilters(filters);
    setOriginInput(selectedOrigin ? placeLabel(selectedOrigin) : '');
    setDestinationInput(selectedDestination ? placeLabel(selectedDestination) : '');
    setRouteError('');
    setSearchEditing(false);
  };
  const adjustPassengerCount = (change) => {
    onPassengerCount(String(Math.max(1, Math.min(4, Number(passengerCount) + change))));
  };

  return <div className="content-grid destinations-results">
    <form className={`results-filters destinations-filter-form${filtersOpen ? ' is-open' : ''}`} aria-label="Filtros de viajes" onSubmit={applyFilters}>
      <h3><button type="button" className="filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}><Icon name="filter" size={18} />Filtros<Icon name="chevron" size={16} /></button></h3>
      <div className="destination-passenger-filter">
        <span>Pasajeros</span>
        <div className="destination-passenger-stepper" role="group" aria-label="Cantidad de pasajeros">
          <button type="button" aria-label="Un pasajero menos" disabled={Number(passengerCount) <= 1} onClick={() => adjustPassengerCount(-1)}>−</button>
          <output>{passengerCount}</output>
          <button type="button" aria-label="Un pasajero más" disabled={Number(passengerCount) >= 4} onClick={() => adjustPassengerCount(1)}>+</button>
        </div>
      </div>
      <fieldset className="destination-company-options">
        <legend>Empresa</legend>
        <label><input type="checkbox" checked={!draftFilters.companyId} onChange={() => updateFilter('companyId', '')} />Todas las empresas</label>
        {(showAllCompanies ? companies : companies.slice(0, 4)).map((company) => (
          <label key={company.company_id}>
            <input type="checkbox" checked={draftFilters.companyId === company.company_id} onChange={() => updateFilter('companyId', draftFilters.companyId === company.company_id ? '' : company.company_id)} />
            <CompanyLogo name={company.company_name} logoPath={company.logo_path} />{company.company_name}
          </label>
        ))}
        {companies.length > 4 && <button className="text-button destination-company-more" type="button" onClick={() => setShowAllCompanies((shown) => !shown)}>{showAllCompanies ? 'Ver menos' : 'Ver más'}</button>}
      </fieldset>
      <fieldset className="destination-class-options">
        <legend>Tipo de servicio</legend>
        {SERVICE_CLASS_OPTIONS.map((name) => (
          <label key={name}>
            <input type="checkbox" checked={draftFilters.seatClasses.includes(name)} onChange={(event) => updateFilter('seatClasses', event.target.checked ? [...draftFilters.seatClasses, name] : draftFilters.seatClasses.filter((item) => item !== name))} />
            {name}
          </label>
        ))}
      </fieldset>
      <button className="button button-primary destination-filter-submit" type="submit" disabled={loading}>Aplicar filtros</button>
      <button className="clear-filters" type="button" onClick={clearFilters} disabled={loading}>Limpiar filtros</button>
    </form>
    <section className="results-section" aria-label="Viajes disponibles">
      <PurchaseProgress currentStep={2} steps={['Origen y destino', 'Seleccioná tu viaje', 'Tus datos y pago']} />
      <div className="search-summary destination-search-summary">
        <div>
          <strong><Icon name="pin" size={17} />{originName} <Icon name="arrow" size={15} /> {destinationName}</strong>
          <span><Icon name="calendar" size={15} />{filters.date ? formatDate(filters.date) : 'Todas las fechas'} · {passengerCount} {passengerCount === '1' ? 'pasajero' : 'pasajeros'}</span>
        </div>
        <button type="button" className="button button-secondary" aria-expanded={searchEditing} onClick={() => searchEditing ? closeRouteSearch() : setSearchEditing(true)}>{searchEditing ? 'Cerrar búsqueda' : 'Modificar búsqueda'}</button>
      </div>
      {searchEditing && <form className="destination-route-form" aria-label="Modificar búsqueda" onSubmit={applyRouteSearch}>
        <div className="destination-filter-control"><span>Origen</span><PlaceInput label="Nuevo origen" value={originInput} onChange={(value) => { setOriginInput(value); setRouteError(''); }} places={places} placeholder="Todos los orígenes" inputClassName="destination-place-input" /></div>
        <div className="destination-filter-control"><span>Destino</span><PlaceInput label="Nuevo destino" value={destinationInput} onChange={(value) => { setDestinationInput(value); setRouteError(''); }} places={places} placeholder="Todos los destinos" inputClassName="destination-place-input" /></div>
        <div className="destination-filter-control"><span>Fecha</span><input aria-label="Fecha" type="date" min={TODAY} max={MAX_BOOKING_DATE} value={draftFilters.date} onChange={(event) => updateFilter('date', event.target.value)} /></div>
        <button className="button button-primary" type="submit" disabled={loading}>Buscar viajes</button>
        <button className="button button-secondary" type="button" onClick={closeRouteSearch}>Cancelar</button>
        {routeError && <p className="destination-route-error" role="alert">{routeError}</p>}
      </form>}
      <div className="section-heading"><div><h2>Viajes disponibles</h2>
        <p className="route-summary">{selectedOrigin?.place_name ?? 'Todos los orígenes'} <Icon name="arrow" size={15} /> {selectedDestination?.place_name ?? 'Todos los destinos'} · {filters.companyId ? companies.find((company) => company.company_id === filters.companyId)?.company_name ?? 'Empresa seleccionada' : 'Todas las empresas'}{filters.date ? ` · ${formatDate(filters.date)}` : ''}</p>
      </div></div>
      <div className="results-count">{totalTrips} {totalTrips === 1 ? 'viaje encontrado' : 'viajes encontrados'} <span>{totalTrips > 0 ? `Mostrando ${firstResult}–${lastResult} · Página ${page} de ${totalPages}` : 'El resultado incluye todas las páginas y empresas disponibles.'}</span></div>
      {loading && <p className="loading-state">Buscando viajes...</p>}
      {!loading && trips.length === 0 && <div className="empty-search"><Icon name="search" size={24} /><h3>{totalTrips ? 'No encontramos viajes' : 'No hay viajes para estos filtros'}</h3><p>Probá con otro origen, destino, empresa o fecha.</p></div>}
      <div className="trip-list destination-trips">{trips.map((trip) => <TripCard key={trip.trip_id} trip={trip} extra={extras[trip.trip_id]} companies={companies} onChoose={onChoose} onTrack={onTrack} />)}</div>
      <Pagination page={page} totalPages={totalPages} onPage={onPage} disabled={loading} />
    </section>
  </div>;
}

function AccountMenu({ session, section, onNavigate, onLogout }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const go = (target) => { setOpen(false); onNavigate(target); };
  if (!session) return <button className={section === 'account' ? 'account-button active' : 'account-button'} onClick={() => onNavigate('account')}><Icon name="user" size={18} />Ingresar</button>;
  return <div className="account-menu" ref={ref}>
    <button className={open || section === 'account' ? 'account-button active' : 'account-button'} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="user" size={18} />Mi cuenta<Icon name="chevron" size={16} /></button>
    {open && <div className="account-dropdown" role="menu">
      <button role="menuitem" onClick={() => go('tickets')}>Mis pasajes</button>
      <button role="menuitem" onClick={() => go('passes')}>Abonos</button>
      <button role="menuitem" onClick={() => go('companies')}>Empresas</button>
      <button role="menuitem" onClick={() => go('account')}>Mi perfil</button>
      <button role="menuitem" className="danger" onClick={() => { setOpen(false); onLogout(); }}>Cerrar sesión</button>
    </div>}
  </div>;
}

function Pagination({ page, totalPages, onPage, disabled }) {
  if (totalPages <= 1) return null;
  const visiblePages = totalPages <= 7
    ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : page <= 4
      ? [1, 2, 3, 4, 5, '...', totalPages]
      : page >= totalPages - 3
        ? [1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages]
        : [1, '...', page - 1, page, page + 1, '...', totalPages];
  return <nav className="trip-pagination" aria-label="Páginas de viajes">
    <button type="button" aria-label="Página anterior" onClick={() => onPage(page - 1)} disabled={disabled || page === 1}>‹</button>
    {visiblePages.map((item, index) => item === '...'
      ? <span key={`ellipsis-${index}`} aria-hidden="true">…</span>
      : <button
        type="button"
        key={item}
        aria-label={`Página ${item}`}
        aria-current={page === item ? 'page' : undefined}
        className={page === item ? 'active' : ''}
        onClick={() => onPage(item)}
        disabled={disabled}
      >{item}</button>)}
    <button type="button" aria-label="Página siguiente" onClick={() => onPage(page + 1)} disabled={disabled || page === totalPages}>›</button>
  </nav>;
}

// logo de la empresa (o sus iniciales si no cargó uno), igual en el directorio y en abonos
function CompanyLogo({ name, logoPath }) {
  const logoUrl = logoPath ? supabase.storage.from('company-logos').getPublicUrl(logoPath).data.publicUrl : '';
  const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toLocaleUpperCase('es-AR');
  return <span className="company-card-logo">
    <span aria-hidden="true">{initials}</span>
    {logoUrl && <img src={logoUrl} alt={`Logo de ${name}`} loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
  </span>;
}

function CompaniesPage({ companies, loading, error, search, onSearch, onSelect, onCopyLink }) {
  const contacts = useCompanyContacts();
  const filteredCompanies = companies.filter((company) =>
    normalizeText(company.company_name).includes(normalizeText(search)));
  return <section className="companies-page">
    <div className="page-top has-filters">
    <div className="companies-heading">
      <span className="eyebrow muted-eyebrow">EMPRESAS DE VIAJE</span>
      <h1>Elegí con quién viajar.</h1>
      <p>Buscá una empresa para ver únicamente sus servicios y compartir su página.</p>
    </div>
    <div className="page-filters"><label className="company-search">
      <Icon name="search" size={18} />
      <input type="search" value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Buscar empresa..." aria-label="Buscar empresa" />
    </label></div>
    </div>
    {error && <Notice kind="error">{error}</Notice>}
    {loading && <p className="loading-state">Cargando empresas...</p>}
    {!loading && filteredCompanies.length === 0 && <div className="empty-search"><Icon name="bus" size={24} /><h3>{search ? 'No encontramos esa empresa' : 'Todavía no hay empresas disponibles'}</h3><p>Probá con otro nombre o volvé más tarde.</p></div>}
    <div className="company-directory-grid">
      {filteredCompanies.map((company) => {
        return <article className="company-directory-card" key={company.company_id}>
          <button className="company-card-link" onClick={() => onSelect(company)}>
            <CompanyLogo name={company.company_name} logoPath={company.logo_path} />
            <strong>{company.company_name}</strong>
            <span>Ver sus pasajes <Icon name="arrow" size={15} /></span>
          </button>
          <p className="company-contact">{contactText(contacts.find((c) => c.company_id === company.company_id)) || 'Sin datos de contacto cargados'}</p>
          <button className="company-share-button" onClick={() => onCopyLink(company)}>Copiar enlace para compartir</button>
        </article>;
      })}
    </div>
  </section>;
}

const durationText = (from, to) => {
  const minutes = Math.round((new Date(to) - new Date(from)) / 60000);
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  const h = Math.floor(minutes / 60); const m = minutes % 60;
  return h ? `${h} h${m ? ` ${String(m).padStart(2, '0')} min` : ''}` : `${m} min`;
};

// Llegada, paradas y clases de asiento de cada viaje de la lista (se piden aparte; si falla, la fila se ve sin esos datos).
function useTripExtras(trips) {
  const [extras, setExtras] = useState({});
  const key = trips.map((trip) => `${trip.trip_id}:${trip.from_stop_id}:${trip.to_stop_id}`).join('|');
  useEffect(() => {
    if (trips.length === 0) return undefined;
    let active = true;
    void supabase.rpc('public_trip_extras', {
      p_trips: trips.map((trip) => trip.trip_id), p_from_stops: trips.map((trip) => trip.from_stop_id), p_to_stops: trips.map((trip) => trip.to_stop_id)
    }).then(({ data, error }) => {
      if (!active || error) return;
      setExtras((current) => ({ ...current, ...Object.fromEntries((data ?? []).map((row) => [row.trip_id, row])) }));
    });
    return () => { active = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return extras;
}

function TripCard({ trip, extra, companies = [], onChoose, onTrack }) {
  const fewSeats = !trip.in_transit && trip.available_seats <= 5;
  const company = companies.find((item) => item.company_name === trip.company_name);
  const arrival = extra?.arrival_at;
  const duration = arrival ? durationText(trip.scheduled_departure, arrival) : '';
  const classNamesList = (extra?.seat_classes ?? []).map((name) => seatClassNames[name] ?? name);
  const stopsText = extra ? (extra.stops_between === 0 ? 'Directo' : `${extra.stops_between} ${extra.stops_between === 1 ? 'parada' : 'paradas'}`) : '';
  return <article className="trip-row">
    <div className="tr-company"><CompanyLogo name={trip.company_name} logoPath={company?.logo_path} /><small>Servicio {trip.service_code}</small></div>
    <div className="tr-leg"><strong>{formatTime(trip.scheduled_departure)}</strong><span>{trip.from_stop_name}</span><small>{formatDate(departureDay(trip))}</small></div>
    <div className="tr-duration"><Icon name="bus" size={22} /><span><b>{duration || '—'}</b><small>{stopsText}</small></span></div>
    <div className="tr-leg"><strong>{arrival ? formatTime(arrival) : '—'}</strong><span>{trip.to_stop_name}</span></div>
    <ul className="tr-classes" aria-label="Tipo de servicio">{classNamesList.map((name) => <li key={name}><Icon name="seat" size={15} />{name}</li>)}{(extra?.amenities ?? []).filter((key) => AMENITY_LABELS[key]).map((key) => <li key={key}><Icon name={AMENITY_LABELS[key][1]} size={15} />{AMENITY_LABELS[key][0]}</li>)}</ul>
    <div className="tr-price">
      <strong>{formatPrice(trip.price)}</strong><span>por pasajero</span>
      {trip.in_transit ? <em className="trip-in-transit">En viaje</em> : <em className={fewSeats ? 'few' : ''}>{trip.available_seats === 1 ? 'Queda 1 lugar' : `Quedan ${trip.available_seats} lugares`}</em>}
    </div>
    <div className="tr-actions">{trip.in_transit ? null : <button className="button button-primary tr-select" onClick={() => onChoose(trip)}>Seleccionar <Icon name="chevron" size={16} /></button>}<button className="button button-secondary track-button" onClick={() => onTrack(trip.trip_id)} aria-label={`Seguir en vivo el servicio ${trip.service_code}`}><Icon name="track" size={17} /></button></div>
  </article>;
}

function PurchaseProgress({ currentStep, steps }) {
  return <ol className="purchase-progress" aria-label="Progreso de compra">
    {steps.map((step, index) => {
      const stepNumber = index + 1;
      const state = stepNumber < currentStep ? 'complete' : stepNumber === currentStep ? 'active' : '';
      return <li key={step} className={state} aria-current={stepNumber === currentStep ? 'step' : undefined}>
        <span className="purchase-step-number">{stepNumber < currentStep ? <Icon name="checkCircle" size={18} /> : stepNumber}</span>
        <span>{step}</span>
      </li>;
    })}
  </ol>;
}

function CheckoutPage({ step, onStep, companies = [], trip, stops, stopsBusy, seats, seatsBusy, boardingStop, alightingStop, selectedSeats, passengerCount, error, session, paymentBusy, onLogin, onStartPayment, onUsePass, onBoarding, onAlighting, onToggleSeat, onPassengerCount, onBack }) {
  const [phone, setPhone] = useState('');
  const [additionalPassengers, setAdditionalPassengers] = useState([]);
  const [primaryPassenger, setPrimaryPassenger] = useState({ first_name: '', last_name: '', dni: '', birth_date: '' });
  // Fila = posición de la fila entre las que tienen asientos del mismo piso (la fila del chofer no cuenta).
  const seatRowNumber = (seat) => [...new Set(seats.filter((cell) => cell.cell_kind === 'seat' && Number(cell.floor) === Number(seat.floor)).map((cell) => Number(cell.row_idx)))].sort((a, b) => a - b).indexOf(Number(seat.row_idx)) + 1;
  useEffect(() => { window.scrollTo({ top: 0 }); }, [step]);
  useEffect(() => { if (step === 3 && selectedSeats.length !== passengerCount) onStep(2); }, [step, selectedSeats.length, passengerCount]);
  const [profileLoadError, setProfileLoadError] = useState('');
  const [myPasses, setMyPasses] = useState([]);
  const [passId, setPassId] = useState('');
  const [payWithPass, setPayWithPass] = useState(false);
  const [tripDayType, setTripDayType] = useState('');
  useEffect(() => {
    let active = true;
    setTripDayType('');
    void supabase.rpc('trip_day_type', { p_trip: trip.trip_id }).then(({ data }) => { if (active && data) setTripDayType(data); });
    return () => { active = false; };
  }, [trip.trip_id]);
  useEffect(() => {
    if (!session?.user?.id) { setMyPasses([]); return undefined; }
    let active = true;
    void supabase.rpc('passenger_my_passes').then(({ data }) => { if (active) setMyPasses(data ?? []); });
    return () => { active = false; };
  }, [session?.user?.id]);
  useEffect(() => {
    let active = true;
    const metadata = session?.user?.user_metadata ?? {};
    setPrimaryPassenger({
      first_name: metadata.first_name ?? '',
      last_name: metadata.last_name ?? '',
      dni: metadata.dni ?? '',
      birth_date: metadata.birth_date ?? ''
    });
    setProfileLoadError('');
    if (!session?.user?.id) return undefined;
    void supabase.from('passenger_profiles')
      .select('first_name,last_name,dni,birth_date')
      .eq('user_id', session.user.id)
      .maybeSingle()
      .then(({ data, error: resultError }) => {
        if (!active) return;
        if (resultError) {
          setProfileLoadError(errorText(resultError));
          return;
        }
        if (data) setPrimaryPassenger(data);
      });
    return () => { active = false; };
  }, [session?.user?.id]);
  useEffect(() => {
    setAdditionalPassengers((current) => Array.from(
      { length: Math.max(0, passengerCount - 1) },
      (_, index) => current[index] ?? { passenger_name: '', passenger_dni: '', passenger_email: '' }
    ));
  }, [passengerCount]);
  const originStops = stops.filter((stop) => stop.place_id === trip.origin_place_id
    && stops.some((destination) => destination.place_id === trip.destination_place_id
      && destination.stop_position > stop.stop_position));
  const destinationStops = stops.filter((stop) => stop.place_id === trip.destination_place_id);
  const boardingPosition = stops.find((stop) => stop.stop_id === boardingStop)?.stop_position ?? -1;
  const availableDestinations = destinationStops.filter((stop) => stop.stop_position > boardingPosition);
  const selectedDestinationIsValid = availableDestinations.some((stop) => stop.stop_id === alightingStop);
  const total = selectedSeats.every((seat) => seat.price != null) ? selectedSeats.reduce((sum, seat) => sum + Number(seat.price), 0) : null;
  const selectedPlace = (id) => stops.find((stop) => stop.stop_id === id);
  const primaryEmail = session?.user?.email ?? '';
  const primaryPassengerComplete = primaryPassenger.first_name.trim().length >= 2
    && primaryPassenger.last_name.trim().length >= 2
    && /^[0-9]{7,10}$/.test(primaryPassenger.dni.trim())
    && Boolean(primaryPassenger.birth_date);
  const extrasComplete = additionalPassengers.length === passengerCount - 1
    && additionalPassengers.every((passenger) =>
      passenger.passenger_name.trim().length >= 2
      && /^[0-9]{7,10}$/.test(passenger.passenger_dni.trim())
      && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(passenger.passenger_email.trim()));
  // abonos que sirven para este viaje: misma empresa, mismo par de localidades (en cualquier sentido), con viajes y sin vencer
  const usablePasses = myPasses.filter((pass) => pass.usable && pass.company_name === trip.company_name
    && (!tripDayType || (pass.day_types ?? []).includes(tripDayType))
    && ((pass.place_a === trip.origin_place_id && pass.place_b === trip.destination_place_id)
      || (pass.place_b === trip.origin_place_id && pass.place_a === trip.destination_place_id)));
  const chosenPass = usablePasses.find((pass) => pass.pass_id === passId) ?? usablePasses[0];
  // con varios pasajes, el titular puede viajar con el abono y se pagan los demás con Mercado Pago
  const groupPass = payWithPass && passengerCount > 1 && chosenPass ? chosenPass : null;
  const totalToPay = total == null ? null : total - (groupPass ? Number(selectedSeats[0]?.price ?? 0) : 0);
  const updateAdditionalPassenger = (index, field, value) => {
    setAdditionalPassengers((current) => current.map((passenger, passengerIndex) =>
      passengerIndex === index ? { ...passenger, [field]: value } : passenger));
  };
  return <section className="flow-page">
    <div className="page-top">
    <button className="back-button" onClick={step === 2 ? onBack : () => onStep(2)}><Icon name="back" size={18} /> {step === 2 ? 'Volver a los servicios' : 'Volver a elegir asientos'}</button>
    <div className="flow-heading"><span className="eyebrow muted-eyebrow">DETALLES DEL VIAJE</span><h1>{step === 2 ? 'Elegí tus asientos' : 'Confirmá y pagá'}</h1><p>La reserva se mantiene durante 10 minutos mientras completás el pago de prueba.</p></div>
    </div>
    <PurchaseProgress currentStep={step} steps={['Seleccioná tu viaje', 'Elegí tus asientos', 'Confirmá y pagá']} />
    {error && <Notice kind="error">{error}</Notice>}
    {step === 2 ? <div className="seat-step">
      <div className="trip-info-card">
        <div className="trip-info-company"><CompanyLogo name={trip.company_name} logoPath={companies.find((item) => item.company_name === trip.company_name)?.logo_path} /></div>
        <div className="trip-info-main">
          <strong>{trip.origin_place_name} <Icon name="arrow" size={17} /> {trip.destination_place_name}</strong>
          <span>{formatLongDate(trip.scheduled_departure)}</span>
          <small><span><Icon name="clock" size={15} /> {formatTime(trip.scheduled_departure)}</span><span><Icon name="bus" size={15} /> Servicio {trip.service_code}</span></small>
        </div>
        <div className="trip-info-price"><span>Precio por pasajero</span><strong>{formatPrice(trip.price)}</strong></div>
      </div>
      <div className="seat-step-grid">
        <div className="form-card seat-card">
        {stopsBusy ? <p className="loading-state">Cargando paradas...</p> : <>
          <div className="stop-fields">
            <div className="input-field"><span>Parada de ascenso</span><Select ariaLabel="Parada de ascenso" placeholder="Elegí una parada" required value={boardingStop} disabled={originStops.length === 0} onChange={(next) => {
              onBoarding(next);
              const nextFrom = stops.find((stop) => stop.stop_id === next)?.stop_position ?? -1;
              const validDestinations = destinationStops.filter((stop) => stop.stop_position > nextFrom);
              if (!validDestinations.some((stop) => stop.stop_id === alightingStop)) onAlighting(validDestinations[0]?.stop_id ?? '');
            }} options={originStops.map((stop) => ({ value: stop.stop_id, label: `${stop.stop_position}. ${stop.stop_name}` }))} /></div>
            <div className="input-field"><span>Parada de descenso</span><Select ariaLabel="Parada de descenso" placeholder="Elegí una parada" required value={selectedDestinationIsValid ? alightingStop : ''} disabled={availableDestinations.length === 0} onChange={onAlighting} options={availableDestinations.map((stop) => ({ value: stop.stop_id, label: `${stop.stop_position}. ${stop.stop_name}` }))} /></div>
          </div>
          {seatsBusy ? <p className="loading-state">Consultando asientos para este tramo...</p> : <SeatPicker seats={seats} selectedSeats={selectedSeats} passengerCount={passengerCount} onToggle={onToggleSeat} onPassengerCount={onPassengerCount} />}
        </>}
        {selectedSeats.some((seat) => seat.price == null) && <Notice kind="warning">No hay una tarifa publicada para el tramo y la clase de asiento seleccionados.</Notice>}
        </div>
        <aside className="seat-side">
          <div className="seat-side-card">
            <h2><Icon name="ticket" size={20} /> Tus asientos</h2>
            {selectedSeats.length === 0 ? <p className="seat-side-empty">Todavía no elegiste asientos. Tocá un lugar libre en el plano.</p> : <ul>{selectedSeats.map((seat) => <li key={seat.cell_id}><i aria-hidden="true" /><span>Fila {seatRowNumber(seat)} - Asiento {seat.seat_label}<small>{seatClassNames[seat.seat_class] ?? seat.seat_class ?? 'Estándar'} · {formatPrice(seat.price)}</small></span><button type="button" aria-label={`Quitar el asiento ${seat.seat_label}`} onClick={() => onToggleSeat(seat)}>×</button></li>)}</ul>}
            <p className="seat-side-count">{selectedSeats.length} de {passengerCount} {passengerCount === 1 ? 'lugar' : 'lugares'}</p>
          </div>
          <div className="seat-side-card seat-side-total">
            <span>Total a pagar</span>
            <strong>{selectedSeats.length === passengerCount && total != null ? formatPrice(total) : '—'}</strong>
            <button className="button button-primary" type="button" disabled={selectedSeats.length !== passengerCount || selectedSeats.some((seat) => seat.price == null) || !selectedDestinationIsValid || seatsBusy || stopsBusy} onClick={() => onStep(3)}>Continuar <Icon name="arrow" size={17} /></button>
          </div>
          <button type="button" className="seat-side-back" onClick={onBack}><Icon name="back" size={16} /> Volver a la selección de servicios</button>
          <div className="secure-box"><Icon name="shield" size={22} /><span><strong>Transacción segura</strong><small>Tus datos y tu compra están protegidos</small></span></div>
        </aside>
      </div>
    </div> : <div className="checkout-grid">
      <div className="form-card">
        <div className="form-card-heading"><span className="step-number">1</span><div><h2>{trip.company_name} · Servicio {trip.service_code}</h2><p>{formatDate(departureDay(trip))} · Sale {formatTime(trip.scheduled_departure)}</p></div></div>
        {selectedSeats.some((seat) => seat.price == null) && <Notice kind="warning">No hay una tarifa publicada para el tramo y la clase de asiento seleccionados.</Notice>}
        <div className="passenger-form-block">
          <h3>Pasajero 1 · Titular de la cuenta{selectedSeats[0] ? ` · Asiento ${selectedSeats[0].seat_label}` : ''}</h3>
          <div className="form-fields">
            <label className="input-field"><span>Nombre</span><input autoComplete="given-name" value={primaryPassenger.first_name} onChange={(event) => setPrimaryPassenger({ ...primaryPassenger, first_name: event.target.value })} maxLength={80} required placeholder="Tu nombre" /></label>
            <label className="input-field"><span>Apellido</span><input autoComplete="family-name" value={primaryPassenger.last_name} onChange={(event) => setPrimaryPassenger({ ...primaryPassenger, last_name: event.target.value })} maxLength={80} required placeholder="Tu apellido" /></label>
            <label className="input-field"><span>DNI</span><input inputMode="numeric" autoComplete="off" value={primaryPassenger.dni} onChange={(event) => setPrimaryPassenger({ ...primaryPassenger, dni: event.target.value.replace(/\D/g, '').slice(0, 10) })} required placeholder="7 a 10 números" /></label>
            <label className="input-field"><span>Fecha de nacimiento</span><input type="date" min="1900-01-01" max={TODAY} value={primaryPassenger.birth_date} onChange={(event) => setPrimaryPassenger({ ...primaryPassenger, birth_date: event.target.value })} required /></label>
            <label className="input-field full-width"><span>Correo</span><input value={primaryEmail} readOnly placeholder="Ingresá a tu cuenta" /></label>
          </div>
          <p className="muted profile-edit-hint">
            Podés corregir estos datos; se guardarán en tu perfil antes de iniciar el pago.
            {!primaryPassengerComplete && ' Completá nombre, apellido, DNI y fecha de nacimiento para continuar.'}
          </p>
          {profileLoadError && <Notice kind="warning">No pudimos cargar el perfil guardado. Completá los datos y los actualizaremos al continuar. {profileLoadError}</Notice>}
          <label className="input-field" style={{ marginTop: 14 }}><span>Teléfono de contacto (para todos los pasajeros)</span><input type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} minLength={7} maxLength={40} required placeholder="Código de área y número" /></label>
        </div>
        {additionalPassengers.map((passenger, index) => (
          <div className="passenger-form-block" key={index}>
            <h3>Pasajero {index + 2}{selectedSeats[index + 1] ? ` · Asiento ${selectedSeats[index + 1].seat_label}` : ' · Elegí un asiento'}</h3>
            <div className="form-fields">
              <label className="input-field"><span>Nombre y apellido</span><input autoComplete="off" value={passenger.passenger_name} onChange={(event) => updateAdditionalPassenger(index, 'passenger_name', event.target.value)} maxLength={150} required placeholder="Como figura en el DNI" /></label>
              <label className="input-field"><span>DNI</span><input inputMode="numeric" autoComplete="off" value={passenger.passenger_dni} onChange={(event) => updateAdditionalPassenger(index, 'passenger_dni', event.target.value.replace(/\D/g, '').slice(0, 10))} required placeholder="7 a 10 números" /></label>
              <label className="input-field full-width"><span>Correo electrónico</span><input type="email" autoComplete="off" value={passenger.passenger_email} onChange={(event) => updateAdditionalPassenger(index, 'passenger_email', event.target.value)} maxLength={254} required placeholder="nombre@correo.com" /></label>
            </div>
          </div>
        ))}
        {additionalPassengers.length > 0 && !extrasComplete && <p className="muted passenger-form-hint">Completá nombre, DNI y correo de cada pasajero adicional antes de pagar.</p>}
        {usablePasses.length > 0 && chosenPass && <div className="passenger-form-block pass-pay">
          <h3>Pagar con tu abono</h3>
          {usablePasses.length > 1 && <div className="input-field"><span>Abono</span><Select ariaLabel="Abono" value={chosenPass.pass_id} onChange={setPassId} options={usablePasses.map((pass) => ({ value: pass.pass_id, label: `${pass.place_a_name} ↔ ${pass.place_b_name}${pass.seat_class ? ` · ${pass.seat_class}` : ''} · quedan ${pass.trips_left}` }))} /></div>}
          <p className="muted">Te quedan <strong>{chosenPass.trips_left}</strong> de {chosenPass.trips_total} viajes · vence el {formatDate(chosenPass.expires_at)}. Se descuenta 1 viaje por pasaje; si cancelás con 24 horas o más de anticipación, vuelve a tu saldo.</p>
          {passengerCount > 1
            ? <label className="consent"><input type="checkbox" checked={payWithPass} onChange={(event) => setPayWithPass(event.target.checked)} /><span>Usar 1 viaje de mi abono para el pasajero 1 (titular). Los demás pasajes se pagan con Mercado Pago, y el viaje del abono se descuenta recién cuando se aprueba el pago.</span></label>
            : <button className="button button-secondary form-submit" type="button"
              disabled={paymentBusy || selectedSeats.length !== 1 || !selectedDestinationIsValid || seatsBusy || stopsBusy}
              onClick={() => onUsePass(chosenPass.pass_id)}>{paymentBusy ? 'Reservando...' : 'Usar 1 viaje del abono'} <Icon name="ticket" size={17} /></button>}
        </div>}
        {!session && <Notice kind="warning">Iniciá sesión con tu cuenta de pasajero para comprar y consultar el pasaje.</Notice>}
        <Notice kind="warning">Estás en modo de prueba. Se abrirá el checkout de prueba de Mercado Pago; no se aceptarán pagos reales.</Notice>
        <button className="button button-primary form-submit" type="button"
          disabled={paymentBusy || selectedSeats.length !== passengerCount || selectedSeats.some((seat) => seat.price == null)
            || !selectedDestinationIsValid || seatsBusy || stopsBusy || phone.trim().length < 7
            || !primaryPassengerComplete || !extrasComplete}
          onClick={() => session ? onStartPayment(phone, additionalPassengers, primaryPassenger, groupPass?.pass_id ?? '') : onLogin()}>
          {paymentBusy ? 'Preparando el pago...' : session ? 'Continuar al pago de prueba' : 'Ingresar para continuar'} <Icon name="arrow" size={17} />
        </button>
      </div>
      <aside className="summary-card"><span className="eyebrow muted-eyebrow">RESUMEN</span><h2>{trip.origin_place_name} <Icon name="arrow" size={17} /> {trip.destination_place_name}</h2><p className="summary-date"><Icon name="calendar" size={16} />{formatDate(departureDay(trip))}</p><div className="summary-divider" /><div className="summary-company"><span className="company-avatar blue"><Icon name="bus" size={18} /></span><span><strong>{trip.company_name}</strong><small>Servicio {trip.service_code}</small></span></div><div className="summary-stops"><span><small>Subís en</small><strong>{selectedPlace(boardingStop)?.stop_name ?? '—'}</strong></span><span><small>Bajás en</small><strong>{selectedPlace(alightingStop)?.stop_name ?? '—'}</strong></span></div>{selectedSeats.length > 0 && <div className="summary-selected-seats">{selectedSeats.map((seat) => <span key={seat.cell_id}>Asiento {seat.seat_label} · {seatClassNames[seat.seat_class] ?? seat.seat_class ?? 'Estándar'} · {formatPrice(seat.price)}</span>)}</div>}<div className="summary-total"><span>{groupPass ? 'Total a pagar (titular con abono)' : 'Total estimado'}</span>{selectedSeats.length === passengerCount ? <strong>{formatPrice(totalToPay)}</strong> : <em className="summary-pending">Elegí tus asientos</em>}</div><small className="summary-caption">La selección no queda reservada.</small><ClaimsNote company={trip.company_name} /></aside>
    </div>
    }
  </section>;
}

function CheckoutResultPage({ orderId, kind = 'ticket', onTickets, onSearch }) {
  const isPass = kind === 'pass';
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!orderId) return undefined;
    let active = true;
    let timer;
    const refresh = async () => {
      const { data, error: resultError } = await supabase.rpc(isPass ? 'pass_checkout_status' : 'passenger_checkout_status', { p_order: orderId });
      if (!active) return;
      if (resultError) {
        setError(errorText(resultError));
        return;
      }
      const next = data?.[0]?.status ?? '';
      if (!next) {
        setError('No encontramos la reserva para esta cuenta. Iniciá sesión con la cuenta usada durante la compra.');
        return;
      }
      setStatus(next);
      setError('');
      if (['approved', 'expired', 'cancelled', 'refund_required'].includes(next) && timer) {
        window.clearInterval(timer);
      }
    };
    void refresh();
    timer = window.setInterval(() => { void refresh(); }, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [orderId, isPass]);

  const title = status === 'approved' ? '¡Pago de prueba aprobado!'
    : status === 'expired' ? 'La reserva venció'
      : status === 'cancelled' ? 'El pago no se completó'
        : status === 'refund_required' ? 'Estamos revisando la devolución'
          : 'Estamos verificando tu pago';
  return <section className="flow-page">
    <div className="page-top"><span className="eyebrow muted-eyebrow">ESTADO DE LA COMPRA</span>
    <h1>{title}</h1></div>
    {error && <Notice kind="error">{error}</Notice>}
    {status === 'approved'
      ? <Notice kind="success">Mercado Pago confirmó la operación. {isPass ? 'Tu abono ya está en “Mis pasajes”, arriba, en “Mis abonos”.' : 'Tus pasajes ya están en “Mis pasajes”.'}</Notice>
      : status === 'refund_required'
        ? <Notice kind="warning">No se emitió un pasaje. Se inició una devolución porque la reserva ya no estaba disponible.</Notice>
        : status === 'expired'
          ? <Notice kind="warning">No se confirmó el pago dentro del plazo de reserva. Volvé a buscar el viaje para intentarlo otra vez.</Notice>
          : status === 'cancelled'
            ? <Notice kind="info">La compra no quedó confirmada y no se emitió ningún pasaje.</Notice>
            : <Notice kind="info">El retorno desde Mercado Pago no confirma el pago. Esperá mientras validamos la notificación segura del servidor.</Notice>}
    <div className="account-actions">
      {status === 'approved' && <button className="button button-primary" onClick={onTickets}>{isPass ? 'Ver mi abono' : 'Ver mis pasajes'}</button>}
      <button className="button button-secondary" onClick={onSearch}>Volver a buscar</button>
    </div>
  </section>;
}

function PassesPage({ onBuy, onMine }) {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [companySearch, setCompanySearch] = useState('');
  const [placeSearch, setPlaceSearch] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [routeKey, setRouteKey] = useState('');
  useEffect(() => {
    let active = true;
    void supabase.rpc('passenger_pass_catalog').then(({ data, error: resultError }) => {
      if (!active) return;
      setLoading(false);
      if (resultError) setError(errorText(resultError)); else setProducts(data ?? []);
    });
    return () => { active = false; };
  }, []);
  const buy = async (productId) => {
    setBusyId(productId);
    setError('');
    const message = await onBuy(productId);
    setBusyId('');
    if (message) setError(message);
  };
  // el tramo es el mismo en ambos sentidos: se agrupa por el par de localidades
  const routeOf = (product) => [product.place_a_name, product.place_b_name].sort((a, b) => a.localeCompare(b, 'es')).join(' ↔ ');
  const matchesPlace = (product) => !normalizeText(placeSearch)
    || normalizeText(`${product.place_a_name} ${product.place_b_name}`).includes(normalizeText(placeSearch));
  const placeProducts = products.filter(matchesPlace);
  const companies = [];
  for (const product of placeProducts) {
    if (!companies.some((item) => item.id === product.company_id)) {
      companies.push({ id: product.company_id, name: product.company_name, logo: product.logo_path });
    }
  }
  const visibleCompanies = companies.filter((company) => normalizeText(company.name).includes(normalizeText(companySearch)));
  const company = companyId ? companies.find((item) => item.id === companyId) ?? products.filter((p) => p.company_id === companyId).map((p) => ({ id: p.company_id, name: p.company_name, logo: p.logo_path }))[0] : null;
  const companyProducts = placeProducts.filter((product) => product.company_id === companyId);
  const routes = [];
  for (const product of companyProducts) {
    const key = routeOf(product);
    let route = routes.find((item) => item.key === key);
    if (!route) { route = { key, options: [] }; routes.push(route); }
    route.options.push(product);
  }
  const route = routes.find((item) => item.key === routeKey);
  const fromPrice = (options) => Math.min(...options.map((option) => Number(option.price) / option.trips));
  const classes = route ? [...new Set(route.options.map((option) => option.seat_class ?? ''))] : [];
  const back = () => { setError(''); if (routeKey) setRouteKey(''); else { setCompanyId(''); setPlaceSearch(''); } };
  const placeFilter = <label className="company-search">
    <Icon name="pin" size={18} />
    <input type="search" value={placeSearch} onChange={(event) => setPlaceSearch(event.target.value)} placeholder="Filtrar por origen o destino..." aria-label="Filtrar por origen o destino" />
  </label>;

  return <section className="flow-page passes-page">
    <div className={`page-top${!companyId ? ' has-filters' : ''}`}>
    <div className="section-heading"><div><span className="eyebrow muted-eyebrow">VIAJÁ MÁS, PAGÁ MENOS</span><h1>{company ? company.name : 'Abonos'}</h1></div><button className="button button-secondary" onClick={onMine}>Mis abonos</button></div>
    {companyId && <button className="back-button" onClick={back}><Icon name="back" size={18} /> {routeKey ? `Volver a los tramos de ${company?.name ?? ''}` : 'Volver a las empresas'}</button>}
    {!companyId && <p className="muted">Elegí una empresa y el tramo que hacés seguido. Cada abono es un paquete de viajes válido en los dos sentidos y queda a nombre del DNI de tu cuenta. Después reservás cada viaje desde la búsqueda con “Usar 1 viaje del abono”.</p>}
    {!companyId && <div className="page-filters">
      <label className="company-search"><Icon name="search" size={18} /><input type="search" value={companySearch} onChange={(event) => setCompanySearch(event.target.value)} placeholder="Buscar empresa..." aria-label="Buscar empresa" /></label>
      {placeFilter}
    </div>}
    </div>
    {error && <Notice kind="error">{error}</Notice>}
    {loading && <p className="loading-state">Cargando abonos...</p>}
    {!loading && products.length === 0 && !error && <div className="empty-state"><span>▣</span><h2>Todavía no hay abonos a la venta</h2><p>Las empresas que los habiliten aparecerán acá.</p></div>}

    {!loading && products.length > 0 && !companyId && <>
      {visibleCompanies.length === 0 && <div className="empty-search"><Icon name="bus" size={24} /><h3>No encontramos abonos con ese filtro</h3><p>Probá con otro nombre de empresa o de localidad.</p></div>}
      <div className="company-directory-grid">
        {visibleCompanies.map((item) => <article className="company-directory-card" key={item.id}>
          <button className="company-card-link" onClick={() => { setCompanyId(item.id); setRouteKey(''); }}>
            <CompanyLogo name={item.name} logoPath={item.logo} />
            <strong>{item.name}</strong>
            <span>Ver abonos <Icon name="arrow" size={15} /></span>
          </button>
        </article>)}
      </div>
    </>}

    {companyId && !routeKey && <>
      {placeFilter}
      {routes.length === 0 && <div className="empty-search"><Icon name="pin" size={24} /><h3>No hay abonos para ese origen o destino</h3><p>Probá con otra localidad.</p></div>}
      <div className="pass-route-grid">
        {routes.map((item) => <button className="pass-route-card" key={item.key} onClick={() => setRouteKey(item.key)}>
          <strong>{item.key}</strong>
          <span>{item.options.length} {item.options.length === 1 ? 'abono' : 'abonos'} · desde {formatPrice(fromPrice(item.options))} por viaje</span>
          <span className="pass-route-go">Ver abonos <Icon name="arrow" size={15} /></span>
        </button>)}
      </div>
    </>}

    {companyId && route && <div className="pass-company">
      <h2>{route.key}</h2>
      {classes.map((seatClass) => <article className="pass-route" key={seatClass || 'all'}>
        {(classes.length > 1 || seatClass) && <h3>{seatClass || 'Cualquier tipo de asiento'}</h3>}
        <div className="pass-options">{route.options.filter((option) => (option.seat_class ?? '') === seatClass).map((option) => <div className="pass-option" key={option.product_id}>
          <strong>{option.trips} viajes</strong>
          <span>{formatPrice(option.price)}</span>
          <small>{formatPrice(Number(option.price) / option.trips)} por viaje · {option.valid_days} días · {passDaysText(option.day_types, companyId)}</small>
          <button className="button button-primary" disabled={Boolean(busyId)} onClick={() => void buy(option.product_id)}>{busyId === option.product_id ? 'Abriendo...' : 'Comprar'}</button>
        </div>)}</div>
      </article>)}
    </div>}
  </section>;
}

function SeatPicker({ seats, selectedSeats, passengerCount, onToggle, onPassengerCount }) {
  const floors = [...new Set(seats.map((seat) => Number(seat.floor)))].sort((a, b) => a - b);
  const [activeFloor, setActiveFloor] = useState(floors[0] ?? 1);
  useEffect(() => { if (!floors.includes(activeFloor)) setActiveFloor(floors[0] ?? 1); }, [seats, activeFloor]);
  const floorCells = seats.filter((cell) => Number(cell.floor) === activeFloor);
  const floorSeats = floorCells.filter((cell) => cell.cell_kind === 'seat');
  const rows = [...new Set(floorCells.map((cell) => Number(cell.row_idx)))].sort((a, b) => a - b);
  const columnTemplate = seatColumnTemplate(floorCells);
  const free = seats.filter((seat) => seat.cell_kind === 'seat' && seat.available).length;
  const cellNames = { driver: 'Chofer', door: 'Puerta', stairs: 'Escalera', toilet: 'Baño', trunk: 'Baúl' };
  return <section className="seat-picker" aria-label="Elegir asientos">
    <div className="seat-picker-heading"><div><h2>Elegí tus asientos</h2><p>Seleccioná {passengerCount} {passengerCount === 1 ? 'lugar' : 'lugares'}.</p></div><span>{free} disponibles</span></div>
    <div className="seat-count" role="group" aria-label="Cantidad de pasajeros"><span>Pasajeros</span><button type="button" aria-label="Un pasajero menos" disabled={passengerCount <= 1} onClick={() => onPassengerCount(passengerCount - 1)}>−</button><strong>{passengerCount}</strong><button type="button" aria-label="Un pasajero más" disabled={passengerCount >= Math.min(4, free)} onClick={() => onPassengerCount(passengerCount + 1)}>+</button></div>
    {floors.length > 1 && <div className="seat-floor-tabs" role="tablist" aria-label="Piso del vehículo">{floors.map((floor) => <button type="button" key={floor} role="tab" aria-selected={floor === activeFloor} className={floor === activeFloor ? 'active' : ''} onClick={() => setActiveFloor(floor)}>Piso {floor}</button>)}</div>}
    <div className="seat-legend"><span><i className="free-seat" /> Disponible</span><span><i className="taken-seat" /> Ocupado</span><span><i className="chosen-seat" /> Seleccionado</span></div>
    {floorSeats.length === 0 ? <Notice kind="warning">No hay asientos publicados para este piso.</Notice> : <div className="seat-plan" role="group" aria-label={`Asientos del piso ${activeFloor}`}><div className="seat-front">Puerta delantera</div>{rows.map((row) => <div className="seat-row live-seat-row" key={row} style={{ gridTemplateColumns: columnTemplate }}>{floorCells.filter((cell) => Number(cell.row_idx) === row).map((cell) => {
      if (cell.cell_kind !== 'seat') {
        const label = cellNames[cell.cell_kind] ?? '';
        return <span key={cell.cell_id} className={`seat-cell-placeholder seat-cell-${cell.cell_kind}`} style={{ gridColumn: Number(cell.col_idx) }} title={label} aria-hidden="true">{label}</span>;
      }
      const isSelected = selectedSeats.some((item) => item.cell_id === cell.cell_id);
      const className = String(cell.seat_class ?? '').toLocaleLowerCase('es-AR');
      const limitReached = selectedSeats.length >= passengerCount;
      return <button type="button" key={cell.cell_id} className={`seat-option ${/premium|^cama/.test(className) ? 'seat-premium' : ''} ${isSelected ? 'selected' : ''} ${cell.available ? '' : 'occupied'}`} style={{ gridColumn: Number(cell.col_idx) }} disabled={!cell.available || (!isSelected && limitReached)} aria-pressed={isSelected} aria-label={`Asiento ${cell.seat_label}, piso ${cell.floor}, ${seatClassNames[className] ?? cell.seat_class ?? 'estándar'}, ${cell.available ? 'disponible' : 'ocupado'}, ${formatPrice(cell.price)}`} title={`${seatClassNames[className] ?? cell.seat_class ?? 'Estándar'} · ${formatPrice(cell.price)}`} onClick={() => onToggle(cell)}><strong>{cell.seat_label}</strong>{isSelected && cell.price != null && <small className="seat-option-price">{formatPrice(cell.price)}</small>}</button>;
    })}</div>)}<div className="seat-back">Puerta trasera</div></div>}
    <p className="seat-selected-count" aria-live="polite">Elegidos: {selectedSeats.length} de {passengerCount}{selectedSeats.length > 0 && ` · ${formatPrice(selectedSeats.reduce((sum, seat) => sum + Number(seat.price ?? 0), 0))}`}</p>
  </section>;
}

function AuthPage({ notice, mode, setMode, onSuccess }) {
  const [form, setForm] = useState({ first_name: '', last_name: '', dni: '', birth_date: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const recoverPassword = async () => {
    const email = form.email.trim().toLowerCase();
    if (!email) {
      setMessage({ kind: 'error', text: 'Ingresá tu correo electrónico y te enviaremos un enlace para restablecer la contraseña.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: new URL(import.meta.env.BASE_URL, window.location.origin).toString()
    });
    setBusy(false);
    if (error) {
      setMessage({ kind: 'error', text: errorText(error) });
      return;
    }
    setMessage({ kind: 'success', text: 'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.' });
  };
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    const email = form.email.trim().toLowerCase();
    const result = mode === 'login'
      ? await supabase.auth.signInWithPassword({ email, password: form.password })
      : await supabase.auth.signUp({
        email,
        password: form.password,
        options: {
          emailRedirectTo: new URL(import.meta.env.BASE_URL, window.location.origin).toString(),
          data: { account_type: 'passenger', first_name: form.first_name.trim(), last_name: form.last_name.trim(), dni: form.dni.replace(/\D/g, ''), birth_date: form.birth_date }
        }
      });
    setBusy(false);
    if (result.error) { setMessage({ kind: 'error', text: errorText(result.error) }); return; }
    if (mode === 'signup' && !result.data.session) {
      setMessage({ kind: 'success', text: 'Te enviamos un correo para confirmar tu cuenta. Después vas a poder iniciar sesión.' });
      return;
    }
    onSuccess();
  };
  const [showPassword, setShowPassword] = useState(false);
  const switchMode = (next) => { setMode(next); setMessage(null); };
  return <section className="account-page">
    <aside className="auth-aside" style={{ '--hero-image': `url(${heroBus})` }}>
      <div className="auth-aside-body">
        <h1>Viajá tranquilo, comprá tus pasajes de forma segura.</h1>
        <ul className="auth-benefits">
          <li><span><Icon name="lock" size={22} /></span><div><strong>Pagás con Mercado Pago</strong><p>No guardamos los datos de tu tarjeta.</p></div></li>
          <li><span><Icon name="ticket" size={22} /></span><div><strong>Tus pasajes en tu cuenta</strong><p>Con su código QR, siempre a mano.</p></div></li>
          <li><span><Icon name="track" size={22} /></span><div><strong>Seguí tu viaje</strong><p>Mirá dónde viene la unidad en tiempo real.</p></div></li>
        </ul>
      </div>
      {notice && <div className="account-notice"><Notice kind="info">{notice}</Notice></div>}
    </aside>
    <form className="auth-card" onSubmit={submit} noValidate={false}>
      <div className="auth-tabs" role="tablist" aria-label="Tipo de acceso">
        <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'selected' : ''} onClick={() => switchMode('login')}>Ingresar</button>
        <button type="button" role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'selected' : ''} onClick={() => switchMode('signup')}>Registrarse</button>
      </div>
      <div className="auth-head"><h2>{mode === 'signup' ? 'Crear cuenta' : 'Iniciar sesión'}</h2><p>{mode === 'signup' ? 'Completá tus datos para comprar y guardar tus pasajes.' : 'Accedé a tu cuenta para continuar.'}</p></div>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      {mode === 'signup' && <>
        <div className="form-fields"><label className="input-field"><span>Nombre</span><input autoComplete="given-name" value={form.first_name} onChange={(event) => setForm({ ...form, first_name: event.target.value })} minLength={2} required /></label><label className="input-field"><span>Apellido</span><input autoComplete="family-name" value={form.last_name} onChange={(event) => setForm({ ...form, last_name: event.target.value })} minLength={2} required /></label></div>
        <div className="form-fields"><label className="input-field"><span>DNI</span><input inputMode="numeric" autoComplete="off" value={form.dni} onChange={(event) => setForm({ ...form, dni: event.target.value.replace(/\D/g, '').slice(0, 10) })} minLength={7} maxLength={10} required /></label><label className="input-field"><span>Fecha de nacimiento</span><input type="date" max={TODAY} min="1900-01-01" value={form.birth_date} onChange={(event) => setForm({ ...form, birth_date: event.target.value })} required /></label></div>
      </>}
      <label className="input-field icon-input"><span>Correo electrónico</span><div><Icon name="mail" size={18} /><input type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required /></div></label>
      <label className="input-field icon-input"><span>Contraseña</span><div><Icon name="lock" size={18} /><input type={showPassword ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} minLength={8} required /><button type="button" className="eye-button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'} aria-pressed={showPassword}><Icon name={showPassword ? 'eyeOff' : 'eye'} size={18} /></button></div></label>
      {mode === 'signup' && <p className="auth-hint">Mínimo 8 caracteres.</p>}
      {mode === 'login' && <button type="button" className="auth-forgot" onClick={() => void recoverPassword()} disabled={busy}>¿Olvidaste tu contraseña?</button>}
      {mode === 'signup' && <label className="consent"><input type="checkbox" required /><span>Acepto el tratamiento de mis datos para administrar mi cuenta y mis viajes.</span></label>}
      <button className="button button-primary auth-submit" disabled={busy}>{busy ? 'Procesando...' : mode === 'login' ? 'Ingresar' : 'Crear mi cuenta'} <Icon name="arrow" size={17} /></button>
      {SOCIAL_LOGIN_ENABLED && <SocialLogin />}
      <p className="auth-switch">{mode === 'login' ? '¿No tenés cuenta? ' : '¿Ya tenés cuenta? '}<button type="button" onClick={() => switchMode(mode === 'login' ? 'signup' : 'login')}>{mode === 'login' ? 'Registrate acá' : 'Ingresá acá'}</button></p>
    </form>
  </section>;
}

// Ingreso con Google, Facebook o Apple: preparado, pero sin uso hasta que se configure en Supabase.
const SOCIAL_LOGIN_ENABLED = false;
function SocialLogin() {
  return <div className="auth-social"><span>o ingresá con</span><div>{['Google', 'Facebook', 'Apple'].map((name) => <button key={name} type="button" disabled>{name}</button>)}</div></div>;
}

function AccountPage({ session, onTickets, onLogout }) {
  const [profile, setProfile] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [panel, setPanel] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [newEmail, setNewEmail] = useState('');
  const [passwords, setPasswords] = useState({ current: '', next: '', repeat: '' });
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  useEffect(() => {
    let active = true;
    void supabase.from('passenger_profiles').select('first_name,last_name,dni,birth_date')
      .eq('user_id', session.user.id)
      .maybeSingle()
      .then(({ data, error: resultError }) => {
        if (!active) return;
        if (resultError) setLoadError(errorText(resultError));
        else setProfile(data);
      });
    return () => { active = false; };
  }, [session.user.id]);
  const metadata = session.user.user_metadata ?? {};
  const data = profile ?? { first_name: metadata.first_name ?? '', last_name: metadata.last_name ?? '', dni: metadata.dni ?? '', birth_date: metadata.birth_date ?? '' };
  const birthLabel = data.birth_date ? data.birth_date.split('-').reverse().join('/') : '—';
  const open = (next) => { setPanel(panel === next ? '' : next); setMessage(null); };
  const verifyPassword = async (password) => {
    const { error } = await supabase.auth.signInWithPassword({ email: session.user.email, password });
    return !error;
  };
  const changeEmail = async (event) => {
    event.preventDefault();
    const email = newEmail.trim().toLowerCase();
    if (email === session.user.email.toLowerCase()) { setMessage({ kind: 'error', text: 'Ese ya es tu correo actual.' }); return; }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: new URL(import.meta.env.BASE_URL, window.location.origin).toString() });
    setBusy(false);
    if (error) { setMessage({ kind: 'error', text: errorText(error) }); return; }
    setNewEmail('');
    setMessage({ kind: 'success', text: 'Te enviamos un correo para confirmar el cambio. Tu correo actual sigue activo hasta que lo confirmes.' });
  };
  const changePassword = async (event) => {
    event.preventDefault();
    if (passwords.next.length < 8) { setMessage({ kind: 'error', text: 'La contraseña nueva debe tener al menos 8 caracteres.' }); return; }
    if (passwords.next !== passwords.repeat) { setMessage({ kind: 'error', text: 'Las contraseñas nuevas no coinciden.' }); return; }
    setBusy(true);
    if (!(await verifyPassword(passwords.current))) {
      setBusy(false);
      setMessage({ kind: 'error', text: 'La contraseña actual no es correcta.' });
      return;
    }
    const { error } = await supabase.auth.updateUser({ password: passwords.next });
    setBusy(false);
    if (error) { setMessage({ kind: 'error', text: errorText(error) }); return; }
    setPasswords({ current: '', next: '', repeat: '' });
    setMessage({ kind: 'success', text: 'Cambiaste tu contraseña.' });
  };
  const deleteAccount = async (event) => {
    event.preventDefault();
    setBusy(true);
    const { error } = await supabase.functions.invoke('delete-passenger-account', { body: { password: deletePassword } });
    if (error) {
      setBusy(false);
      setMessage({ kind: 'error', text: await functionErrorText(error) });
      return;
    }
    await supabase.auth.signOut();
    setBusy(false);
  };
  return <section className="profile-page">
    <div className="page-top"><div className="flow-heading"><span className="eyebrow muted-eyebrow">MI CUENTA</span><h1>Hola{data.first_name ? `, ${data.first_name}` : ''}.</h1><p>Tus datos y la seguridad de tu cuenta.</p></div></div>
    <div className="form-card account-profile">
      {loadError && <Notice kind="error">{loadError}</Notice>}
      <dl className="profile-data">
        <div><dt>Nombre</dt><dd>{data.first_name || '—'}</dd></div>
        <div><dt>Apellido</dt><dd>{data.last_name || '—'}</dd></div>
        <div><dt>DNI</dt><dd>{data.dni || '—'}</dd></div>
        <div><dt>Fecha de nacimiento</dt><dd>{birthLabel}</dd></div>
        <div className="full-width"><dt>Correo</dt><dd>{session.user.email}</dd></div>
      </dl>
      <p className="muted profile-edit-hint">El nombre, el apellido, el DNI y la fecha de nacimiento no se pueden modificar. Tus pasajes se asocian a tu cuenta mediante DNI y correo.</p>
      <div className="account-actions">
        <button className="button button-primary" onClick={onTickets}>Ver mis pasajes</button>
        <button className="button button-secondary" onClick={onLogout}>Cerrar sesión</button>
      </div>
    </div>
    <div className="form-card account-profile">
      <h2>Seguridad</h2>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      <div className="account-panels">
        <button type="button" className={panel === 'email' ? 'account-panel-toggle selected' : 'account-panel-toggle'} onClick={() => open('email')}>Cambiar correo</button>
        <button type="button" className={panel === 'password' ? 'account-panel-toggle selected' : 'account-panel-toggle'} onClick={() => open('password')}>Cambiar contraseña</button>
      </div>
      {panel === 'email' && <form onSubmit={changeEmail} className="account-panel">
        <label className="input-field"><span>Correo nuevo</span><input type="email" autoComplete="email" value={newEmail} onChange={(event) => setNewEmail(event.target.value)} maxLength={254} required /></label>
        <button className="button button-primary form-submit" disabled={busy}>{busy ? 'Guardando...' : 'Cambiar correo'}</button>
      </form>}
      {panel === 'password' && <form onSubmit={changePassword} className="account-panel">
        <label className="input-field"><span>Contraseña actual</span><input type="password" autoComplete="current-password" value={passwords.current} onChange={(event) => setPasswords({ ...passwords, current: event.target.value })} required /></label>
        <label className="input-field"><span>Contraseña nueva</span><input type="password" autoComplete="new-password" minLength={8} value={passwords.next} onChange={(event) => setPasswords({ ...passwords, next: event.target.value })} required /></label>
        <label className="input-field"><span>Repetí la contraseña nueva</span><input type="password" autoComplete="new-password" minLength={8} value={passwords.repeat} onChange={(event) => setPasswords({ ...passwords, repeat: event.target.value })} required /></label>
        <button className="button button-primary form-submit" disabled={busy}>{busy ? 'Guardando...' : 'Cambiar contraseña'}</button>
      </form>}
    </div>
    <div className="form-card account-profile account-danger">
      <h2>Eliminar mi cuenta</h2>
      <p className="muted">Se borran tus datos personales (nombre, DNI, fecha de nacimiento, correo y teléfono) y no vas a poder volver a entrar. Las ventas ya realizadas quedan como registros anónimos de la empresa, a nombre de «Usuario eliminado». No se puede deshacer, y tiene que estar sin pasajes vigentes, sin abonos con viajes y sin pagos en curso.</p>
      {panel !== 'delete'
        ? <button type="button" className="button button-secondary" onClick={() => open('delete')}>Quiero eliminar mi cuenta</button>
        : <form onSubmit={deleteAccount} className="account-panel">
          <label className="input-field"><span>Tu contraseña</span><input type="password" autoComplete="current-password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} required /></label>
          <label className="consent"><input type="checkbox" checked={deleteConfirmed} onChange={(event) => setDeleteConfirmed(event.target.checked)} /><span>Entiendo que se eliminan mis datos y que no se puede deshacer.</span></label>
          <button className="button button-primary form-submit" disabled={busy || !deleteConfirmed || !deletePassword}>{busy ? 'Eliminando...' : 'Eliminar mi cuenta definitivamente'}</button>
        </form>}
    </div>
  </section>;
}

function TicketsPage({ onTrack }) {
  const [tickets, setTickets] = useState([]);
  const [passes, setPasses] = useState([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void supabase.rpc('passenger_my_tickets').then(({ data, error: resultError }) => {
      if (!active) return;
      setLoading(false);
      if (resultError) setError(errorText(resultError));
      else setTickets(data ?? []);
    });
    void supabase.rpc('passenger_my_passes').then(({ data }) => { if (active) setPasses(data ?? []); });
    return () => { active = false; };
  }, [reloadKey]);
  const [tab, setTab] = useState('upcoming');
  // Vigentes: no dados de baja, no vencidos y con viajes disponibles. El resto queda en "Abonos anteriores".
  const passActive = (pass) => pass.status !== 'cancelled' && pass.expires_at > new Date().toISOString() && pass.trips_left > 0;
  const activePasses = passes.filter(passActive);
  const pastPasses = passes.filter((pass) => !passActive(pass));
  const passCard = (pass) => <article className="pass-card" key={pass.pass_id}>
      <div><span className="eyebrow muted-eyebrow">{pass.company_name}</span><h3>{pass.place_a_name} ↔ {pass.place_b_name}{pass.seat_class ? ` · ${pass.seat_class}` : ''}</h3><small>Vale: {passDaysText(pass.day_types, pass.company_id).toLowerCase()}</small></div>
      <div className="pass-count"><strong>{pass.trips_left}</strong><span>de {pass.trips_total} viajes</span></div>
      <small>{pass.status === 'cancelled' ? 'Dado de baja' : pass.expires_at <= new Date().toISOString() ? `Venció el ${formatDate(pass.expires_at)}` : pass.trips_left === 0 ? 'Sin viajes disponibles' : `Vence el ${formatDate(pass.expires_at)}`}</small>
    </article>;
  // Próximos: válidos por usar · Usados: abordados · Vencidos: válidos que nunca se usaron y la salida ya pasó · Cancelados
  const bucketOf = (ticket) => {
    if (ticket.ticket_status === 'cancelled') return 'cancelled';
    if (ticket.ticket_status === 'boarded') return 'used';
    const gone = ['completed', 'cancelled'].includes(ticket.trip_status) || (ticket.trip_status === 'scheduled' && new Date(ticket.scheduled_departure).getTime() < Date.now() - 3600 * 1000);
    return gone ? 'expired' : 'upcoming';
  };
  const byTab = { upcoming: [], used: [], expired: [], cancelled: [] };
  tickets.forEach((ticket) => byTab[bucketOf(ticket)].push(ticket));
  const time = (ticket) => new Date(ticket.scheduled_departure).getTime();
  byTab.upcoming.sort((a, b) => time(a) - time(b));
  ['used', 'expired', 'cancelled'].forEach((key) => byTab[key].sort((a, b) => time(b) - time(a)));
  const tabs = [['upcoming', 'Próximos'], ['used', 'Usados'], ['expired', 'Vencidos'], ['cancelled', 'Cancelados']];
  const emptyText = { upcoming: 'No tenés pasajes próximos.', used: 'Todavía no usaste ningún pasaje.', expired: 'No tenés pasajes vencidos.', cancelled: 'No tenés pasajes cancelados.' };
  return <section className="flow-page tickets-page">
    <div className="page-top has-filters">
    <div className="section-heading"><div><span className="eyebrow muted-eyebrow">TU HISTORIAL</span><h1>Mis pasajes</h1></div></div>
    {!loading && tickets.length > 0 && <div className="page-filters"><div className="ticket-tabs" role="tablist" aria-label="Estado de los pasajes">{tabs.map(([key, label]) => <button type="button" key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label} ({byTab[key].length})</button>)}</div></div>}
    </div>
    {error && <Notice kind="error">{error}</Notice>}
    {passes.length > 0 && <div className="pass-list">
      <h2>Mis abonos</h2>
      {activePasses.map((pass) => passCard(pass))}
      {activePasses.length === 0 && <p className="muted">No tenés abonos vigentes.</p>}
      {pastPasses.length > 0 && <details className="pass-past"><summary>Abonos anteriores ({pastPasses.length})</summary>{pastPasses.map((pass) => passCard(pass))}</details>}
      {activePasses.length > 0 && <p className="muted">Para usarlo, buscá un viaje de ese tramo y elegí “Usar 1 viaje del abono”.</p>}
    </div>}
    {loading && <p className="loading-state">Cargando tus pasajes...</p>}
    {!loading && tickets.length === 0 && <div className="empty-state"><span>▣</span><h2>Todavía no tenés pasajes asociados</h2><p>Los pasajes comprados en boletería aparecerán acá cuando coincidan tu DNI y correo.</p><p>La compra desde esta web estará disponible cuando se active el pago online.</p></div>}
    {!loading && tickets.length > 0 && byTab[tab].length === 0 && <p className="muted">{emptyText[tab]}</p>}
    <div className="ticket-list">{byTab[tab].map((ticket) => <TicketCard key={ticket.ticket_id} ticket={ticket} onTrack={onTrack} onChanged={() => setReloadKey((n) => n + 1)} />)}</div>
  </section>;
}

function TicketCard({ ticket, onTrack, onChanged }) {
  const [qr, setQr] = useState('');
  const [printBusy, setPrintBusy] = useState(false);
  const contact = useCompanyContacts().find((c) => c.company_name === ticket.company_name);
  const printThis = async () => {
    const paymentLabels = { cash: 'Efectivo', debit: 'Débito', credit: 'Crédito', transfer: 'Transferencia', mp: 'Mercado Pago', pass: 'Abono', complimentary: 'Sin cargo' };
    setPrintBusy(true);
    setCancelError('');
    try {
      await printTicketA4({
        qr_code: ticket.qr_code, seat_label: ticket.seat_label, price: ticket.price, passenger_name: ticket.passenger_name, passenger_dni: ticket.passenger_dni,
        from: ticket.from_stop, to: ticket.to_stop, receiptNumber: ticket.receipt_number ?? 0,
        salesChannel: ticket.sales_channel === 'counter' ? 'Ventanilla' : 'Web · Punto de venta',
        paymentMethod: paymentLabels[ticket.payment_method] ?? ticket.payment_method ?? '',
        issueDate: new Date(ticket.issued_at ?? ticket.created_at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires' })
      }, {
        company: ticket.company_name, service: ticket.service_code, route: ticket.route_name,
        origin: ticket.route_origin ?? '', destination: ticket.route_destination ?? '',
        date: new Date(`${departureDay(ticket)}T12:00:00`).toLocaleDateString('es-AR'), departure: formatTime(ticket.scheduled_departure),
        claims: `${CLAIMS_TEXT} Empresa ${ticket.company_name}${contactText(contact) ? `: ${contactText(contact)}` : ''}`
      });
    } catch (printError) { setCancelError(errorText(printError)); }
    setPrintBusy(false);
  };
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const cancelPassTicket = async () => {
    const early = new Date(ticket.scheduled_departure).getTime() - Date.now() >= 24 * 3600 * 1000;
    const warning = early ? 'Se cancela el pasaje y el viaje vuelve a tu abono.' : 'Falta menos de 24 horas para la salida: se cancela el pasaje y el viaje no vuelve a tu abono.';
    if (!window.confirm(`${warning} ¿Cancelar?`)) return;
    setCancelBusy(true);
    setCancelError('');
    const { error } = await supabase.rpc('pass_cancel_ticket', { p_ticket: ticket.ticket_id });
    setCancelBusy(false);
    if (error) setCancelError(errorText(error)); else onChanged();
  };
  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(ticket.qr_code, { width: 220, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => { if (active) setQr(url); });
    return () => { active = false; };
  }, [ticket.qr_code]);
  const statusLabel = ticket.ticket_status === 'cancelled' ? 'Cancelado' : ticket.ticket_status === 'boarded' ? 'Abordado' : 'Válido';
  return <article className="ticket-card printable-ticket">
    <div className="ticket-top"><div><span className="eyebrow muted-eyebrow">{ticket.company_name} · Servicio {ticket.service_code}</span><h2>{ticket.from_stop} <span aria-hidden="true">→</span> {ticket.to_stop}</h2></div><span className={`ticket-status ${ticket.ticket_status === 'cancelled' ? 'cancelled-status' : ''}`}><span />{statusLabel}</span></div>
    <div className="ticket-route"><div><span>FECHA Y SALIDA</span><strong>{formatTime(ticket.scheduled_departure)}</strong><small>{formatDate(departureDay(ticket))}</small></div><div className="ticket-route-line"><i /><Icon name="arrow" size={19} /><i /></div><div className="ticket-destination"><span>RECORRIDO</span><strong>{ticket.route_name}</strong><small>{ticket.company_name}</small></div></div>
    <div className="ticket-stop-details"><span><small>PARADA DE ASCENSO</small><strong>{ticket.from_stop}</strong></span><span><small>PARADA DE DESCENSO</small><strong>{ticket.to_stop}</strong></span></div>
    <div className="ticket-details"><div className="qr-placeholder">{qr ? <img src={qr} alt={`Código QR del pasaje de servicio ${ticket.service_code}`} /> : <span>Generando QR…</span>}<small>Presentá este código al conductor</small></div><div className="passenger-details"><span>Pasajero</span><strong>{ticket.passenger_name}</strong><span>DNI</span><strong>{ticket.passenger_dni}</strong><span>Correo</span><strong>{ticket.passenger_email}</strong><span>Asiento</span><strong>{ticket.seat_label ?? 'Sin asignar'}</strong><span>Importe</span><strong>{formatPrice(ticket.price)}</strong></div></div>
    <ClaimsNote company={ticket.company_name} />
    <div className="ticket-actions">
      <button className="button button-primary" disabled={ticket.ticket_status === 'cancelled' || printBusy} onClick={() => void printThis()}><Icon name="ticket" size={17} /> {printBusy ? 'Preparando...' : 'Imprimir / guardar PDF'}</button>
      {['scheduled', 'in_progress'].includes(ticket.trip_status) && ticket.ticket_status !== 'cancelled' && <button className="button button-secondary" onClick={() => onTrack(ticket.trip_id)}><Icon name="track" size={17} /> Seguir unidad</button>}
      {ticket.pass_id && ticket.trip_status === 'scheduled' && ticket.ticket_status === 'valid' && <button className="button button-secondary" disabled={cancelBusy} onClick={() => void cancelPassTicket()}>{cancelBusy ? 'Cancelando...' : 'Cancelar pasaje'}</button>}
    </div>
    {cancelError && <Notice kind="error">{cancelError}</Notice>}
  </article>;
}

function TrackingPage({ tripId, onBack, backLabel }) {
  const [data, setData] = useState(undefined);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  useEffect(() => {
    let active = true;
    setData(undefined);
    const refresh = async () => {
      const { data: result, error: resultError } = await supabase.rpc('trip_tracking', { p_trip: tripId });
      if (!active) return;
      if (resultError) { setError(errorText(resultError)); return; }
      setData(result ?? null);
      setError('');
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [tripId]);
  const stops = data?.stops ?? [];
  const mine = data?.my_stops ?? [];
  const delay = data?.delay_minutes;
  const stopRole = (id) => [mine.some((m) => m.from_stop_id === id) && 'Tu subida', mine.some((m) => m.to_stop_id === id) && 'Tu bajada'].filter(Boolean).join(' · ');
  const nextStop = stops.find((stop) => !stop.passed);
  const [shared, setShared] = useState('');
  const shareTrip = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('viaje', tripId);
    url.searchParams.delete('checkout');
    url.searchParams.delete('order_id');
    try {
      if (navigator.share) { await navigator.share({ title: 'Seguimiento en vivo', url: url.toString() }); return; }
      await navigator.clipboard.writeText(url.toString());
      setShared('Enlace copiado');
    } catch { setShared(url.toString()); }
    window.setTimeout(() => setShared(''), 4000);
  };
  // Las paradas se agrupan por localidad (cada grupo es su propia tarjeta).
  const stopGroups = stops.reduce((groups, stop) => {
    const last = groups[groups.length - 1];
    if (last && last.place === (stop.place_name ?? null)) last.stops.push(stop);
    else groups.push({ key: `${groups.length}-${stop.id}`, place: stop.place_name ?? null, stops: [stop] });
    return groups;
  }, []);
  return <section className="flow-page tracking-page">
    <div className="page-top tracking-top">
    <button className="back-button" onClick={onBack}><Icon name="back" size={18} /> {backLabel}</button>
    <div className="tracking-head"><span className="eyebrow muted-eyebrow">SEGUIMIENTO EN VIVO</span></div>
    {data && <h1 className="tracking-route">{data.origin_place || data.origin_name} <span aria-hidden="true">→</span> {data.destination_place || data.destination_name}</h1>}
    {data && <p className="muted tracking-sub">{data.company_name} · Servicio {data.service_code} · {formatLongDate(data.scheduled_departure)} · Salida {formatTime(data.scheduled_departure)}</p>}
    <div className="tracking-share"><button type="button" className="text-button" onClick={shareTrip}>{shared || 'Compartir este viaje'}</button></div>
    </div>
    {error && <Notice kind="error">{error}</Notice>}
    {data === undefined && !error && <p className="loading-state">Cargando seguimiento...</p>}
    {data === null && <Notice kind="warning">El seguimiento de este viaje no está disponible. Si ya compraste el pasaje, ingresá a tu cuenta y abrilo desde "Mis pasajes".</Notice>}
    {data && <>
      {data.signal
        ? <Notice kind="info">{delay == null ? 'Unidad en ruta.' : delay > 1 ? `La unidad va ${delay} min atrasada respecto del horario.` : delay < -1 ? `La unidad va ${-delay} min adelantada respecto del horario.` : 'La unidad va en hora.'}{nextStop?.eta_at ? ` Próxima parada: ${nextStop.name}, aprox. ${formatTime(nextStop.eta_at)}.` : ''}</Notice>
        : <Notice kind="warning">Todavía sin señal de la unidad. Cuando salga a ruta la vas a ver en el mapa.</Notice>}
      <TrackingMap data={data} selectedId={selected} onSelect={setSelected} />
      <h2 className="tracking-stops-title">Paradas</h2>
      <p className="muted">Tocá una parada para ver la hora aproximada de llegada.</p>
      {stopGroups.map((group) => <section className="stop-group" key={group.key}>
        {group.place && <h3 className="stop-place">{group.place}</h3>}
        <ol className="tracking-stops">{group.stops.map((stop) => {
          const open = selected === stop.id;
          const role = stopRole(stop.id);
          return (
          <li key={stop.id} className={`${stop.passed ? 'is-passed' : ''}${open ? ' is-open' : ''}`}>
          <button type="button" onClick={() => setSelected(open ? null : stop.id)} aria-expanded={open}>
            <span className="stop-dot" aria-hidden="true" /><span className="stop-name">{stop.name}{role && <small>{role}</small>}</span>
            <span className="stop-time">{stop.passed ? 'Ya pasó' : stop.eta_at ? formatTime(stop.eta_at) : ''}</span>
          </button>
          {open && <div className="stop-detail">{stop.passed ? 'La unidad ya pasó por esta parada.' : stop.eta_at ? `Llegada aproximada: ${formatTime(stop.eta_at)}${stop.scheduled_at && Math.abs(new Date(stop.eta_at) - new Date(stop.scheduled_at)) > 90000 ? ` (programada ${formatTime(stop.scheduled_at)})` : ''}` : 'Sin horario estimado para esta parada.'}</div>}
        </li>
          );
        })}</ol>
      </section>)}
    </>}
  </section>;
}

// Parada: pin bordó. Unidad: flecha que apunta al rumbo, con el número de interno al lado.
const stopPinIcon = (selected, passed) => L.divIcon({
  className: 'stop-pin',
  html: `<svg viewBox="0 0 24 32" width="${selected ? 30 : 22}" height="${selected ? 40 : 29}" style="opacity:${passed ? 0.55 : 1}" aria-hidden="true"><path d="M12 0C5.4 0 0 5.2 0 11.7 0 20.6 12 32 12 32s12-11.4 12-20.3C24 5.2 18.6 0 12 0z" fill="#159b45" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="11.5" r="4.2" fill="#fff"/></svg>`,
  iconSize: selected ? [30, 40] : [22, 29], iconAnchor: selected ? [15, 40] : [11, 29]
});
const unitIcon = (heading, label) => L.divIcon({
  className: 'unit-marker',
  html: `<div class="unit-arrow" style="transform: rotate(${Number.isFinite(heading) ? heading : 0}deg)">${Number.isFinite(heading)
    ? '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M12 2 20 21l-8-4-8 4z" fill="#a5e94f" stroke="#071116" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    : '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="#a5e94f" stroke="#071116" stroke-width="2"/></svg>'}</div>${label ? `<span class="unit-label">Interno ${String(label).replace(/[<>&"]/g, '')}</span>` : ''}`,
  iconSize: [30, 30], iconAnchor: [15, 15]
});

function TrackingMap({ data, selectedId, onSelect }) {
  const elementRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const stopLayerRef = useRef(null);
  const fittedRef = useRef(null);
  const position = data.position;
  useEffect(() => {
    if (!elementRef.current) return undefined;
    const map = L.map(elementRef.current, { attributionControl: false }).setView([-31.7, -60.5], 11);
    L.control.attribution({ prefix: false }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    stopLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; markerRef.current = null; stopLayerRef.current = null; fittedRef.current = null; };
  }, [data.trip_id]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !stopLayerRef.current) return;
    stopLayerRef.current.clearLayers();
    const points = [];
    if (data.route_path?.length) {
      L.polyline(data.route_path.map(([lat, lng]) => [lat, lng]), { color: '#159b45', weight: 5, opacity: 0.75 }).addTo(stopLayerRef.current);
      data.route_path.forEach(([lat, lng]) => points.push([lat, lng]));
    }
    data.stops.filter((stop) => stop.lat != null && stop.lng != null).forEach((stop) => {
      points.push([stop.lat, stop.lng]);
      L.marker([stop.lat, stop.lng], { icon: stopPinIcon(selectedId === stop.id, stop.passed), keyboard: false })
        .bindTooltip(stop.name, { direction: 'top', offset: [0, -26] }).on('click', () => onSelect(selectedId === stop.id ? null : stop.id)).addTo(stopLayerRef.current);
    });
    if (fittedRef.current !== data.trip_id && points.length) { map.fitBounds(points, { padding: [24, 24] }); fittedRef.current = data.trip_id; }
  }, [data.stops, data.route_path, selectedId, data.trip_id]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!position) { if (markerRef.current) { markerRef.current.remove(); markerRef.current = null; } return; }
    const latLng = [position.latitude, position.longitude];
    if (!markerRef.current) {
      markerRef.current = L.marker(latLng, { icon: unitIcon(position.heading, data.vehicle_label), zIndexOffset: 1000 }).addTo(map);
    } else {
      markerRef.current.setLatLng(latLng);
      markerRef.current.setIcon(unitIcon(position.heading, data.vehicle_label));
    }
  }, [position?.latitude, position?.longitude, position?.heading, data.vehicle_label, data.trip_id]);
  return <div className="live-map" ref={elementRef} role="img" aria-label="Mapa del recorrido y la ubicación de la unidad" />;
}
