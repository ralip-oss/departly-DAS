import { StoredTransitMode, getTransitModeMeta } from './transitMode';
import {
  CachedRouteData,
  CachedRouteSegment,
  buildRouteCacheKey,
  getCachedRouteData,
  setCachedRouteData,
  getInFlightRouteRequest,
  setInFlightRouteRequest,
  isRoutesQuotaBlocked,
  markRoutesQuotaBlocked,
  isMapsQuotaOrBillingError,
} from './mapsCache';

export interface RouteMetrics {
  distanceKm: number;
  durationMin: number;
  source: 'routes_api' | 'directions_api' | 'estimate';
}

export function computeHaversineEstimate(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  transitMode: StoredTransitMode = 'car'
): RouteMetrics {
  const R = 6371;
  const dLat = ((destination.lat - origin.lat) * Math.PI) / 180;
  const dLon = ((destination.lng - origin.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((origin.lat * Math.PI) / 180) *
      Math.cos((destination.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const straightDist = R * c;
  const roadDist = Math.max(0.5, Number((straightDist * 1.32).toFixed(1)));
  const modeMeta = getTransitModeMeta(transitMode);
  const durationMin = Math.max(4, Math.round(roadDist * modeMeta.minPerKmFallback));

  return {
    distanceKm: roadDist,
    durationMin,
    source: 'estimate',
  };
}

function latLngToLiteral(pt: google.maps.LatLng | google.maps.LatLngLiteral): {
  lat: number;
  lng: number;
} {
  return {
    lat: typeof pt.lat === 'function' ? pt.lat() : Number(pt.lat),
    lng: typeof pt.lng === 'function' ? pt.lng() : Number(pt.lng),
  };
}

function boundsToLiteral(
  bounds?: google.maps.LatLngBounds | null
): CachedRouteData['bounds'] | undefined {
  if (!bounds) return undefined;
  try {
    const ne = bounds.getNorthEast();
    const sw = bounds.getSouthWest();
    return {
      north: ne.lat(),
      east: ne.lng(),
      south: sw.lat(),
      west: sw.lng(),
    };
  } catch {
    return undefined;
  }
}

export async function fetchAndCacheGoogleRoute(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  transitMode: StoredTransitMode = 'car',
  providedRoutesLib?: google.maps.RoutesLibrary | null
): Promise<CachedRouteData> {
  const modeMeta = getTransitModeMeta(transitMode);
  const travelMode = modeMeta.googleTravelMode;
  const cacheKey = buildRouteCacheKey(origin, destination, travelMode);

  // 1. Return cached route immediately if available
  const cached = getCachedRouteData(cacheKey);
  if (cached) {
    return cached;
  }

  // 2. Share in-flight request if already executing (deduplicates TripCreation/LiveMap + GoogleMapView)
  const inFlight = getInFlightRouteRequest(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  // 3. Respect quota circuit breaker (never spam API when blocked)
  if (isRoutesQuotaBlocked() || typeof window === 'undefined' || !window.google?.maps) {
    const fallback = computeHaversineEstimate(origin, destination, transitMode);
    return fallback;
  }

  const requestPromise = (async (): Promise<CachedRouteData> => {
    // A. Primary: Modern Google Maps Routes API via JS SDK (Route.computeRoutes)
    try {
      const routesLib =
        providedRoutesLib ||
        ((await window.google.maps.importLibrary('routes')) as google.maps.RoutesLibrary);

      const RouteClass =
        routesLib?.Route ||
        (
          window.google.maps as unknown as {
            routes?: { Route?: typeof google.maps.routes.Route };
          }
        )?.routes?.Route;

      if (RouteClass?.computeRoutes) {
        const res = await RouteClass.computeRoutes({
          origin: { lat: origin.lat, lng: origin.lng },
          destination: { lat: destination.lat, lng: destination.lng },
          travelMode,
          fields: ['path', 'distanceMeters', 'durationMillis', 'viewport', 'legs'],
        });

        const primaryRoute = res?.routes?.[0];
        if (primaryRoute) {
          const estimate = computeHaversineEstimate(origin, destination, transitMode);
          const distanceKm =
            typeof primaryRoute.distanceMeters === 'number' && primaryRoute.distanceMeters > 0
              ? Math.max(0.2, Number((primaryRoute.distanceMeters / 1000).toFixed(1)))
              : estimate.distanceKm;
          const durationMin =
            typeof primaryRoute.durationMillis === 'number' && primaryRoute.durationMillis > 0
              ? Math.max(1, Math.round(primaryRoute.durationMillis / 60000))
              : estimate.durationMin;

          const segments: CachedRouteSegment[] = [];
          try {
            const polylines =
              typeof primaryRoute.createPolylines === 'function'
                ? primaryRoute.createPolylines()
                : [];
            polylines.forEach((poly) => {
              const arr = poly.getPath?.().getArray?.() || [];
              if (arr.length > 0) {
                segments.push({
                  path: arr.map(latLngToLiteral),
                  strokeColor:
                    travelMode === 'TRANSIT'
                      ? (poly.get('strokeColor') as string | undefined) || '#0284C7'
                      : '#0284C7',
                });
              }
              poly.setMap(null);
            });
          } catch {
            // Fall back to primaryRoute.path below
          }

          if (segments.length === 0 && primaryRoute.path && primaryRoute.path.length > 0) {
            segments.push({
              path: primaryRoute.path.map(latLngToLiteral),
              strokeColor: '#0284C7',
            });
          }

          const routeData: CachedRouteData = {
            distanceKm,
            durationMin,
            source: 'routes_api',
            segments: segments.length > 0 ? segments : undefined,
            bounds: boundsToLiteral(primaryRoute.viewport),
          };
          setCachedRouteData(cacheKey, routeData);
          return routeData;
        }
      }
    } catch (err) {
      if (isMapsQuotaOrBillingError(err)) {
        markRoutesQuotaBlocked(String(err));
        console.warn('[Departly Maps] Routes API quota/billing limit reached; using offline estimate.');
        const fallback = computeHaversineEstimate(origin, destination, transitMode);
        setCachedRouteData(cacheKey, fallback);
        return fallback;
      }
      console.warn('[routeCalculator] Route.computeRoutes failed, trying DirectionsService:', err);
    }

    // B. Secondary fallback: DirectionsService (only if not quota-blocked)
    if (!isRoutesQuotaBlocked() && window.google?.maps?.DirectionsService) {
      try {
        const ds = new window.google.maps.DirectionsService();
        const travelModeEnum =
          travelMode === 'TRANSIT'
            ? google.maps.TravelMode.TRANSIT
            : travelMode === 'BICYCLING'
            ? google.maps.TravelMode.BICYCLING
            : google.maps.TravelMode.DRIVING;

        const dirResult = await new Promise<{
          result: google.maps.DirectionsResult | null;
          status: string;
        }>((resolve) => {
          ds.route(
            {
              origin: { lat: origin.lat, lng: origin.lng },
              destination: { lat: destination.lat, lng: destination.lng },
              travelMode: travelModeEnum,
            },
            (result, status) => {
              resolve({ result, status: String(status) });
            }
          );
        });

        if (isMapsQuotaOrBillingError(dirResult.status)) {
          markRoutesQuotaBlocked(dirResult.status);
          console.warn('[Departly Maps] DirectionsService quota/billing limit reached.');
          const fallback = computeHaversineEstimate(origin, destination, transitMode);
          setCachedRouteData(cacheKey, fallback);
          return fallback;
        }

        const primary = dirResult.result?.routes?.[0];
        const leg = primary?.legs?.[0];
        if (primary) {
          const estimate = computeHaversineEstimate(origin, destination, transitMode);
          const distanceKm =
            typeof leg?.distance?.value === 'number' && leg.distance.value > 0
              ? Math.max(0.2, Number((leg.distance.value / 1000).toFixed(1)))
              : estimate.distanceKm;
          const durationMin =
            typeof leg?.duration?.value === 'number' && leg.duration.value > 0
              ? Math.max(1, Math.round(leg.duration.value / 60))
              : estimate.durationMin;

          const segments: CachedRouteSegment[] =
            primary.overview_path && primary.overview_path.length > 0
              ? [
                  {
                    path: primary.overview_path.map(latLngToLiteral),
                    strokeColor: '#0284C7',
                  },
                ]
              : [];

          const routeData: CachedRouteData = {
            distanceKm,
            durationMin,
            source: 'directions_api',
            segments: segments.length > 0 ? segments : undefined,
            bounds: boundsToLiteral(primary.bounds),
          };
          setCachedRouteData(cacheKey, routeData);
          return routeData;
        }
      } catch (err) {
        if (isMapsQuotaOrBillingError(err)) {
          markRoutesQuotaBlocked(String(err));
        } else {
          console.warn('[routeCalculator] DirectionsService failed:', err);
        }
      }
    }

    // C. Fallback estimate (latched in cache so identical failures don't loop)
    const fallback = computeHaversineEstimate(origin, destination, transitMode);
    setCachedRouteData(cacheKey, fallback);
    return fallback;
  })();

  setInFlightRouteRequest(cacheKey, requestPromise);
  return requestPromise;
}

export async function computeGoogleRouteMetrics(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  transitMode: StoredTransitMode = 'car'
): Promise<RouteMetrics> {
  const data = await fetchAndCacheGoogleRoute(origin, destination, transitMode);
  return {
    distanceKm: data.distanceKm,
    durationMin: data.durationMin,
    source: data.source,
  };
}
