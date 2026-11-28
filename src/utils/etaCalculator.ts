import { TripEvent } from '../types';

export interface LiveEtaResult {
  trafficOffsetMin: number;
  liveDriveDurationMin: number;
  liveEtaDate: Date;
  etaStr: string;
  delayMin: number;
  minutesUntilDeparture: number;
  isLateByEta: boolean;
  isUserLate: boolean;
}

export function computeTripLiveEta(trip: TripEvent, currentTime: Date): LiveEtaResult {
  const trafficOffsetMin =
    typeof trip.delayOffsetMin === 'number'
      ? trip.delayOffsetMin
      : trip.trafficCondition === 'heavy' || trip.trafficCondition === 'incident'
      ? 14
      : trip.trafficCondition === 'moderate'
      ? 5
      : 0;

  const liveDriveDurationMin = trip.travelTimeMin + trafficOffsetMin;
  const liveEtaDate = new Date(currentTime.getTime() + liveDriveDurationMin * 60 * 1000);
  const etaStr = `${String(liveEtaDate.getHours()).padStart(2, '0')}:${String(
    liveEtaDate.getMinutes()
  ).padStart(2, '0')}`;

  const currentMinuteStamp = Math.floor(currentTime.getTime() / 60000);
  const [depHours, depMins] = (trip.departureTime || '00:00').split(':').map(Number);
  const hasValidDep = !isNaN(depHours) && !isNaN(depMins);
  const departureDate = new Date(currentTime);
  if (hasValidDep) {
    departureDate.setHours(depHours, depMins, 0, 0);
  }
  const minutesUntilDeparture = hasValidDep
    ? Math.floor(departureDate.getTime() / 60000) - currentMinuteStamp
    : 0;

  const [schedHours, schedMins] = (trip.scheduledTime || '00:00').split(':').map(Number);
  const hasValidSched = !isNaN(schedHours) && !isNaN(schedMins);
  const meetingDate = new Date(currentTime);
  if (hasValidSched) {
    meetingDate.setHours(schedHours, schedMins, 0, 0);
    if (hasValidDep && schedHours * 60 + schedMins < depHours * 60 + depMins) {
      meetingDate.setDate(meetingDate.getDate() + 1);
    }
  }

  const etaMinuteStamp = Math.floor(liveEtaDate.getTime() / 60000);
  const meetingMinuteStamp = Math.floor(meetingDate.getTime() / 60000);

  const delayMin = hasValidSched ? etaMinuteStamp - meetingMinuteStamp : 0;
  const isLateByEta = hasValidSched && delayMin > 0;
  const isUserLate = minutesUntilDeparture < 0 || isLateByEta;

  return {
    trafficOffsetMin,
    liveDriveDurationMin,
    liveEtaDate,
    etaStr,
    delayMin,
    minutesUntilDeparture,
    isLateByEta,
    isUserLate,
  };
}
