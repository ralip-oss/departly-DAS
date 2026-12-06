import { AppLanguage, TripEvent } from '../types';
import { Car, Train, Bike, LucideIcon } from 'lucide-react';

export type StoredTransitMode = TripEvent['transitMode']; // 'car' | 'metro' | 'motorcycle'

export interface TransitModeOption {
  id: StoredTransitMode;
  googleTravelMode: google.maps.TravelModeString;
  mapsUrlMode: 'driving' | 'transit' | 'bicycling';
  labelPt: string;
  labelEn: string;
  shortLabelPt: string;
  shortLabelEn: string;
  descPt: string;
  descEn: string;
  minPerKmFallback: number;
  icon: LucideIcon;
}

export const TRANSIT_MODE_OPTIONS: TransitModeOption[] = [
  {
    id: 'car',
    googleTravelMode: 'DRIVING',
    mapsUrlMode: 'driving',
    labelPt: 'Carro/Mota',
    labelEn: 'Car / Motorcycle',
    shortLabelPt: 'Carro/Mota',
    shortLabelEn: 'Car/Moto',
    descPt: 'Condução rodoviária com telemetria e desvios de trânsito em tempo real.',
    descEn: 'Road driving telemetry with live traffic conditions and dynamic routing.',
    minPerKmFallback: 2.1,
    icon: Car,
  },
  {
    id: 'metro',
    googleTravelMode: 'TRANSIT',
    mapsUrlMode: 'transit',
    labelPt: 'Transportes Públicos',
    labelEn: 'Public Transit',
    shortLabelPt: 'Transportes',
    shortLabelEn: 'Transit',
    descPt: 'Metro, comboio e autocarro com ligações pedonais até à estação.',
    descEn: 'Metro, rail, and bus routes with walking transfers to stations.',
    minPerKmFallback: 2.9,
    icon: Train,
  },
  {
    id: 'motorcycle',
    googleTravelMode: 'BICYCLING',
    mapsUrlMode: 'bicycling',
    labelPt: 'Bicicleta',
    labelEn: 'Bicycle',
    shortLabelPt: 'Bicicleta',
    shortLabelEn: 'Bicycle',
    descPt: 'Ciclovias e percursos urbanos otimizados para deslocação em bicicleta.',
    descEn: 'Bike lanes and urban cycling paths optimized for two-wheel commuting.',
    minPerKmFallback: 3.8,
    icon: Bike,
  },
];

export function getTransitModeMeta(
  mode: StoredTransitMode | undefined | null,
  language: AppLanguage = 'pt'
): TransitModeOption & { label: string; shortLabel: string; desc: string } {
  const found =
    TRANSIT_MODE_OPTIONS.find((opt) => opt.id === mode) || TRANSIT_MODE_OPTIONS[0];
  return {
    ...found,
    label: language === 'en' ? found.labelEn : found.labelPt,
    shortLabel: language === 'en' ? found.shortLabelEn : found.shortLabelPt,
    desc: language === 'en' ? found.descEn : found.descPt,
  };
}

function parseClockMinutes(clockStr?: string): number {
  if (!clockStr) return 24 * 60;
  const [h, m] = clockStr.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return 24 * 60;
  return h * 60 + m;
}

export function sortPendingTripsChronologically(trips: TripEvent[]): TripEvent[] {
  return trips
    .filter((t) => t.status !== 'completed')
    .slice()
    .sort((a, b) => {
      const schedDiff = parseClockMinutes(a.scheduledTime) - parseClockMinutes(b.scheduledTime);
      if (schedDiff !== 0) return schedDiff;
      return parseClockMinutes(a.departureTime) - parseClockMinutes(b.departureTime);
    });
}

export function getEarliestPendingTrip(trips: TripEvent[]): TripEvent | null {
  return sortPendingTripsChronologically(trips)[0] || null;
}
