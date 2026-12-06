import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { TripEvent, TripAttendee, AppLanguage } from '../types';
import {
  X,
  MapPin,
  Clock,
  Calendar,
  ShieldCheck,
  Check,
  ArrowRight,
  ArrowLeft,
  Sparkles,
  ChevronDown,
  Navigation as NavigationIcon,
  Mail,
} from 'lucide-react';
import { Button, FloatingInput, BufferSlider } from '../components/UIComponents';
import { PlacesAutocompleteInput, PlaceResult } from '../components/PlacesAutocompleteInput';
import { GoogleMapView } from '../components/GoogleMapView';
import { RecipientManager } from '../components/RecipientManager';
import { translations } from '../i18n';
import { formatDuration } from '../utils/formatTime';
import {
  TRANSIT_MODE_OPTIONS,
  StoredTransitMode,
  getTransitModeMeta,
} from '../utils/transitMode';
import { computeGoogleRouteMetrics } from '../utils/routeCalculator';
import { reverseGeocodeOnce } from '../utils/mapsCache';

interface TripCreationScreenProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateTrip: (newTrip: TripEvent) => void;
  language?: AppLanguage;
  currentTime?: Date;
  defaultBufferMin?: number;
  defaultTransitMode?: StoredTransitMode;
}

export const TripCreationScreen: React.FC<TripCreationScreenProps> = ({
  isOpen,
  onClose,
  onCreateTrip,
  language = 'pt',
  currentTime,
  defaultBufferMin = 12,
  defaultTransitMode = 'car',
}) => {
  const t = translations[language];
  const isEn = language === 'en';

  const [step, setStep] = useState(1);

  // Form State
  const [title, setTitle] = useState('');
  const [clientName, setClientName] = useState('');
  const [recipients, setRecipients] = useState<TripAttendee[]>([]);
  const [departAddress, setDepartAddress] = useState('');
  const [destinationAddress, setDestinationAddress] = useState('');
  const [originCoords, setOriginCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [destCoords, setDestCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [scheduledTime, setScheduledTime] = useState('15:30');
  const [bufferMin, setBufferMin] = useState(defaultBufferMin);
  const [transitMode, setTransitMode] = useState<StoredTransitMode>(defaultTransitMode);
  const [travelTimeMin, setTravelTimeMin] = useState(0);
  const [distanceKm, setDistanceKm] = useState(0);
  const [isCalculatingRoute, setIsCalculatingRoute] = useState(false);
  const [injectCalendar, setInjectCalendar] = useState(true);
  const [autoAiWarningEnabled, setAutoAiWarningEnabled] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false); // Closed by default
  const [isLocating, setIsLocating] = useState(false);
  const [showGpsModal, setShowGpsModal] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [routeNotice, setRouteNotice] = useState('');
  const routeReqSeqRef = useRef(0);

  // RESET ON EVERY OPEN: Reset step to 1, apply profile defaults, and wipe route inputs
  useEffect(() => {
    if (isOpen) {
      routeReqSeqRef.current += 1;
      setStep(1);
      setTitle('');
      setClientName('');
      setRecipients([]);
      setDepartAddress('');
      setDestinationAddress('');
      setOriginCoords(null);
      setDestCoords(null);
      setBufferMin(defaultBufferMin ?? 12);
      setTransitMode(defaultTransitMode ?? 'car');
      setTravelTimeMin(0);
      setDistanceKm(0);
      setIsCalculatingRoute(false);
      setAutoAiWarningEnabled(false);
      setIsPreviewOpen(false);
      setIsLocating(false);
      setShowGpsModal(false);
      setGpsError(null);
      setRouteNotice('');

      // Auto-set default scheduled time to 1 hour from current live time
      const now = currentTime || new Date();
      const target = new Date(now.getTime() + 60 * 60 * 1000);
      const hours = String(target.getHours()).padStart(2, '0');
      const minutes = String(Math.floor(target.getMinutes() / 5) * 5).padStart(2, '0');
      setScheduledTime(`${hours}:${minutes}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, defaultBufferMin, defaultTransitMode]);

  const recalculateRoute = useCallback(
    async (
      orig: { lat: number; lng: number } | null,
      dest: { lat: number; lng: number } | null,
      mode: StoredTransitMode
    ) => {
      if (!orig || !dest) {
        setRouteNotice('');
        return;
      }
      const seq = ++routeReqSeqRef.current;
      setIsCalculatingRoute(true);
      const metrics = await computeGoogleRouteMetrics(orig, dest, mode);
      if (seq !== routeReqSeqRef.current) return;
      setIsCalculatingRoute(false);
      setDistanceKm(metrics.distanceKm);
      setTravelTimeMin(metrics.durationMin);
      const modeMeta = getTransitModeMeta(mode, language);
      setRouteNotice(
        language === 'en'
          ? `${modeMeta.label}: ${metrics.distanceKm} km · ${formatDuration(metrics.durationMin)}`
          : `${modeMeta.label}: ${metrics.distanceKm} km · ${formatDuration(metrics.durationMin)}`
      );
    },
    [language]
  );

  const originLat = originCoords?.lat ?? null;
  const originLng = originCoords?.lng ?? null;
  const destLat = destCoords?.lat ?? null;
  const destLng = destCoords?.lng ?? null;

  // Recalculate whenever primitive coordinates or transitMode change
  useEffect(() => {
    if (!isOpen) return;
    if (originLat !== null && originLng !== null && destLat !== null && destLng !== null) {
      void recalculateRoute(
        { lat: originLat, lng: originLng },
        { lat: destLat, lng: destLng },
        transitMode
      );
    }
  }, [isOpen, originLat, originLng, destLat, destLng, transitMode, recalculateRoute]);

  const handleMapRouteComputed = useCallback(
    (metrics: { distanceKm: number; durationMin: number }) => {
      setDistanceKm(metrics.distanceKm);
      setTravelTimeMin(metrics.durationMin);
      const modeMeta = getTransitModeMeta(transitMode, language);
      setRouteNotice(
        `${modeMeta.label}: ${metrics.distanceKm} km · ${formatDuration(metrics.durationMin)}`
      );
    },
    [transitMode, language]
  );

  if (!isOpen) return null;

  const modeMeta = getTransitModeMeta(transitMode, language);
  const ModeIcon = modeMeta.icon;

  // Trigger GPS permission modal upon clicking the button
  const handleUseCurrentLocation = () => {
    setShowGpsModal(true);
  };

  // Confirm and execute real GPS retrieval
  const confirmUseCurrentLocation = () => {
    setShowGpsModal(false);
    setGpsError(null);

    if (!navigator.geolocation) {
      setGpsError(t.gpsPermissionDenied + ' ' + t.gpsManualPrompt);
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        setOriginCoords({ lat, lng });

        const { address, error: geoErr } = await reverseGeocodeOnce(lat, lng, language);
        setIsLocating(false);
        if (address) {
          setDepartAddress(address);
        } else {
          setDepartAddress(`${lat.toFixed(4)}°N, ${lng.toFixed(4)}°W (GPS)`);
          if (geoErr) {
            setGpsError(geoErr);
          }
        }
      },
      () => {
        setIsLocating(false);
        // Do NOT use any prebuilt Lisbon coordinates! Show real error message
        setGpsError(t.gpsPermissionDenied + ' ' + t.gpsManualPrompt);
      },
      { timeout: 8000, enableHighAccuracy: true }
    );
  };

  // Calculate departure time dynamically
  const effectiveTravelMin = travelTimeMin > 0 ? travelTimeMin : 15;
  const calculateDepartureTime = () => {
    const [hours, minutes] = scheduledTime.split(':').map(Number);
    if (isNaN(hours) || isNaN(minutes)) return '14:58';
    const totalMinutes = hours * 60 + minutes;
    const departureMinutes = totalMinutes - (effectiveTravelMin + bufferMin);
    const depH = Math.floor(((departureMinutes + 1440) % 1440) / 60);
    const depM = (departureMinutes + 1440) % 60;
    return `${String(depH).padStart(2, '0')}:${String(depM).padStart(2, '0')}`;
  };

  const calculatedDeparture = calculateDepartureTime();

  const handleFinish = () => {
    const derivedClientName =
      clientName.trim() ||
      recipients[0]?.nickname ||
      recipients[0]?.name ||
      (language === 'en' ? 'New Client' : 'Novo Cliente');

    const finalAttendees: TripAttendee[] =
      recipients.length > 0
        ? recipients
        : clientName.trim()
        ? [
            {
              name: clientName.trim(),
              role: language === 'en' ? 'Guest Client' : 'Cliente Convidado',
              email: '',
            },
          ]
        : [];

    const newTrip: TripEvent = {
      id: `trip-${Date.now()}`,
      title: title || (language === 'en' ? 'Client Meeting' : 'Reunião Comercial'),
      clientName: derivedClientName,
      attendees: finalAttendees,
      originAddress: departAddress.trim() || (isEn ? 'Origin' : 'Origem'),
      destinationAddress: destinationAddress.trim() || (isEn ? 'Destination' : 'Destino'),
      ...(originCoords ? { originCoordinates: originCoords } : {}),
      ...(destCoords ? { destinationCoordinates: destCoords } : {}),
      scheduledTime,
      durationMin: 60,
      travelTimeMin: effectiveTravelMin,
      smartBufferMin: bufferMin,
      departureTime: calculatedDeparture,
      trafficCondition: 'clear',
      status: 'upcoming',
      calendarSource: 'Google Calendar',
      calendarBlockInjected: injectCalendar,
      transitMode,
      distanceKm: distanceKm > 0 ? distanceKm : 5,
      autoAiWarningEnabled,
    };

    onCreateTrip(newTrip);
    onClose();
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 overflow-hidden select-none">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm"
          onClick={onClose}
        />

        {/* Modal Window with Live Preview Split */}
        <motion.div
          initial={{ scale: 0.95, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 20 }}
          transition={{ type: 'spring', damping: 25, stiffness: 280 }}
          className="relative z-10 w-full max-w-4xl bg-white dark:bg-[#10192A] rounded-3xl border border-[#E1E6F0] dark:border-[#243248] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        >
          {/* Header */}
          <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#E1E6F0] dark:border-[#243248] flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 flex-1">
              <span className="font-mono-telemetry text-[11px] sm:text-xs font-bold text-[#0284C7] dark:text-[#38BDF8] uppercase tracking-wider truncate max-w-full">
                {t.createTripTitle}
              </span>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">·</span>
              <span className="font-mono-telemetry text-[11px] sm:text-xs text-slate-500 whitespace-nowrap">
                {language === 'en' ? `Step ${step} of 3` : `Passo ${step} de 3`}
              </span>
            </div>

            <button
              onClick={onClose}
              className="min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-white transition-colors"
            >
              <X size={18} />
            </button>
          </div>

          {/* Body: Split View (Inputs on left, Live Google Maps Preview on right) */}
          <div className="grid grid-cols-1 md:grid-cols-12 flex-1 overflow-y-auto md:overflow-hidden">
            {/* LEFT: STEP FORM */}
            <div className="md:col-span-7 p-4 sm:p-6 md:overflow-y-auto space-y-5">
              {/* Step indicator */}
              <div className="flex items-center gap-2">
                {[1, 2, 3].map((s) => (
                  <div
                    key={s}
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      step === s
                        ? 'w-8 bg-[#29B6F6]'
                        : step > s
                        ? 'w-3 bg-emerald-500'
                        : 'w-3 bg-slate-200 dark:bg-slate-700'
                    }`}
                  />
                ))}
              </div>

              {/* STEP 1: DEPARTURE & DESTINATION ADDRESSES (WITH GOOGLE MAPS PLACES) */}
              {step === 1 && (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-headline font-bold text-xl text-[#0F172A] dark:text-white">
                      {t.createStep1}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {language === 'en'
                        ? 'Search real Google Maps places for departure and destination.'
                        : 'Pesquise locais reais no Google Maps para partida e destino.'}
                    </p>
                  </div>

                  <FloatingInput
                    label={t.tripTitleLabel}
                    placeholder={t.tripTitlePlaceholder}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />

                  <FloatingInput
                    label={t.clientNameLabel}
                    placeholder={t.clientNamePlaceholder}
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                  />

                  {/* MULTI-RECIPIENT EMAILS & NICKNAMES FOR GMAIL LATE WARNINGS */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-mono-telemetry font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">
                      {language === 'en'
                        ? 'Gmail Late Warning Recipients (Optional)'
                        : 'Destinatários de Aviso de Atraso (Gmail)'}
                    </label>
                    <RecipientManager
                      recipients={recipients}
                      onChange={setRecipients}
                      language={language}
                      compact
                    />
                  </div>

                  {/* DEPART ADDRESS WITH GOOGLE MAPS PLACES AUTOCOMPLETE & GPS BUTTON */}
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                      <label className="text-xs font-mono-telemetry font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider min-w-0">
                        {t.departAddressLabel}
                      </label>
                      <button
                        type="button"
                        onClick={handleUseCurrentLocation}
                        disabled={isLocating}
                        className="text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-1 shrink-0 whitespace-nowrap active:scale-95 transition-all"
                      >
                        <NavigationIcon size={12} className={isLocating ? 'animate-spin' : ''} />
                        <span>{isLocating ? t.locatingAddress : t.useCurrentLocationBtn}</span>
                      </button>
                    </div>

                    {/* GPS Error Banner if access denied / unavailable */}
                    {gpsError && (
                      <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] font-mono-telemetry text-amber-800 dark:text-amber-300">
                        {gpsError}
                      </div>
                    )}

                    <PlacesAutocompleteInput
                      label={t.departAddressLabel}
                      placeholder={t.departAddressPlaceholder}
                      value={departAddress}
                      language={language}
                      respectBottomNav={false}
                      onChange={setDepartAddress}
                      onSelectPlace={(place: PlaceResult) => {
                        setDepartAddress(place.address);
                        setOriginCoords({ lat: place.lat, lng: place.lng });
                      }}
                      icon={<MapPin size={16} className="text-[#0284C7]" />}
                    />
                  </div>

                  {/* DESTINATION ADDRESS WITH GOOGLE MAPS PLACES AUTOCOMPLETE */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-mono-telemetry font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">
                      {t.destAddressLabel}
                    </label>

                    <PlacesAutocompleteInput
                      label={t.destAddressLabel}
                      placeholder={t.destAddressPlaceholder}
                      value={destinationAddress}
                      language={language}
                      respectBottomNav={false}
                      onChange={setDestinationAddress}
                      onSelectPlace={(place: PlaceResult) => {
                        setDestinationAddress(place.address);
                        setDestCoords({ lat: place.lat, lng: place.lng });
                      }}
                      icon={<MapPin size={16} className="text-[#FF6B57]" />}
                    />
                  </div>

                  {/* TRANSPORT MODE SELECTOR (PER-TRIP OVERRIDE) */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-mono-telemetry font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">
                      {isEn ? 'Transport Mode' : 'Meio de Transporte'}
                    </label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {TRANSIT_MODE_OPTIONS.map((opt) => {
                        const OptIcon = opt.icon;
                        const active = transitMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setTransitMode(opt.id)}
                            className={`p-2.5 rounded-xl border text-center transition-all flex flex-col items-center justify-center gap-1 min-w-0 ${
                              active
                                ? 'bg-sky-50 dark:bg-sky-950/60 border-[#29B6F6] text-[#0284C7] dark:text-[#38BDF8] font-bold shadow-sm'
                                : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                            }`}
                          >
                            <OptIcon size={16} className="shrink-0" />
                            <span className="text-[11px] leading-tight truncate max-w-full">
                              {isEn ? opt.labelEn : opt.labelPt}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Real-time Google Maps Route Calculation Notice */}
                  {(routeNotice || isCalculatingRoute) && (
                    <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-[11px] font-mono-telemetry text-sky-800 dark:text-sky-300 flex items-center gap-2">
                      <Sparkles size={14} className="text-[#0284C7] dark:text-[#38BDF8] shrink-0" />
                      <span>
                        {isCalculatingRoute
                          ? isEn
                            ? `Calculating ${modeMeta.label} route...`
                            : `A calcular rota (${modeMeta.label})...`
                          : routeNotice}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 2: TIME, TRANSPORT MODE & BUFFER */}
              {step === 2 && (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-headline font-bold text-xl text-[#0F172A] dark:text-white">
                      {t.createStep2}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t.createStep2Desc}
                    </p>
                  </div>

                  <FloatingInput
                    label={t.scheduledTimeLabel}
                    type="time"
                    value={scheduledTime}
                    onChange={(e) => setScheduledTime(e.target.value)}
                    icon={<Clock size={16} />}
                  />

                  <div className="space-y-1.5">
                    <span className="text-xs font-mono-telemetry font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">
                      {isEn ? 'Transport Mode' : 'Meio de Transporte'}
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {TRANSIT_MODE_OPTIONS.map((opt) => {
                        const OptIcon = opt.icon;
                        const active = transitMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setTransitMode(opt.id)}
                            className={`p-2.5 rounded-xl border text-center transition-all flex flex-col items-center justify-center gap-1 min-w-0 ${
                              active
                                ? 'bg-sky-50 dark:bg-sky-950/60 border-[#29B6F6] text-[#0284C7] dark:text-[#38BDF8] font-bold shadow-sm'
                                : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                            }`}
                          >
                            <OptIcon size={16} className="shrink-0" />
                            <span className="text-[11px] leading-tight truncate max-w-full">
                              {isEn ? opt.labelEn : opt.labelPt}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <BufferSlider
                    value={bufferMin}
                    onChange={setBufferMin}
                    label={t.smartBufferLabel}
                    language={language}
                  />

                  <div className="p-3.5 rounded-2xl bg-[#EBF1F9] dark:bg-[#1E293B] border border-[#E1E6F0] dark:border-[#334155] space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono-telemetry text-xs">
                      <span className="text-slate-500 dark:text-slate-400 min-w-0 inline-flex items-center gap-1.5">
                        <ModeIcon size={13} className="text-[#0284C7] shrink-0" />
                        <span>
                          {isEn ? `Travel (${modeMeta.label}):` : `Tempo (${modeMeta.label}):`}
                        </span>
                      </span>
                      <span className="font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0">
                        {isCalculatingRoute
                          ? '...'
                          : originCoords && destCoords
                          ? `${formatDuration(effectiveTravelMin)} (${distanceKm} km)`
                          : isEn
                          ? 'Select A & B for route'
                          : 'Selecione A e B para calcular'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono-telemetry text-xs">
                      <span className="text-[#0284C7] dark:text-[#38BDF8] min-w-0">{t.calculatedDepartureTime}</span>
                      <span className="font-bold text-[#0284C7] dark:text-[#38BDF8] text-sm whitespace-nowrap shrink-0">
                        {calculatedDeparture}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 3: AUTOMATION & CONFIRMATION */}
              {step === 3 && (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-headline font-bold text-xl text-[#0F172A] dark:text-white">
                      {t.createStep3}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t.createStep3Desc}
                    </p>
                  </div>

                  <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-[#131D2E] border border-[#E1E6F0] dark:border-[#2A374A] flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="p-2.5 rounded-xl bg-sky-100 dark:bg-sky-900/60 text-[#0284C7] dark:text-[#38BDF8] shrink-0">
                        <Calendar size={20} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h4 className="font-headline font-bold text-sm text-[#0F172A] dark:text-white break-words">
                          {t.injectBlockLabel}
                        </h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                          {t.injectBlockDesc} ({calculatedDeparture} – {scheduledTime}).
                        </p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={injectCalendar}
                      onChange={(e) => setInjectCalendar(e.target.checked)}
                      className="w-5 h-5 accent-[#29B6F6] rounded shrink-0 mt-0.5"
                    />
                  </div>

                  {/* Optional Aviso IA Automatic Email Toggle */}
                  <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-[#131D2E] border border-[#E1E6F0] dark:border-[#2A374A] flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-[#FF6B57] shrink-0">
                        <Mail size={20} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h4 className="font-headline font-bold text-sm text-[#0F172A] dark:text-white break-words">
                          {language === 'en'
                            ? 'Automatic Gmail "Aviso IA" Warning'
                            : 'Aviso IA Automático por Gmail'}
                        </h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                          {language === 'en'
                            ? 'Automatically emails all recipients from your Gmail if ETA passes meeting time (updates only if delay grows ≥ 10 min).'
                            : 'Envia e-mail automático em Português pela sua conta Gmail se o ETA passar a hora da reunião (1x por viagem; atualiza só se o atraso crescer ≥ 10 min).'}
                        </p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoAiWarningEnabled}
                      onChange={(e) => setAutoAiWarningEnabled(e.target.checked)}
                      className="w-5 h-5 accent-[#FF6B57] rounded shrink-0 mt-0.5"
                    />
                  </div>

                  <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
                    <ShieldCheck size={18} className="text-emerald-600 shrink-0" />
                    <span className="min-w-0 break-words">{t.pushAlertScheduled} ({calculatedDeparture}).</span>
                  </div>
                </div>
              )}

              {/* Step Navigation Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-slate-100 dark:border-slate-800">
                {step > 1 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ArrowLeft size={16} />}
                    onClick={() => setStep(step - 1)}
                  >
                    {t.prevStepBtn}
                  </Button>
                ) : (
                  <div />
                )}

                {step < 3 ? (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<ArrowRight size={16} />}
                    onClick={() => setStep(step + 1)}
                  >
                    {t.nextStepBtn}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Check size={16} />}
                    onClick={handleFinish}
                  >
                    {t.finishTripBtn}
                  </Button>
                )}
              </div>
            </div>

            {/* RIGHT: REAL GOOGLE MAP PREVIEW & CALENDAR PREVIEW */}
            <div className="md:col-span-5 bg-slate-50 dark:bg-slate-900/50 p-4 sm:p-6 border-t md:border-t-0 md:border-l border-[#E1E6F0] dark:border-[#243248] flex flex-col justify-between md:overflow-y-auto space-y-4">
              <div className="space-y-4">
                {/* REAL GOOGLE MAP VIEW OF CHOSEN PLACES */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-telemetry text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5 min-w-0">
                      <MapPin size={13} className="text-[#0284C7] shrink-0" />
                      <span className="truncate">{language === 'en' ? 'Google Maps Trajectory' : 'Traçado Google Maps'}</span>
                    </span>
                    <span className="text-[10px] font-mono-telemetry text-emerald-600 dark:text-emerald-400 font-semibold bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded whitespace-nowrap shrink-0">
                      Ao Vivo
                    </span>
                  </div>

                  <GoogleMapView
                    origin={originCoords ? { ...originCoords, title: departAddress || (isEn ? 'Origin' : 'Partida') } : null}
                    destination={destCoords ? { ...destCoords, title: destinationAddress || (isEn ? 'Destination' : 'Destino') } : null}
                    transitMode={transitMode}
                    height="190px"
                    zoom={12}
                    showTraffic={true}
                    language={language}
                    onRouteComputed={handleMapRouteComputed}
                  />
                </div>

                {/* Collapsible Calendar Preview */}
                <button
                  type="button"
                  onClick={() => setIsPreviewOpen(!isPreviewOpen)}
                  className="w-full p-3 rounded-2xl bg-white dark:bg-[#131D2E] border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 text-left hover:border-[#29B6F6] transition-all cursor-pointer"
                  aria-expanded={isPreviewOpen}
                >
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
                    <Sparkles size={16} className="text-[#29B6F6] shrink-0" />
                    <span className="font-headline font-bold text-xs sm:text-sm text-[#0F172A] dark:text-white break-words">
                      {t.livePreviewTitle}
                    </span>
                    <span className="text-[10px] font-mono-telemetry px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/60 text-[#0284C7] dark:text-[#38BDF8] whitespace-nowrap shrink-0">
                      {isPreviewOpen ? t.livePreviewOpen : t.livePreviewTapToOpen}
                    </span>
                  </div>
                  <ChevronDown
                    size={18}
                    className={`text-slate-400 transition-transform duration-200 shrink-0 ${
                      isPreviewOpen ? 'rotate-180 text-[#29B6F6]' : ''
                    }`}
                  />
                </button>

                {/* Collapsible Content */}
                <AnimatePresence>
                  {isPreviewOpen && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2 }}
                      className="overflow-hidden space-y-3 pt-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-[11px] font-mono-telemetry text-slate-500">
                        <span>Google Calendar Sync</span>
                        <span className="text-[#0284C7] dark:text-[#38BDF8] font-bold">
                          {language === 'en' ? 'Smart Injection' : 'Injeção Inteligente'}
                        </span>
                      </div>

                      {/* Simulated Schedule Timeline */}
                      <div className="space-y-2.5 font-mono-telemetry text-xs">
                        {/* Injected Transit Block */}
                        <motion.div
                          animate={{ scale: [0.98, 1, 0.98] }}
                          transition={{ repeat: Infinity, duration: 2.5 }}
                          className="p-3.5 rounded-xl bg-[#E1F5FE] dark:bg-[#003852] border-2 border-dashed border-[#29B6F6] shadow-sm space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[#0284C7] dark:text-[#38BDF8]">
                            <span className="font-bold text-[11px] flex items-center gap-1 min-w-0">
                              <ModeIcon size={13} className="shrink-0" />
                              <span className="break-words">{language === 'en' ? 'TRAVELING (DEPARTLY)' : 'EM DESLOCAÇÃO (DEPARTLY)'}</span>
                            </span>
                            <span className="font-bold text-xs whitespace-nowrap shrink-0">{calculatedDeparture} - {scheduledTime}</span>
                          </div>
                          <p className="text-[10px] text-sky-800 dark:text-sky-300 font-sans break-words">
                            {language === 'en'
                              ? `Auto block: ${effectiveTravelMin}m (${modeMeta.label}) + ${bufferMin}m safety buffer.`
                              : `Bloqueio automático: ${effectiveTravelMin}m (${modeMeta.label}) + ${bufferMin}m margem de segurança.`}
                          </p>
                        </motion.div>

                        {/* The Main Meeting Event */}
                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#131D2E] border border-slate-300 dark:border-slate-700 shadow-sm space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-slate-800 dark:text-white">
                            <span className="font-bold text-xs min-w-0 break-words">
                              {title || (language === 'en' ? 'Client Meeting' : 'Reunião Comercial')}
                            </span>
                            <span className="font-bold text-xs whitespace-nowrap shrink-0">{scheduledTime}</span>
                          </div>
                          <p className="text-[11px] text-slate-500 font-sans break-words">
                            {destinationAddress || 'Endereço de Destino'}
                          </p>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {!isPreviewOpen && (
                <div className="p-3 rounded-xl bg-white/70 dark:bg-[#131D2E]/60 border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 mt-4 text-center">
                  {language === 'en'
                    ? 'Pick places on the left to see the Google Maps route and calendar block.'
                    : 'Escolha locais à esquerda para visualizar a rota no Google Maps e o bloco de calendário.'}
                </div>
              )}
            </div>
          </div>
        </motion.div>

        {/* GPS Permission Warning Modal */}
        <AnimatePresence>
          {showGpsModal && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm"
                onClick={() => setShowGpsModal(false)}
              />
              <motion.div
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.95, opacity: 0 }}
                className="relative z-10 w-full max-w-sm p-6 rounded-3xl bg-white dark:bg-[#10192A] border border-[#E1E6F0] dark:border-[#243248] shadow-2xl text-center space-y-4"
              >
                <div className="w-12 h-12 rounded-full bg-sky-50 dark:bg-sky-950/60 text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center mx-auto">
                  <NavigationIcon size={24} />
                </div>
                <div>
                  <h3 className="font-headline font-bold text-base text-[#0F172A] dark:text-white">
                    {t.gpsPermissionTitle}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                    {t.gpsPermissionDesc}
                  </p>
                </div>
                <div className="flex gap-2 pt-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1"
                    onClick={() => setShowGpsModal(false)}
                  >
                    {t.denyGpsBtn}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    className="flex-1"
                    onClick={confirmUseCurrentLocation}
                  >
                    {t.allowGpsBtn}
                  </Button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
    </AnimatePresence>
  );
};
