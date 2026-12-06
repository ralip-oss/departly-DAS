// Source: Google Maps Platform Code Assist
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { MapPin, X, Loader2, Navigation, AlertTriangle } from 'lucide-react';
import { AppLanguage } from '../types';
import {
  CachedAutocompleteSuggestion,
  cachePlaceResult,
  geocodeAddressOnce,
  geocodePlaceIdOnce,
  getCachedAutocomplete,
  getCachedPlaceByAddress,
  getCachedPlaceById,
  getQuotaErrorMessage,
  getServiceUnavailableMessage,
  isMapsBillingOrApiDisabledError,
  isMapsQuotaOrBillingError,
  isPlacesQuotaBlocked,
  markPlacesQuotaBlocked,
  normalizeGeoQuery,
  setCachedAutocomplete,
} from '../utils/mapsCache';

export interface PlaceResult {
  name: string;
  address: string;
  lat: number;
  lng: number;
  placeId?: string;
}

type SuggestionItem = CachedAutocompleteSuggestion;

interface PlacesAutocompleteInputProps {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (val: string) => void;
  onSelectPlace: (place: PlaceResult) => void;
  icon?: React.ReactNode;
  error?: string;
  helperText?: string;
  className?: string;
  language?: AppLanguage;
  respectBottomNav?: boolean;
}

const AUTOCOMPLETE_DEBOUNCE_MS = 400;

function extractFormattableText(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  const obj = val as { text?: string; toString?: () => string };
  if (typeof obj.text === 'string' && obj.text.length > 0) return obj.text;
  if (typeof obj.toString === 'function') {
    const str = obj.toString();
    if (str && str !== '[object Object]') return str;
  }
  return '';
}

export const PlacesAutocompleteInput: React.FC<PlacesAutocompleteInputProps> = ({
  label,
  placeholder,
  value,
  onChange,
  onSelectPlace,
  icon,
  error,
  helperText,
  className = '',
  language = 'pt',
  respectBottomNav = true,
}) => {
  const isEn = language === 'en';
  const placesLib = useMapsLibrary('places');

  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [listMaxHeight, setListMaxHeight] = useState<number>(240);
  const [openUpward, setOpenUpward] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const sessionTokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const onSelectPlaceRef = useRef(onSelectPlace);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onSelectPlaceRef.current = onSelectPlace;
    onChangeRef.current = onChange;
  }, [onSelectPlace, onChange]);

  // Guard refs to prevent infinite useEffect loops and redundant requests
  const hasUserTypedRef = useRef<boolean>(false);
  const isSelectionActionRef = useRef<boolean>(false);
  const lastResolvedTextRef = useRef<string>('');
  const lastFetchedKeyRef = useRef<string | null>(null);
  const requestSeqRef = useRef<number>(0);

  const ensureSessionToken = useCallback(
    (lib: google.maps.PlacesLibrary | null | undefined) => {
      if (sessionTokenRef.current) return sessionTokenRef.current;
      try {
        const TokenClass =
          lib?.AutocompleteSessionToken ||
          (window.google?.maps as unknown as {
            places?: { AutocompleteSessionToken?: typeof google.maps.places.AutocompleteSessionToken };
          })?.places?.AutocompleteSessionToken;
        if (TokenClass) {
          sessionTokenRef.current = new TokenClass();
        }
      } catch {
        // Ignore if Places library isn't ready
      }
      return sessionTokenRef.current;
    },
    []
  );

  const resetSessionToken = useCallback(
    (lib: google.maps.PlacesLibrary | null | undefined) => {
      try {
        const TokenClass =
          lib?.AutocompleteSessionToken ||
          (window.google?.maps as unknown as {
            places?: { AutocompleteSessionToken?: typeof google.maps.places.AutocompleteSessionToken };
          })?.places?.AutocompleteSessionToken;
        sessionTokenRef.current = TokenClass ? new TokenClass() : null;
      } catch {
        sessionTokenRef.current = null;
      }
    },
    []
  );

  // Dynamically size dropdown height so the full list of suggestions is visible & scrollable
  useEffect(() => {
    if (!showDropdown) return;

    const updateMaxHeight = () => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      let bottomBoundary = window.innerHeight - 16;

      if (respectBottomNav) {
        const bottomNavEl = document.querySelector('[data-bottom-nav="true"]');
        if (bottomNavEl) {
          bottomBoundary = Math.min(bottomBoundary, bottomNavEl.getBoundingClientRect().top - 16);
        } else {
          bottomBoundary = Math.min(bottomBoundary, window.innerHeight - 84);
        }
      }

      const availableBelow = Math.floor(bottomBoundary - rect.bottom - 44);
      const topBoundary = 64;
      const availableAbove = Math.floor(rect.top - topBoundary - 44);

      if (availableBelow < 150 && availableAbove > availableBelow) {
        setOpenUpward(true);
        setListMaxHeight(Math.max(168, Math.min(280, availableAbove)));
      } else {
        setOpenUpward(false);
        setListMaxHeight(
          Math.max(180, Math.min(280, availableBelow > 0 ? availableBelow : 240))
        );
      }
    };

    updateMaxHeight();
    window.addEventListener('resize', updateMaxHeight);
    window.addEventListener('scroll', updateMaxHeight, true);
    return () => {
      window.removeEventListener('resize', updateMaxHeight);
      window.removeEventListener('scroll', updateMaxHeight, true);
    };
  }, [showDropdown, respectBottomNav, suggestions.length]);

  // Initialize session token once Places library loads
  useEffect(() => {
    if (placesLib) {
      ensureSessionToken(placesLib);
    }
  }, [placesLib, ensureSessionToken]);

  // Click outside to dismiss suggestions dropdown
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced Places Autocomplete ONLY on actual user typing (ZERO Geocoder calls on keystrokes!)
  useEffect(() => {
    if (!hasUserTypedRef.current) {
      return;
    }

    if (isSelectionActionRef.current) {
      isSelectionActionRef.current = false;
      setIsLoading(false);
      setShowDropdown(false);
      return;
    }

    const trimmed = value.trim();
    const norm = normalizeGeoQuery(trimmed);

    if (norm.length < 2) {
      lastFetchedKeyRef.current = null;
      setSuggestions([]);
      setShowDropdown(false);
      setIsLoading(false);
      return;
    }

    if (norm === lastResolvedTextRef.current) {
      setIsLoading(false);
      setShowDropdown(false);
      return;
    }

    const requestKey = `${language}::${norm}`;
    if (lastFetchedKeyRef.current === requestKey) {
      return;
    }

    // Serve cached autocomplete predictions immediately without API request
    const cachedList = getCachedAutocomplete(trimmed, language);
    if (cachedList !== null) {
      lastFetchedKeyRef.current = requestKey;
      setLookupError(null);
      setSuggestions(cachedList);
      setShowDropdown(cachedList.length > 0);
      setIsLoading(false);
      return;
    }

    if (isPlacesQuotaBlocked()) {
      setLookupError(getQuotaErrorMessage(language));
      setIsLoading(false);
      setShowDropdown(false);
      return;
    }

    let cancelled = false;
    const seq = ++requestSeqRef.current;

    const timer = window.setTimeout(async () => {
      if (cancelled || !hasUserTypedRef.current || isSelectionActionRef.current) {
        return;
      }

      lastFetchedKeyRef.current = requestKey;
      setIsLoading(true);
      setLookupError(null);

      try {
        let activePlacesLib = placesLib;
        if (!activePlacesLib && window.google?.maps?.importLibrary) {
          activePlacesLib = (await window.google.maps.importLibrary(
            'places'
          )) as google.maps.PlacesLibrary;
        }

        if (cancelled || seq !== requestSeqRef.current) return;

        const AutocompleteSuggestion =
          activePlacesLib?.AutocompleteSuggestion ||
          (window.google?.maps as unknown as {
            places?: { AutocompleteSuggestion?: typeof google.maps.places.AutocompleteSuggestion };
          })?.places?.AutocompleteSuggestion;

        if (!AutocompleteSuggestion?.fetchAutocompleteSuggestions) {
          setIsLoading(false);
          setSuggestions([]);
          setShowDropdown(false);
          return;
        }

        const token = ensureSessionToken(activePlacesLib);
        const request: google.maps.places.AutocompleteRequest = {
          input: trimmed,
          language: isEn ? 'en' : 'pt',
          internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
          ...(token ? { sessionToken: token } : {}),
        };

        const response = await AutocompleteSuggestion.fetchAutocompleteSuggestions(request);

        if (cancelled || seq !== requestSeqRef.current || isSelectionActionRef.current) {
          setIsLoading(false);
          return;
        }

        const rawSuggestions = response?.suggestions || [];
        const fullList: SuggestionItem[] = [];

        rawSuggestions.forEach((s, idx) => {
          const pred = s.placePrediction;
          if (!pred) return;

          const mainText = extractFormattableText(pred.mainText);
          const secondaryText = extractFormattableText(pred.secondaryText);
          const fullText = extractFormattableText(pred.text);

          const title = mainText || fullText.split(',')[0]?.trim() || '';
          const subtitle =
            secondaryText ||
            fullText.split(',').slice(1).join(',').trim() ||
            (isEn ? 'Google Maps Place' : 'Local Google Maps');

          if (!title && !fullText) return;

          fullList.push({
            id: pred.placeId || `sugg-${idx}-${norm}`,
            title: title || fullText,
            subtitle,
            fullText: fullText || (subtitle ? `${title}, ${subtitle}` : title),
            placeId: pred.placeId || undefined,
            placePrediction: pred,
          });
        });

        setCachedAutocomplete(trimmed, language, fullList);
        setSuggestions(fullList);
        setShowDropdown(fullList.length > 0);
        setIsLoading(false);
      } catch (err) {
        if (cancelled || seq !== requestSeqRef.current) return;
        setIsLoading(false);
        setSuggestions([]);
        setShowDropdown(false);

        if (isMapsQuotaOrBillingError(err)) {
          markPlacesQuotaBlocked(String(err));
          setLookupError(getQuotaErrorMessage(language));
          console.warn('[Departly Maps] Places Autocomplete quota/billing limit reached.');
        } else if (isMapsBillingOrApiDisabledError(err)) {
          setLookupError(getServiceUnavailableMessage(language));
          console.warn('[Departly Maps] Places Autocomplete denied:', err);
        }
      }
    }, AUTOCOMPLETE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [value, placesLib, language, isEn, ensureSessionToken]);

  // Resolve coordinates when user clicks a prediction (prefers Place.fetchFields, caches by placeId)
  const handleSelect = async (item: SuggestionItem) => {
    const displayAddress =
      item.fullText || (item.subtitle ? `${item.title}, ${item.subtitle}` : item.title);

    hasUserTypedRef.current = false;
    isSelectionActionRef.current = true;
    requestSeqRef.current += 1;
    setShowDropdown(false);
    setSuggestions([]);
    setLookupError(null);
    setIsLoading(false);

    // 1. Check in-memory/session Place cache by placeId first (0 API calls)
    const cachedById = getCachedPlaceById(item.placeId);
    if (cachedById) {
      lastResolvedTextRef.current = normalizeGeoQuery(cachedById.address);
      onChangeRef.current(cachedById.address);
      onSelectPlaceRef.current(cachedById);
      return;
    }

    lastResolvedTextRef.current = normalizeGeoQuery(displayAddress);
    onChangeRef.current(displayAddress);

    // 2. Primary: Resolve directly via Place.fetchFields (consumes AutocompleteSessionToken; zero Geocoder call!)
    let placeObj = item.placePrediction?.toPlace ? item.placePrediction.toPlace() : null;

    if (!placeObj && item.placeId && window.google?.maps) {
      try {
        const lib =
          placesLib ||
          ((await window.google.maps.importLibrary('places')) as google.maps.PlacesLibrary);
        if (lib?.Place) {
          placeObj = new lib.Place({ id: item.placeId });
        }
      } catch {
        placeObj = null;
      }
    }

    if (placeObj?.fetchFields) {
      try {
        await placeObj.fetchFields({
          fields: ['displayName', 'formattedAddress', 'location'],
        });

        if (placeObj.location) {
          const lat =
            typeof placeObj.location.lat === 'function'
              ? placeObj.location.lat()
              : Number(placeObj.location.lat);
          const lng =
            typeof placeObj.location.lng === 'function'
              ? placeObj.location.lng()
              : Number(placeObj.location.lng);
          const resolvedAddress = placeObj.formattedAddress || displayAddress;
          const result: PlaceResult = {
            name: placeObj.displayName || item.title,
            address: resolvedAddress,
            lat,
            lng,
            placeId: item.placeId || placeObj.id,
          };

          cachePlaceResult(result, displayAddress);
          lastResolvedTextRef.current = normalizeGeoQuery(resolvedAddress);
          onChangeRef.current(resolvedAddress);
          onSelectPlaceRef.current(result);
          resetSessionToken(placesLib);
          return;
        }
      } catch (err) {
        if (isMapsQuotaOrBillingError(err)) {
          markPlacesQuotaBlocked(String(err));
          setLookupError(getQuotaErrorMessage(language));
          return;
        }
      }
    }

    // 3. Fallback only if Place.fetchFields failed AND placeId is available: cached placeId geocode
    if (item.placeId) {
      const { place, error: geoErr } = await geocodePlaceIdOnce(
        item.placeId,
        item.title,
        displayAddress,
        language
      );
      if (geoErr) {
        setLookupError(geoErr);
        return;
      }
      if (place) {
        lastResolvedTextRef.current = normalizeGeoQuery(place.address);
        onChangeRef.current(place.address);
        onSelectPlaceRef.current(place);
        resetSessionToken(placesLib);
      }
    }
  };

  // Explicit submit (Enter) or blur resolution ONLY for un-selected raw addresses (never loops)
  const resolveTypedAddressExplicitly = useCallback(async () => {
    if (!hasUserTypedRef.current || isSelectionActionRef.current) return;

    const trimmed = value.trim();
    const norm = normalizeGeoQuery(trimmed);
    if (norm.length < 3 || norm === lastResolvedTextRef.current) return;

    hasUserTypedRef.current = false;

    const cached = getCachedPlaceByAddress(trimmed);
    if (cached !== undefined) {
      if (cached) {
        lastResolvedTextRef.current = normalizeGeoQuery(cached.address);
        onChangeRef.current(cached.address);
        onSelectPlaceRef.current(cached);
      }
      return;
    }

    setIsLoading(true);
    const { place, error: geoErr } = await geocodeAddressOnce(trimmed, language);
    setIsLoading(false);

    if (geoErr) {
      setLookupError(geoErr);
      return;
    }

    if (place) {
      setLookupError(null);
      lastResolvedTextRef.current = normalizeGeoQuery(place.address);
      onChangeRef.current(place.address);
      onSelectPlaceRef.current(place);
    }
  }, [value, language]);

  const hasValue = value.length > 0;
  const displayedError = error || lookupError || undefined;

  return (
    <div
      ref={containerRef}
      className={`relative flex flex-col w-full ${showDropdown ? 'z-40' : ''} ${className}`}
    >
      <div
        className={`relative flex items-center min-h-[52px] px-3.5 pt-3 pb-1 rounded-xl bg-white dark:bg-[#131D2E] border transition-all duration-200 ${
          displayedError
            ? 'border-rose-400 focus-within:ring-2 focus-within:ring-rose-200'
            : focused || showDropdown
            ? 'border-[#29B6F6] ring-3 ring-[#29B6F6]/20'
            : 'border-[#E1E6F0] dark:border-[#2A374A] hover:border-slate-400 dark:hover:border-slate-600'
        }`}
      >
        {icon && (
          <span className="text-slate-400 dark:text-slate-500 mr-2.5 shrink-0 self-center">
            {icon}
          </span>
        )}

        <div className="relative flex-1 min-w-0">
          <label
            className={`absolute left-0 max-w-full truncate pointer-events-none transition-all duration-150 origin-top-left ${
              focused || hasValue
                ? '-top-1.5 text-[10px] leading-none font-mono-telemetry font-semibold uppercase tracking-wider text-[#0284C7] dark:text-[#38BDF8]'
                : 'top-1.5 text-sm leading-5 text-slate-400 dark:text-slate-500 font-body'
            }`}
          >
            {label}
          </label>

          <input
            type="text"
            value={value}
            onChange={(e) => {
              isSelectionActionRef.current = false;
              hasUserTypedRef.current = true;
              setLookupError(null);
              onChange(e.target.value);
            }}
            onFocus={() => {
              setFocused(true);
              if (suggestions.length > 0 && !isSelectionActionRef.current) {
                setShowDropdown(true);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (suggestions.length > 0 && showDropdown) {
                  void handleSelect(suggestions[0]);
                } else {
                  setShowDropdown(false);
                  void resolveTypedAddressExplicitly();
                }
              } else if (e.key === 'Escape') {
                setShowDropdown(false);
              }
            }}
            onBlur={() => {
              setFocused(false);
              window.setTimeout(() => {
                if (!isSelectionActionRef.current) {
                  setShowDropdown(false);
                  void resolveTypedAddressExplicitly();
                }
              }, 140);
            }}
            placeholder={focused ? placeholder : ''}
            className="w-full bg-transparent text-sm font-body text-[#0F172A] dark:text-white outline-none pt-2.5 pr-6 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            autoComplete="off"
          />
        </div>

        {/* Loading Spinner or Clear Button */}
        <div className="flex items-center gap-1 shrink-0 self-center">
          {isLoading && (
            <Loader2 size={14} className="animate-spin text-[#0284C7] dark:text-[#38BDF8]" />
          )}

          {hasValue && (
            <button
              type="button"
              onClick={() => {
                hasUserTypedRef.current = false;
                isSelectionActionRef.current = false;
                lastResolvedTextRef.current = '';
                lastFetchedKeyRef.current = null;
                requestSeqRef.current += 1;
                setLookupError(null);
                onChange('');
                setSuggestions([]);
                setShowDropdown(false);
              }}
              className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full"
              aria-label={isEn ? 'Clear field' : 'Limpar campo'}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* FULL GOOGLE MAPS PLACES SUGGESTIONS DROPDOWN */}
      {showDropdown && suggestions.length > 0 && (
        <div
          className={`absolute ${
            openUpward ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'
          } left-0 right-0 z-50 overflow-hidden rounded-2xl bg-white dark:bg-[#10192A] border border-[#E1E6F0] dark:border-[#243248] shadow-2xl divide-y divide-slate-100 dark:divide-slate-800/60`}
        >
          <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 dark:border-slate-800">
            <span className="font-mono-telemetry text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1.5 min-w-0">
              <MapPin size={12} className="text-[#29B6F6] shrink-0" />
              <span className="truncate">
                {isEn ? 'Google Maps Places Suggestions' : 'Sugestões Google Maps Places'}
              </span>
            </span>
            <span className="text-[9px] font-mono-telemetry text-emerald-600 dark:text-emerald-400 font-semibold bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded whitespace-nowrap shrink-0">
              {suggestions.length}{' '}
              {suggestions.length === 1
                ? isEn
                  ? 'result'
                  : 'sugestão'
                : isEn
                ? 'results'
                : 'sugestões'}
            </span>
          </div>

          <ul
            className="overflow-y-auto py-1 divide-y divide-slate-100/70 dark:divide-slate-800/50"
            style={{ maxHeight: `${listMaxHeight}px` }}
          >
            {suggestions.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    // Prevent blur from closing or geocoding before selection completes
                    e.preventDefault();
                    void handleSelect(item);
                  }}
                  className="w-full px-3.5 py-2.5 text-left flex items-start gap-2.5 hover:bg-[#E1F5FE]/60 dark:hover:bg-[#003852]/50 active:bg-[#B3E5FC]/40 transition-colors group cursor-pointer"
                >
                  <div className="p-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/80 text-[#0284C7] dark:text-[#38BDF8] group-hover:scale-110 transition-transform shrink-0 mt-0.5">
                    <Navigation size={13} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-[#0F172A] dark:text-white truncate group-hover:text-[#0284C7] dark:group-hover:text-[#38BDF8]">
                      {item.title}
                    </p>
                    {item.subtitle && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {item.subtitle}
                      </p>
                    )}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {displayedError ? (
        <span className="text-xs text-rose-500 mt-1 pl-1 flex items-center gap-1">
          <AlertTriangle size={12} className="shrink-0" />
          <span>{displayedError}</span>
        </span>
      ) : helperText ? (
        <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 pl-1">
          {helperText}
        </span>
      ) : null}
    </div>
  );
};
