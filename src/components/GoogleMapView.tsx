// Source: Google Maps Platform Code Assist
import React, { useState, useEffect, useRef } from 'react';
import { Map, AdvancedMarker, Pin, useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import { Navigation, ExternalLink } from 'lucide-react';
import { AppLanguage } from '../types';
import { getTransitModeMeta, StoredTransitMode } from '../utils/transitMode';
import { fetchAndCacheGoogleRoute } from '../utils/routeCalculator';

export interface MapEndpoint {
  lat: number;
  lng: number;
  title?: string;
}

interface GoogleMapViewProps {
  origin?: MapEndpoint | null;
  destination?: MapEndpoint | null;
  transitMode?: StoredTransitMode;
  height?: string;
  zoom?: number;
  className?: string;
  theme?: 'light' | 'dark';
  showTraffic?: boolean;
  language?: AppLanguage;
  onRouteComputed?: (metrics: { distanceKm: number; durationMin: number }) => void;
}

const DEFAULT_VIEWPORT_CENTER = { lat: 38.7223, lng: -9.1485 };

const MapRouteOverlay: React.FC<{
  origin: MapEndpoint;
  destination: MapEndpoint;
  transitMode: StoredTransitMode;
  travelMode: google.maps.TravelModeString;
  showTraffic?: boolean;
  onRouteComputed?: (metrics: { distanceKm: number; durationMin: number }) => void;
}> = ({ origin, destination, transitMode, travelMode, showTraffic = true, onRouteComputed }) => {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const trafficLayerRef = useRef<google.maps.TrafficLayer | null>(null);
  const lastRenderedKeyRef = useRef<string | null>(null);
  const onRouteComputedRef = useRef(onRouteComputed);

  useEffect(() => {
    onRouteComputedRef.current = onRouteComputed;
  }, [onRouteComputed]);

  const originLat = origin.lat;
  const originLng = origin.lng;
  const destLat = destination.lat;
  const destLng = destination.lng;

  // Toggle Google Maps Traffic Layer independently of route fetching
  useEffect(() => {
    if (!map || !window.google?.maps) return;
    if (showTraffic) {
      if (!trafficLayerRef.current) {
        trafficLayerRef.current = new window.google.maps.TrafficLayer();
      }
      trafficLayerRef.current.setMap(map);
    } else if (trafficLayerRef.current) {
      trafficLayerRef.current.setMap(null);
    }
    return () => {
      if (trafficLayerRef.current) {
        trafficLayerRef.current.setMap(null);
        trafficLayerRef.current = null;
      }
    };
  }, [map, showTraffic]);

  // Compute and render cached real road geometry via Google Maps Routes / Directions
  useEffect(() => {
    if (!map || !window.google?.maps) return;

    const clearPolylines = () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };

    const requestKey = `${originLat.toFixed(5)},${originLng.toFixed(5)}->${destLat.toFixed(5)},${destLng.toFixed(5)}:${travelMode}`;

    // If this exact key already has active polylines on this map instance, skip redraw/refetch
    if (lastRenderedKeyRef.current === requestKey && polylinesRef.current.length > 0) {
      polylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      return;
    }

    let cancelled = false;
    clearPolylines();

    // Pre-fit bounds to endpoints while route geometry resolves
    try {
      const bounds = new window.google.maps.LatLngBounds();
      bounds.extend(new window.google.maps.LatLng(originLat, originLng));
      bounds.extend(new window.google.maps.LatLng(destLat, destLng));
      map.fitBounds(bounds, { top: 45, bottom: 45, left: 45, right: 45 });
    } catch {
      map.setCenter({
        lat: (originLat + destLat) / 2,
        lng: (originLng + destLng) / 2,
      });
    }

    void fetchAndCacheGoogleRoute(
      { lat: originLat, lng: originLng },
      { lat: destLat, lng: destLng },
      transitMode,
      routesLib
    ).then((routeData) => {
      if (cancelled) return;
      lastRenderedKeyRef.current = requestKey;

      if (routeData.segments && routeData.segments.length > 0) {
        const rendered = routeData.segments.map(
          (seg) =>
            new window.google.maps.Polyline({
              map,
              path: seg.path,
              strokeColor: seg.strokeColor || '#0284C7',
              strokeWeight: 5,
              strokeOpacity: 0.92,
            })
        );
        polylinesRef.current = rendered;

        if (routeData.bounds) {
          map.fitBounds(routeData.bounds, { top: 40, bottom: 40, left: 40, right: 40 });
        } else {
          const b = new window.google.maps.LatLngBounds();
          routeData.segments.forEach((seg) => seg.path.forEach((pt) => b.extend(pt)));
          map.fitBounds(b, { top: 40, bottom: 40, left: 40, right: 40 });
        }
      }

      onRouteComputedRef.current?.({
        distanceKm: routeData.distanceKm,
        durationMin: routeData.durationMin,
      });
    });

    return () => {
      cancelled = true;
      clearPolylines();
      lastRenderedKeyRef.current = null;
    };
  }, [map, routesLib, originLat, originLng, destLat, destLng, transitMode, travelMode]);

  return null;
};

export const GoogleMapView: React.FC<GoogleMapViewProps> = ({
  origin = null,
  destination = null,
  transitMode = 'car',
  height = '240px',
  zoom = 12,
  className = '',
  showTraffic = true,
  language = 'pt',
  onRouteComputed,
}) => {
  const [activePin, setActivePin] = useState<'origin' | 'dest' | null>(null);
  const modeMeta = getTransitModeMeta(transitMode, language);

  const hasBothEndpoints = Boolean(origin && destination);
  const initialCenter = hasBothEndpoints && origin && destination
    ? {
        lat: (origin.lat + destination.lat) / 2,
        lng: (origin.lng + destination.lng) / 2,
      }
    : origin
    ? { lat: origin.lat, lng: origin.lng }
    : destination
    ? { lat: destination.lat, lng: destination.lng }
    : DEFAULT_VIEWPORT_CENTER;

  return (
    <div
      className={`relative w-full rounded-2xl overflow-hidden border border-[#E1E6F0] dark:border-[#243248] shadow-sm select-none ${className}`}
      style={{ height }}
    >
      <Map
        mapId="DEMO_MAP_ID"
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        defaultCenter={initialCenter}
        defaultZoom={zoom}
        gestureHandling="greedy"
        disableDefaultUI={false}
        mapTypeControl={false}
        streetViewControl={false}
        fullscreenControl={false}
        style={{ width: '100%', height: '100%' }}
      >
        {/* Real Google Maps Road Route Overlay only when both Origin and Destination exist */}
        {origin && destination && (
          <MapRouteOverlay
            origin={origin}
            destination={destination}
            transitMode={transitMode}
            travelMode={modeMeta.googleTravelMode}
            showTraffic={showTraffic}
            onRouteComputed={onRouteComputed}
          />
        )}

        {/* Origin Marker (Point A) */}
        {origin && (
          <AdvancedMarker
            position={{ lat: origin.lat, lng: origin.lng }}
            title={origin.title || (language === 'en' ? 'Departure (Point A)' : 'Partida (Ponto A)')}
            onClick={() => setActivePin(activePin === 'origin' ? null : 'origin')}
          >
            <Pin
              background="#0284C7"
              borderColor="#0369A1"
              glyphColor="#FFFFFF"
              scale={1.15}
            />
          </AdvancedMarker>
        )}

        {/* Destination Marker (Point B) */}
        {destination && (
          <AdvancedMarker
            position={{ lat: destination.lat, lng: destination.lng }}
            title={destination.title || (language === 'en' ? 'Destination (Point B)' : 'Destino (Ponto B)')}
            onClick={() => setActivePin(activePin === 'dest' ? null : 'dest')}
          >
            <Pin
              background="#FF6B57"
              borderColor="#E11D48"
              glyphColor="#FFFFFF"
              scale={1.2}
            />
          </AdvancedMarker>
        )}
      </Map>

      {/* Top-right Open in Google Maps link (shown only when a route exists) */}
      {origin && destination && (
        <div className="absolute top-2.5 right-2.5 flex items-center pointer-events-none z-10">
          <a
            href={`https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lng}&destination=${destination.lat},${destination.lng}&travelmode=${modeMeta.mapsUrlMode}`}
            target="_blank"
            rel="noopener noreferrer"
            className="px-2.5 py-1 rounded-full bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200 dark:border-slate-800 shadow-sm font-mono-telemetry text-[10px] font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline flex items-center gap-1 pointer-events-auto"
          >
            <Navigation size={10} />
            <span>{language === 'en' ? 'Open in Maps' : 'Abrir no Maps'}</span>
            <ExternalLink size={10} />
          </a>
        </div>
      )}
    </div>
  );
};
