// Source: Google Maps Platform Code Assist
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { TripEvent, UserProfile, AppLanguage } from '../types';
import { GoogleMapView } from '../components/GoogleMapView';
import { PlacesAutocompleteInput, PlaceResult } from '../components/PlacesAutocompleteInput';
import { Button } from '../components/UIComponents';
import {
  MapPin,
  Navigation,
  AlertTriangle,
  CheckCircle2,
  Activity,
  Plus,
  Compass,
  Mail,
} from 'lucide-react';
import { translations } from '../i18n';
import { formatDuration } from '../utils/formatTime';
import { computeTripLiveEta } from '../utils/etaCalculator';
import {
  TRANSIT_MODE_OPTIONS,
  StoredTransitMode,
  getTransitModeMeta,
  getEarliestPendingTrip,
  sortPendingTripsChronologically,
} from '../utils/transitMode';
import { computeGoogleRouteMetrics } from '../utils/routeCalculator';

interface LiveMapScreenProps {
  trips: TripEvent[];
  profile: UserProfile;
  currentTime?: Date;
  onSelectTrip: (trip: TripEvent) => void;
  onOpenVoiceHUD: (trip?: TripEvent) => void;
  onOpenNewTrip: () => void;
  onMarkDeparted: (tripId: string) => void;
  onDeleteTrip?: (tripId: string) => void;
  language?: AppLanguage;
}

export const LiveMapScreen: React.FC<LiveMapScreenProps> = ({
  trips,
  profile,
  currentTime = new Date(),
  onOpenVoiceHUD,
  onOpenNewTrip,
  onMarkDeparted,
  language = 'pt',
}) => {
  const isEn = language === 'en';
  const t = translations[language];

  const pendingTrips = sortPendingTripsChronologically(trips);

  // Active trip selection (defaults to earliest pending trip if any; empty string = custom A->B mode)
  const [selectedTripId, setSelectedTripId] = useState<string>(() => {
    const firstPending = getEarliestPendingTrip(trips);
    return firstPending ? firstPending.id : '';
  });

  // Sync selected trip when pending trips change
  useEffect(() => {
    if (selectedTripId && !pendingTrips.some((tr) => tr.id === selectedTripId)) {
      const nextPending = pendingTrips[0];
      setSelectedTripId(nextPending ? nextPending.id : '');
    }
  }, [pendingTrips, selectedTripId]);

  // Custom Route Simulator State: clean initial state (no hardcoded Lisbon addresses)
  const [simOrigin, setSimOrigin] = useState<PlaceResult | null>(null);
  const [simDest, setSimDest] = useState<PlaceResult | null>(null);
  const [simOriginText, setSimOriginText] = useState('');
  const [simDestText, setSimDestText] = useState('');
  const [simTransitMode, setSimTransitMode] = useState<StoredTransitMode>(
    profile.primaryTransitMode || 'car'
  );
  const [customRouteMetrics, setCustomRouteMetrics] = useState<{
    distanceKm: number;
    durationMin: number;
  } | null>(null);
  const routeReqSeqRef = useRef(0);

  const activeTrip = pendingTrips.find((tr) => tr.id === selectedTripId) || null;
  const activeTransitMode: StoredTransitMode = activeTrip?.transitMode || simTransitMode;
  const modeMeta = getTransitModeMeta(activeTransitMode, language);
  const ModeIcon = modeMeta.icon;

  // Determine active coordinates and labels (no Lisbon fallback)
  const originCoords = activeTrip
    ? activeTrip.originCoordinates || null
    : simOrigin
    ? { lat: simOrigin.lat, lng: simOrigin.lng }
    : null;
  const destCoords = activeTrip
    ? activeTrip.destinationCoordinates || null
    : simDest
    ? { lat: simDest.lat, lng: simDest.lng }
    : null;

  const hasCustomRoute = Boolean(!activeTrip && simOrigin && simDest);
  const hasRouteCoords = Boolean(originCoords && destCoords);

  const originAddress = activeTrip?.originAddress || simOrigin?.address || '';
  const destAddress = activeTrip?.destinationAddress || simDest?.address || '';
  const clientOrTitle =
    activeTrip?.title || (isEn ? 'Custom Transit Route' : 'Trajeto Personalizado A → B');
  const smartBuffer = activeTrip?.smartBufferMin ?? profile.defaultBufferMin;

  const hasActiveTrip = Boolean(activeTrip);
  const simOriginLat = simOrigin?.lat ?? null;
  const simOriginLng = simOrigin?.lng ?? null;
  const simDestLat = simDest?.lat ?? null;
  const simDestLng = simDest?.lng ?? null;

  // Recalculate custom route metrics whenever primitive coordinates or simTransitMode change
  useEffect(() => {
    if (hasActiveTrip || simOriginLat === null || simOriginLng === null || simDestLat === null || simDestLng === null) {
      setCustomRouteMetrics(null);
      return;
    }
    const seq = ++routeReqSeqRef.current;
    void computeGoogleRouteMetrics(
      { lat: simOriginLat, lng: simOriginLng },
      { lat: simDestLat, lng: simDestLng },
      simTransitMode
    ).then((metrics) => {
      if (seq !== routeReqSeqRef.current) return;
      setCustomRouteMetrics({
        distanceKm: metrics.distanceKm,
        durationMin: metrics.durationMin,
      });
    });
  }, [hasActiveTrip, simOriginLat, simOriginLng, simDestLat, simDestLng, simTransitMode]);

  const handleMapRouteComputed = useCallback(
    (metrics: { distanceKm: number; durationMin: number }) => {
      if (!activeTrip) {
        setCustomRouteMetrics(metrics);
      }
    },
    [activeTrip]
  );

  const currentDistanceKm = activeTrip
    ? activeTrip.distanceKm
    : customRouteMetrics?.distanceKm ?? null;
  const currentTravelTimeMin = activeTrip
    ? activeTrip.travelTimeMin
    : customRouteMetrics?.durationMin ?? null;

  // Parse punctuality & ETA
  const calculatePunctuality = () => {
    if (activeTrip) {
      const live = computeTripLiveEta(activeTrip, currentTime);
      const diffMin = -live.delayMin;
      if (live.isLateByEta) {
        return {
          hasEta: true,
          status: 'late' as const,
          label: isEn ? 'LATE' : 'ATRASADO',
          etaStr: live.etaStr,
          diffMin,
          desc: isEn
            ? `ETA ${live.etaStr} (${live.delayMin}m after scheduled meeting)`
            : `ETA às ${live.etaStr} (${live.delayMin}m após o início da reunião)`,
        };
      }
      if (diffMin >= smartBuffer) {
        return {
          hasEta: true,
          status: 'early' as const,
          label: isEn ? 'SAFE MARGIN' : 'COM FOLGA',
          etaStr: live.etaStr,
          diffMin,
          desc: isEn
            ? `Arrival at ${live.etaStr} (+${diffMin}m protected safety buffer)`
            : `Chegada às ${live.etaStr} (+${diffMin}m de margem protegida)`,
        };
      }
      return {
        hasEta: true,
        status: 'on-time' as const,
        label: isEn ? 'ON TIME' : 'NO HORÁRIO',
        etaStr: live.etaStr,
        diffMin,
        desc: isEn
          ? `Arrival at ${live.etaStr} (Within scheduled departure window)`
          : `Chegada às ${live.etaStr} (Dentro da janela de partida)`,
      };
    }

    if (hasCustomRoute && currentTravelTimeMin !== null) {
      const etaDate = new Date(currentTime.getTime() + currentTravelTimeMin * 60 * 1000);
      const etaH = String(etaDate.getHours()).padStart(2, '0');
      const etaM = String(etaDate.getMinutes()).padStart(2, '0');
      const etaStr = `${etaH}:${etaM}`;
      return {
        hasEta: true,
        status: 'on-time' as const,
        label: modeMeta.shortLabel.toUpperCase(),
        etaStr,
        diffMin: smartBuffer,
        desc: isEn
          ? `Estimated arrival at ${etaStr} (${formatDuration(currentTravelTimeMin)})`
          : `Chegada prevista às ${etaStr} (${formatDuration(currentTravelTimeMin)})`,
      };
    }

    return {
      hasEta: false,
      status: 'on-time' as const,
      label: isEn ? 'STANDBY' : 'EM ESPERA',
      etaStr: '—',
      diffMin: 0,
      desc: isEn
        ? 'Select departure (A) and destination (B) to view the route.'
        : 'Selecione partida (A) e destino (B) para visualizar o percurso.',
    };
  };

  const punctuality = calculatePunctuality();

  // Traffic Telemetry
  const traffic = {
    congestionPct:
      activeTrip?.trafficCondition === 'heavy'
        ? 82
        : activeTrip?.trafficCondition === 'moderate'
        ? 48
        : 18,
    avgSpeedKmh:
      activeTrip?.trafficCondition === 'heavy'
        ? 24
        : activeTrip?.trafficCondition === 'moderate'
        ? 38
        : activeTransitMode === 'motorcycle'
        ? 16
        : activeTransitMode === 'metro'
        ? 28
        : 52,
    delayNotice:
      activeTrip?.trafficCondition === 'heavy'
        ? '+14 min'
        : activeTrip?.trafficCondition === 'moderate'
        ? '+5 min'
        : '0 min',
  };

  return (
    <div className="space-y-4 pb-16">
      {/* SCREEN HEADER */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-2 py-0.5 rounded-full bg-sky-100 dark:bg-sky-950/70 text-[#0284C7] dark:text-[#38BDF8] font-mono-telemetry text-[9px] font-bold uppercase tracking-wider">
              GOOGLE MAPS PLATFORM
            </span>
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
          </div>
          <h1 className="font-headline font-bold text-xl text-[#0F172A] dark:text-white mt-1 break-words">
            {isEn ? 'Live Transit Radar' : 'Radar de Trajeto em Tempo Real'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {isEn
              ? 'Real-time telemetry, road path calculation from A to B & smart punctuality.'
              : 'Telemetria ao vivo, traçado real de A para B e controlo de pontualidade.'}
          </p>
        </div>

        <button
          onClick={onOpenNewTrip}
          className="p-2.5 shrink-0 rounded-2xl bg-gradient-to-tr from-[#0284C7] to-[#29B6F6] text-white shadow-md shadow-[#29B6F6]/20 active:scale-95 transition-all"
          title={t.newTripBtn}
        >
          <Plus size={18} />
        </button>
      </div>

      {/* PENDING TRIP SELECTOR CHIPS + CUSTOM ROUTE CHIP */}
      {pendingTrips.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {pendingTrips.map((tr) => {
            const isSelected = tr.id === selectedTripId;
            return (
              <button
                key={tr.id}
                onClick={() => setSelectedTripId(tr.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-mono-telemetry font-semibold whitespace-nowrap transition-all flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-[#0284C7] text-white shadow-sm'
                    : 'bg-white dark:bg-[#10192A] text-slate-600 dark:text-slate-300 border border-[#E1E6F0] dark:border-[#243248] hover:border-slate-300'
                }`}
              >
                <MapPin size={12} className={isSelected ? 'text-white' : 'text-[#0284C7]'} />
                <span>{tr.title.length > 20 ? `${tr.title.slice(0, 20)}...` : tr.title}</span>
                <span className="text-[10px] opacity-80">({tr.scheduledTime})</span>
              </button>
            );
          })}
          <button
            onClick={() => setSelectedTripId('')}
            className={`px-3 py-1.5 rounded-full text-xs font-mono-telemetry font-semibold whitespace-nowrap transition-all flex items-center gap-1.5 ${
              selectedTripId === ''
                ? 'bg-[#0284C7] text-white shadow-sm'
                : 'bg-white dark:bg-[#10192A] text-slate-600 dark:text-slate-300 border border-[#E1E6F0] dark:border-[#243248] hover:border-slate-300'
            }`}
          >
            <Compass size={12} />
            <span>{isEn ? 'Custom A → B' : 'Personalizado A → B'}</span>
          </button>
        </div>
      )}

      {/* INTERACTIVE GOOGLE MAP CANVAS */}
      <div className="relative rounded-3xl overflow-hidden border border-[#E1E6F0] dark:border-[#243248] shadow-md">
        <GoogleMapView
          origin={originCoords ? { ...originCoords, title: originAddress } : null}
          destination={destCoords ? { ...destCoords, title: destAddress } : null}
          transitMode={activeTransitMode}
          height="300px"
          zoom={12}
          theme={profile.theme}
          showTraffic={true}
          language={language}
          onRouteComputed={handleMapRouteComputed}
        />

        {/* FLOATING STATUS OVERLAY ON THE MAP */}
        <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none">
          <div
            className={`max-w-full min-w-0 px-3 py-1.5 rounded-2xl backdrop-blur-md border shadow-lg flex items-center gap-2 pointer-events-auto transition-all ${
              !hasRouteCoords
                ? 'bg-slate-900/80 border-slate-700/70 text-slate-200'
                : punctuality.status === 'late'
                ? 'bg-rose-950/85 border-rose-500/50 text-rose-200'
                : punctuality.status === 'early'
                ? 'bg-emerald-950/85 border-emerald-500/50 text-emerald-200'
                : 'bg-sky-950/85 border-sky-500/50 text-sky-200'
            }`}
          >
            <span
              className={`w-2.5 h-2.5 shrink-0 rounded-full ${
                !hasRouteCoords
                  ? 'bg-slate-400'
                  : punctuality.status === 'late'
                  ? 'bg-rose-400 animate-ping'
                  : punctuality.status === 'early'
                  ? 'bg-emerald-400 animate-ping'
                  : 'bg-[#38BDF8] animate-ping'
              }`}
            />
            <div className="min-w-0 flex-1">
              <span className="font-mono-telemetry text-[10px] sm:text-[11px] font-bold uppercase tracking-wider block break-words leading-snug">
                {punctuality.label} // {punctuality.desc}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* TELEMETRY DASHBOARD CARD */}
      <div className="p-4 rounded-3xl bg-white dark:bg-[#10192A] border border-[#E1E6F0] dark:border-[#243248] shadow-sm space-y-4">
        {/* Origin -> Destination Trip Details */}
        <div className="space-y-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-w-0">
            <span className="font-mono-telemetry text-[10px] uppercase font-bold text-slate-400 shrink-0">
              {isEn ? 'ACTIVE ROUTE TRAJECTORY' : 'TRAJETÓRIA DO TRAJETO'}
            </span>
            <span className="font-mono-telemetry text-xs font-bold text-[#0284C7] dark:text-[#38BDF8] min-w-0 max-w-full truncate inline-flex items-center gap-1">
              <ModeIcon size={12} className="shrink-0" />
              <span className="truncate">{clientOrTitle}</span>
            </span>
          </div>

          <div className="space-y-2">
            {/* Origin (A) */}
            <div className="flex items-start gap-2.5">
              <div className="w-5 h-5 rounded-full bg-sky-100 dark:bg-sky-950 text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center shrink-0 mt-0.5 font-mono-telemetry text-[10px] font-bold">
                A
              </div>
              <div className="min-w-0 flex-1">
                <span className="font-mono-telemetry text-[10px] text-slate-400 uppercase block">
                  {isEn ? 'Departure (Origin)' : 'Partida (Origem)'}
                </span>
                <p className="text-xs font-semibold text-[#0F172A] dark:text-white truncate">
                  {originAddress || (isEn ? 'Not selected yet' : 'Ainda não selecionado')}
                </p>
              </div>
            </div>

            {/* Destination (B) */}
            <div className="flex items-start gap-2.5">
              <div className="w-5 h-5 rounded-full bg-rose-100 dark:bg-rose-950 text-[#FF6B57] flex items-center justify-center shrink-0 mt-0.5 font-mono-telemetry text-[10px] font-bold">
                B
              </div>
              <div className="min-w-0 flex-1">
                <span className="font-mono-telemetry text-[10px] text-slate-400 uppercase block">
                  {isEn ? 'Destination (Meeting)' : 'Destino (Reunião)'}
                </span>
                <p className="text-xs font-semibold text-[#0F172A] dark:text-white truncate">
                  {destAddress || (isEn ? 'Not selected yet' : 'Ainda não selecionado')}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* TIME LEFT & ETA GRID (2-COLUMN: Travel Time + Arrival ETA, Meeting Start removed) */}
        <div className="grid grid-cols-2 gap-2 text-center">
          <div className="p-2.5 sm:p-3 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
            <span className="font-mono-telemetry text-[9px] uppercase text-slate-400 font-semibold inline-flex items-center justify-center gap-1 max-w-full truncate">
              <ModeIcon size={10} className="shrink-0 text-[#0284C7]" />
              <span className="truncate">
                {isEn ? `Travel · ${modeMeta.shortLabel}` : `Tempo Viagem · ${modeMeta.shortLabel}`}
              </span>
            </span>
            <span className="font-mono-telemetry font-bold text-xs sm:text-sm text-[#0F172A] dark:text-white mt-0.5 block break-words">
              {currentTravelTimeMin !== null ? formatDuration(currentTravelTimeMin) : '—'}
            </span>
            <span className="text-[10px] text-slate-400 font-mono-telemetry block truncate">
              {currentDistanceKm !== null ? `${currentDistanceKm} km` : '—'}
            </span>
          </div>

          <div className="p-2.5 sm:p-3 rounded-2xl bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-900 min-w-0">
            <span className="font-mono-telemetry text-[9px] uppercase text-[#0284C7] dark:text-[#38BDF8] block font-semibold truncate">
              {isEn ? 'Arrival ETA' : 'Chegada ETA'}
            </span>
            <span className="font-mono-telemetry font-bold text-xs sm:text-sm text-[#0284C7] dark:text-[#38BDF8] mt-0.5 block">
              {punctuality.etaStr}
            </span>
            <span className="text-[9px] sm:text-[10px] text-sky-700 dark:text-sky-300 font-mono-telemetry font-medium block break-words leading-tight">
              {!punctuality.hasEta
                ? isEn
                  ? 'Awaiting A → B'
                  : 'Aguarda A → B'
                : activeTrip
                ? punctuality.diffMin >= 0
                  ? `+${punctuality.diffMin}m ${isEn ? 'buffer' : 'margem'}`
                  : `${punctuality.diffMin}m ${isEn ? 'late' : 'atraso'}`
                : modeMeta.label}
            </span>
          </div>
        </div>

        {/* TRAFFIC TELEMETRY METERS */}
        <div className="space-y-2 p-3 sm:p-3.5 rounded-2xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 font-mono-telemetry">
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
            <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5 font-semibold min-w-0">
              <Activity size={14} className="text-[#0284C7] shrink-0" />
              <span className="break-words">{isEn ? 'Road Congestion Index' : 'Índice de Congestionamento'}</span>
            </span>
            <span
              className={`font-bold shrink-0 whitespace-nowrap ${
                traffic.congestionPct > 70
                  ? 'text-rose-500'
                  : traffic.congestionPct > 35
                  ? 'text-amber-500'
                  : 'text-emerald-500'
              }`}
            >
              {traffic.congestionPct}% ({traffic.delayNotice})
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                traffic.congestionPct > 70
                  ? 'bg-rose-500'
                  : traffic.congestionPct > 35
                  ? 'bg-amber-400'
                  : 'bg-emerald-500'
              }`}
              style={{ width: `${traffic.congestionPct}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/60 dark:border-slate-800/60">
            <span>{isEn ? 'Estimated Speed:' : 'Velocidade Média:'} {traffic.avgSpeedKmh} km/h</span>
            <span>{isEn ? 'Telemetry:' : 'Telemetria:'} Google Maps Live</span>
          </div>
        </div>

        {/* GMAIL LATE WARNING STATUS BANNER */}
        {activeTrip && (activeTrip.lastEmailSentAt || activeTrip.lastEmailError) && (
          <div className="space-y-1.5">
            {activeTrip.lastEmailSentAt && (
              <div className="p-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-mono-telemetry text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 size={14} className="shrink-0" />
                <span>
                  Email enviado às {activeTrip.lastEmailSentAt}
                  {activeTrip.lastNotifiedDelayMin !== undefined
                    ? ` (+${activeTrip.lastNotifiedDelayMin}m)`
                    : ''}
                </span>
              </div>
            )}
            {activeTrip.lastEmailError && (
              <div className="p-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-mono-telemetry text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span className="break-words min-w-0">{activeTrip.lastEmailError}</span>
              </div>
            )}
          </div>
        )}

        {/* ACTION BUTTONS */}
        <div className="flex flex-wrap gap-2 pt-1">
          {activeTrip ? (
            <>
              <Button
                variant="primary"
                size="sm"
                className="flex-1 min-w-[125px]"
                icon={<Navigation size={14} />}
                onClick={() => onMarkDeparted(activeTrip.id)}
              >
                {t.departNow}
              </Button>
              <Button
                variant="urgent"
                size="sm"
                className="flex-1 min-w-[125px]"
                icon={<Mail size={14} />}
                onClick={() => onOpenVoiceHUD(activeTrip)}
              >
                {t.voiceAlert}
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={onOpenNewTrip}
              className="w-full"
            >
              {isEn ? 'Add Trip to Agenda' : 'Adicionar Trajeto à Agenda'}
            </Button>
          )}
        </div>
      </div>

      {/* QUICK ROUTE TESTING SIMULATOR (CLEAN EMPTY INITIAL STATE + 3 TRANSPORT MODES) */}
      <div className="p-4 rounded-3xl bg-white dark:bg-[#10192A] border border-[#E1E6F0] dark:border-[#243248] shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="font-mono-telemetry text-xs font-bold text-[#0F172A] dark:text-white uppercase tracking-wider flex items-center gap-1.5 min-w-0">
            <Compass size={15} className="text-[#0284C7] shrink-0" />
            <span className="break-words">{isEn ? 'Test Any Custom Route with Google Maps' : 'Simular Outro Trajeto com Google Maps'}</span>
          </span>
          <span className="text-[10px] font-mono-telemetry text-slate-400 shrink-0 whitespace-nowrap">
            {isEn ? 'Places API Active' : 'Places API Ativo'}
          </span>
        </div>

        {/* Transport Mode Selector for Custom Route */}
        <div className="grid grid-cols-3 gap-1.5">
          {TRANSIT_MODE_OPTIONS.map((opt) => {
            const OptIcon = opt.icon;
            const active = simTransitMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSelectedTripId('');
                  setSimTransitMode(opt.id);
                }}
                className={`p-2 rounded-xl border text-center transition-all flex items-center justify-center gap-1.5 min-w-0 ${
                  active && !activeTrip
                    ? 'bg-sky-50 dark:bg-sky-950/60 border-[#29B6F6] text-[#0284C7] dark:text-[#38BDF8] font-bold'
                    : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                <OptIcon size={13} className="shrink-0" />
                <span className="text-[11px] truncate">{isEn ? opt.shortLabelEn : opt.shortLabelPt}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-3">
          <PlacesAutocompleteInput
            label={isEn ? 'Custom Departure (Point A)' : 'Partida Personalizada (Ponto A)'}
            placeholder={isEn ? 'Type departure place or address...' : 'Digite morada ou local de saída...'}
            value={simOriginText}
            language={language}
            onChange={(val) => {
              setSimOriginText(val);
              if (!val.trim()) {
                setSimOrigin(null);
                setCustomRouteMetrics(null);
              }
            }}
            onSelectPlace={(place) => {
              setSelectedTripId('');
              setSimOrigin(place);
              setSimOriginText(place.address);
            }}
            icon={<MapPin size={16} className="text-[#0284C7]" />}
          />

          <PlacesAutocompleteInput
            label={isEn ? 'Custom Destination (Point B)' : 'Destino Personalizado (Ponto B)'}
            placeholder={isEn ? 'Type destination place or address...' : 'Digite morada ou local de destino...'}
            value={simDestText}
            language={language}
            onChange={(val) => {
              setSimDestText(val);
              if (!val.trim()) {
                setSimDest(null);
                setCustomRouteMetrics(null);
              }
            }}
            onSelectPlace={(place) => {
              setSelectedTripId('');
              setSimDest(place);
              setSimDestText(place.address);
            }}
            icon={<MapPin size={16} className="text-[#FF6B57]" />}
          />
        </div>
      </div>
    </div>
  );
};
