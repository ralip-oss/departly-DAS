import { AppLanguage } from '../types';

export interface CachedPlaceData {
  name: string;
  address: string;
  lat: number;
  lng: number;
  placeId?: string;
}

export interface CachedAutocompleteSuggestion {
  id: string;
  title: string;
  subtitle: string;
  fullText: string;
  placeId?: string;
  placePrediction?: any;
}

export interface CachedRouteSegment {
  path: Array<{ lat: number; lng: number }>;
  strokeColor?: string;
}

export interface CachedRouteData {
  distanceKm: number;
  durationMin: number;
  source: 'routes_api' | 'directions_api' | 'estimate';
  segments?: CachedRouteSegment[];
  bounds?: {
    north: number;
    south: number;
    east: number;
    west: number;
  };
}

const SESSION_GEO_CACHE_PREFIX = 'departly_geo_v1:';
const SESSION_ROUTE_CACHE_PREFIX = 'departly_route_v1:';

// In-memory dictionaries (never use global `Map` to avoid @vis.gl/react-google-maps shadowing issues)
const autocompleteCache: Record<string, CachedAutocompleteSuggestion[]> = {};
const placeByIdCache: Record<string, CachedPlaceData> = {};
const placeByQueryCache: Record<string, CachedPlaceData | null> = {};
const reverseGeocodeCache: Record<string, string> = {};
const routeDataCache: Record<string, CachedRouteData> = {};

const inFlightPlaceById: Record<string, Promise<CachedPlaceData | null> | undefined> = {};
const inFlightGeocodeByQuery: Record<string, Promise<CachedPlaceData | null> | undefined> = {};
const inFlightReverseGeocode: Record<string, Promise<string | null> | undefined> = {};
const inFlightRouteRequests: Record<string, Promise<CachedRouteData> | undefined> = {};

let geocodingQuotaBlocked = false;
let placesQuotaBlocked = false;
let routesQuotaBlocked = false;
let lastQuotaErrorReason: string | null = null;

export function normalizeGeoQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

function readSessionJson<T>(key: string): T | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeSessionJson(key: string, value: unknown): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore sessionStorage quota errors silently
  }
}

export function isMapsQuotaOrBillingError(errOrStatus: unknown): boolean {
  const msg = String(
    (errOrStatus as { message?: string; status?: string; code?: string })?.message ||
      (errOrStatus as { status?: string })?.status ||
      (errOrStatus as { code?: string })?.code ||
      errOrStatus ||
      ''
  ).toUpperCase();

  return (
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_DAILY_LIMIT') ||
    msg.includes('QUOTA') ||
    msg.includes('BILLING') ||
    msg.includes('429') ||
    msg.includes('RATE_LIMIT') ||
    msg.includes('RATELIMIT') ||
    (msg.includes('REQUEST_DENIED') && (msg.includes('BILLING') || msg.includes('QUOTA') || msg.includes('KEY')))
  );
}

export function isMapsBillingOrApiDisabledError(errOrStatus: unknown): boolean {
  const msg = String(
    (errOrStatus as { message?: string; status?: string })?.message ||
      (errOrStatus as { status?: string })?.status ||
      errOrStatus ||
      ''
  ).toUpperCase();

  return (
    msg.includes('REQUEST_DENIED') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('API_NOT_ACTIVATED') ||
    msg.includes('LEGACYAPINOTACTIVATED') ||
    msg.includes('BILLING')
  );
}

export function getQuotaErrorMessage(language: AppLanguage = 'pt'): string {
  return language === 'en'
    ? 'Google Maps API quota or billing limit reached. Please wait a moment or check billing/quota in Google Cloud.'
    : 'Limite de pedidos ou faturação da API Google Maps atingido. Aguarde alguns instantes ou verifique a faturação no Google Cloud.';
}

export function getServiceUnavailableMessage(language: AppLanguage = 'pt'): string {
  return language === 'en'
    ? 'Address lookup service unavailable or denied. Please verify your Google Maps API key and billing settings.'
    : 'Serviço de pesquisa de moradas indisponível ou recusado. Verifique a chave API e a faturação do Google Maps.';
}

export function notifyQuotaExceeded(reason?: string): void {
  if (reason) lastQuotaErrorReason = reason;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('gmp-quota-exceeded', {
        detail: { reason: lastQuotaErrorReason },
      })
    );
  }
}

export function isGeocodingQuotaBlocked(): boolean {
  return geocodingQuotaBlocked;
}

export function isPlacesQuotaBlocked(): boolean {
  return placesQuotaBlocked;
}

export function isRoutesQuotaBlocked(): boolean {
  return routesQuotaBlocked;
}

export function markPlacesQuotaBlocked(reason?: string): void {
  placesQuotaBlocked = true;
  notifyQuotaExceeded(reason);
}

export function markGeocodingQuotaBlocked(reason?: string): void {
  geocodingQuotaBlocked = true;
  notifyQuotaExceeded(reason);
}

export function markRoutesQuotaBlocked(reason?: string): void {
  routesQuotaBlocked = true;
  notifyQuotaExceeded(reason);
}

// ---------- Autocomplete Cache ----------
export function getCachedAutocomplete(
  query: string,
  language: AppLanguage
): CachedAutocompleteSuggestion[] | null {
  const key = `${language}::${normalizeGeoQuery(query)}`;
  return autocompleteCache[key] ?? null;
}

export function setCachedAutocomplete(
  query: string,
  language: AppLanguage,
  suggestions: CachedAutocompleteSuggestion[]
): void {
  const key = `${language}::${normalizeGeoQuery(query)}`;
  autocompleteCache[key] = suggestions;
}

// ---------- Place / Geocode Cache ----------
export function getCachedPlaceById(placeId?: string): CachedPlaceData | null {
  if (!placeId) return null;
  if (placeByIdCache[placeId]) return placeByIdCache[placeId];
  const fromSession = readSessionJson<CachedPlaceData>(`${SESSION_GEO_CACHE_PREFIX}pid:${placeId}`);
  if (fromSession) {
    placeByIdCache[placeId] = fromSession;
    return fromSession;
  }
  return null;
}

export function cachePlaceResult(place: CachedPlaceData, rawQuery?: string): void {
  if (place.placeId) {
    placeByIdCache[place.placeId] = place;
    writeSessionJson(`${SESSION_GEO_CACHE_PREFIX}pid:${place.placeId}`, place);
  }
  const normAddr = normalizeGeoQuery(place.address);
  if (normAddr) {
    placeByQueryCache[normAddr] = place;
    writeSessionJson(`${SESSION_GEO_CACHE_PREFIX}addr:${normAddr}`, place);
  }
  if (rawQuery) {
    const normRaw = normalizeGeoQuery(rawQuery);
    if (normRaw) {
      placeByQueryCache[normRaw] = place;
      writeSessionJson(`${SESSION_GEO_CACHE_PREFIX}addr:${normRaw}`, place);
    }
  }
}

export function getCachedPlaceByAddress(address: string): CachedPlaceData | null | undefined {
  const norm = normalizeGeoQuery(address);
  if (!norm) return undefined;
  if (norm in placeByQueryCache) {
    return placeByQueryCache[norm];
  }
  const fromSession = readSessionJson<CachedPlaceData>(`${SESSION_GEO_CACHE_PREFIX}addr:${norm}`);
  if (fromSession) {
    placeByQueryCache[norm] = fromSession;
    return fromSession;
  }
  return undefined;
}

// ---------- Cached Geocoding Helpers (Never called on keystrokes!) ----------
async function getGeocoderInstance(): Promise<google.maps.Geocoder | null> {
  if (typeof window === 'undefined' || !window.google?.maps) return null;
  try {
    const geocodingLib = (await window.google.maps.importLibrary(
      'geocoding'
    )) as google.maps.GeocodingLibrary;
    if (geocodingLib?.Geocoder) {
      return new geocodingLib.Geocoder();
    }
  } catch {
    // Fallback to global constructor if importLibrary('geocoding') isn't supported
  }
  if (window.google.maps.Geocoder) {
    return new window.google.maps.Geocoder();
  }
  return null;
}

export async function geocodeAddressOnce(
  address: string,
  language: AppLanguage = 'pt'
): Promise<{ place: CachedPlaceData | null; error?: string }> {
  const norm = normalizeGeoQuery(address);
  if (!norm) return { place: null };

  const cached = getCachedPlaceByAddress(address);
  if (cached !== undefined) {
    return { place: cached };
  }

  if (geocodingQuotaBlocked) {
    return { place: null, error: getQuotaErrorMessage(language) };
  }

  const existingPromise = inFlightGeocodeByQuery[norm];
  if (existingPromise) {
    const place = await existingPromise;
    return { place };
  }

  let errorMsg: string | undefined;
  const promise = (async (): Promise<CachedPlaceData | null> => {
    const geocoder = await getGeocoderInstance();
    if (!geocoder) return null;

    try {
      const response = await geocoder.geocode({
        address: address.trim(),
        region: language === 'pt' ? 'pt' : undefined,
      });
      const top = response?.results?.[0];
      if (top?.geometry?.location) {
        const loc = top.geometry.location;
        const lat = typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat);
        const lng = typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng);
        const resolved: CachedPlaceData = {
          name: top.formatted_address?.split(',')[0]?.trim() || address.trim(),
          address: top.formatted_address || address.trim(),
          lat,
          lng,
          placeId: top.place_id,
        };
        cachePlaceResult(resolved, address);
        return resolved;
      }
      // Cache negative miss in memory for this session to avoid duplicate lookups for unresolvable text
      placeByQueryCache[norm] = null;
      return null;
    } catch (err) {
      if (isMapsQuotaOrBillingError(err)) {
        markGeocodingQuotaBlocked(String(err));
        errorMsg = getQuotaErrorMessage(language);
        console.warn('[Departly Maps] Geocoding Service quota/billing limit reached; halting further geocode calls.');
      } else if (isMapsBillingOrApiDisabledError(err)) {
        errorMsg = getServiceUnavailableMessage(language);
        console.warn('[Departly Maps] Geocoding Service denied:', err);
      } else {
        // Cache ZERO_RESULTS or transient misses for this exact string to avoid spam loops
        const msg = String(err || '').toUpperCase();
        if (msg.includes('ZERO_RESULTS')) {
          placeByQueryCache[norm] = null;
        }
      }
      return null;
    } finally {
      delete inFlightGeocodeByQuery[norm];
    }
  })();

  inFlightGeocodeByQuery[norm] = promise;
  const place = await promise;
  return { place, error: errorMsg };
}

export async function geocodePlaceIdOnce(
  placeId: string,
  fallbackTitle: string,
  fallbackAddress: string,
  language: AppLanguage = 'pt'
): Promise<{ place: CachedPlaceData | null; error?: string }> {
  const cached = getCachedPlaceById(placeId);
  if (cached) return { place: cached };

  if (geocodingQuotaBlocked) {
    return { place: null, error: getQuotaErrorMessage(language) };
  }

  const existing = inFlightPlaceById[placeId];
  if (existing) {
    return { place: await existing };
  }

  let errorMsg: string | undefined;
  const promise = (async (): Promise<CachedPlaceData | null> => {
    const geocoder = await getGeocoderInstance();
    if (!geocoder) return null;

    try {
      const response = await geocoder.geocode({ placeId });
      const top = response?.results?.[0];
      if (top?.geometry?.location) {
        const loc = top.geometry.location;
        const lat = typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat);
        const lng = typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng);
        const resolved: CachedPlaceData = {
          name: fallbackTitle,
          address: top.formatted_address || fallbackAddress,
          lat,
          lng,
          placeId,
        };
        cachePlaceResult(resolved, fallbackAddress);
        return resolved;
      }
      return null;
    } catch (err) {
      if (isMapsQuotaOrBillingError(err)) {
        markGeocodingQuotaBlocked(String(err));
        errorMsg = getQuotaErrorMessage(language);
        console.warn('[Departly Maps] Geocoding Service quota/billing limit reached.');
      } else if (isMapsBillingOrApiDisabledError(err)) {
        errorMsg = getServiceUnavailableMessage(language);
      }
      return null;
    } finally {
      delete inFlightPlaceById[placeId];
    }
  })();

  inFlightPlaceById[placeId] = promise;
  const place = await promise;
  return { place, error: errorMsg };
}

export async function reverseGeocodeOnce(
  lat: number,
  lng: number,
  language: AppLanguage = 'pt'
): Promise<{ address: string | null; error?: string }> {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  if (reverseGeocodeCache[key]) {
    return { address: reverseGeocodeCache[key] };
  }
  const fromSession = readSessionJson<string>(`${SESSION_GEO_CACHE_PREFIX}rev:${key}`);
  if (fromSession) {
    reverseGeocodeCache[key] = fromSession;
    return { address: fromSession };
  }

  if (geocodingQuotaBlocked) {
    return { address: null, error: getQuotaErrorMessage(language) };
  }

  const existing = inFlightReverseGeocode[key];
  if (existing) {
    return { address: await existing };
  }

  let errorMsg: string | undefined;
  const promise = (async (): Promise<string | null> => {
    const geocoder = await getGeocoderInstance();
    if (!geocoder) return null;

    try {
      const response = await geocoder.geocode({ location: { lat, lng } });
      const formatted = response?.results?.[0]?.formatted_address || null;
      if (formatted) {
        reverseGeocodeCache[key] = formatted;
        writeSessionJson(`${SESSION_GEO_CACHE_PREFIX}rev:${key}`, formatted);
      }
      return formatted;
    } catch (err) {
      if (isMapsQuotaOrBillingError(err)) {
        markGeocodingQuotaBlocked(String(err));
        errorMsg = getQuotaErrorMessage(language);
        console.warn('[Departly Maps] Reverse geocoding quota/billing limit reached.');
      } else if (isMapsBillingOrApiDisabledError(err)) {
        errorMsg = getServiceUnavailableMessage(language);
      }
      return null;
    } finally {
      delete inFlightReverseGeocode[key];
    }
  })();

  inFlightReverseGeocode[key] = promise;
  const address = await promise;
  return { address, error: errorMsg };
}

// ---------- Route Cache & In-Flight Deduplication ----------
export function buildRouteCacheKey(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  travelMode: string
): string {
  return `${origin.lat.toFixed(5)},${origin.lng.toFixed(5)}->${destination.lat.toFixed(5)},${destination.lng.toFixed(5)}:${travelMode}`;
}

export function getCachedRouteData(key: string): CachedRouteData | null {
  if (routeDataCache[key]) return routeDataCache[key];
  const fromSession = readSessionJson<CachedRouteData>(`${SESSION_ROUTE_CACHE_PREFIX}${key}`);
  if (fromSession) {
    routeDataCache[key] = fromSession;
    return fromSession;
  }
  return null;
}

export function setCachedRouteData(key: string, data: CachedRouteData): void {
  routeDataCache[key] = data;
  // Store lightweight version (without huge segment path arrays if over size, or store full if compact)
  writeSessionJson(`${SESSION_ROUTE_CACHE_PREFIX}${key}`, {
    distanceKm: data.distanceKm,
    durationMin: data.durationMin,
    source: data.source,
    bounds: data.bounds,
    // Keep up to 350 points in sessionStorage to stay compact while preserving road shape across mounts
    segments: data.segments?.map((seg) => ({
      strokeColor: seg.strokeColor,
      path:
        seg.path.length > 350
          ? seg.path.filter((_, idx) => idx === 0 || idx === seg.path.length - 1 || idx % 2 === 0)
          : seg.path,
    })),
  });
}

export function getInFlightRouteRequest(key: string): Promise<CachedRouteData> | undefined {
  return inFlightRouteRequests[key];
}

export function setInFlightRouteRequest(
  key: string,
  promise: Promise<CachedRouteData>
): void {
  inFlightRouteRequests[key] = promise;
  void promise.finally(() => {
    if (inFlightRouteRequests[key] === promise) {
      delete inFlightRouteRequests[key];
    }
  });
}
