import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Mail,
  Mic,
  Square,
  X,
  Send,
  AlertTriangle,
  Clock,
  Sparkles,
  CheckCircle2,
  RefreshCw,
  Keyboard,
  RotateCcw,
  Users,
} from 'lucide-react';
import {
  TripEvent,
  TripAttendee,
  AppLanguage,
  UserProfile,
  VoiceAIDispatchState,
  VoiceHUDStep,
  VoiceInterpretIntent,
  VoiceInterpretResponse,
} from '../types';
import { Button } from './UIComponents';
import { RecipientManager } from './RecipientManager';
import { GoogleSignInButton } from './GoogleSignInButton';
import { computeTripLiveEta } from '../utils/etaCalculator';
import {
  canSendLateWarningForTrip,
  extractValidRecipients,
  getGmailAccessToken,
} from '../services/gmailService';

interface VoiceAIDispatchHUDProps {
  isOpen: boolean;
  onClose: () => void;
  targetTrip: TripEvent;
  currentTime?: Date;
  senderName?: string;
  voiceTone?: UserProfile['voiceTone'];
  language?: AppLanguage;
  gmailConnectedEmail?: string | null;
  onConnectGmail?: () => Promise<void>;
  onUpdateAttendees?: (tripId: string, attendees: TripAttendee[]) => void;
  onToggleAutoAiWarning?: (tripId: string, enabled: boolean) => void;
  onConfirmSendNow?: (params: {
    trip: TripEvent;
    customSubject: string;
    customBody: string;
    enableAutoWarning: boolean;
    voiceDelayMin?: number;
    reason?: string;
    targetRecipients?: TripAttendee[];
  }) => Promise<{ sentAt: string; delayMin: number; recipientCount: number }>;
  onDispatchSuccess?: (tripId: string, delayMin: number, message: string) => void;
}

type VoiceStatus = VoiceAIDispatchState['status'];

function computeArrivalTime(
  scheduledTime: string,
  voiceDelayMin: number | null,
  liveEtaStr: string
): string {
  if (voiceDelayMin !== null && voiceDelayMin > 0) {
    const [h, m] = (scheduledTime || '').split(':').map(Number);
    if (!isNaN(h) && !isNaN(m)) {
      const totalMins = (h * 60 + m + Math.round(voiceDelayMin)) % 1440;
      const etaH = String(Math.floor(totalMins / 60)).padStart(2, '0');
      const etaM = String(totalMins % 60).padStart(2, '0');
      return `${etaH}:${etaM}`;
    }
  }
  return liveEtaStr;
}

const PT_EN_NUMBER_WORDS: Array<{ pattern: RegExp; minutes: number }> = [
  { pattern: /\b(vinte\s+e\s+cinco|twenty[\s-]+five)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 25 },
  { pattern: /\b(quarenta\s+e\s+cinco|forty[\s-]+five)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 45 },
  { pattern: /\b(cinco|five)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 5 },
  { pattern: /\b(dez|ten)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 10 },
  { pattern: /\b(quinze|fifteen)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 15 },
  { pattern: /\b(vinte|twenty)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 20 },
  { pattern: /\b(trinta|thirty)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 30 },
  { pattern: /\b(quarenta|forty)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 40 },
  { pattern: /\b(cinquenta|fifty)\s*(?:min(?:uto)?s?|minutes?)\b/i, minutes: 50 },
];

function parseTypedTextLocally(
  rawText: string,
  isEn: boolean,
  trip: {
    title: string;
    scheduledTime: string;
    liveEtaStr: string;
    recipients: TripAttendee[];
    senderName: string;
    voiceTone: UserProfile['voiceTone'];
  }
): VoiceInterpretResponse {
  const trimmed = rawText.trim();
  const lower = trimmed.toLowerCase();

  let delayMin: number | null = null;

  const hoursAndMinsMatch = lower.match(/\b(\d{1,2})\s*h(?:oras?)?\s*(?:e\s*)?(\d{1,2})\b/i);
  const explicitMinMatch = lower.match(/\b(\d{1,3})\s*(?:min(?:uto)?s?|minutes?|mins?)\b/i);
  const contextNumMatch = lower.match(
    /\b(?:atras(?:o|ado|ada)|late(?:\s+by)?|delay(?:ed)?(?:\s+by)?)\s*(?:de|em|por|by)?\s*(\d{1,3})\b/i
  );
  const hoursMatch = lower.match(/\b(\d{1,2})\s*(?:horas?|hours?|hrs?)\b/i);

  if (hoursAndMinsMatch) {
    const h = Number(hoursAndMinsMatch[1]);
    const m = Number(hoursAndMinsMatch[2]);
    const total = h * 60 + m;
    if (total > 0 && total <= 360) delayMin = total;
  } else if (explicitMinMatch) {
    const n = Number(explicitMinMatch[1]);
    if (n > 0 && n <= 360) delayMin = n;
  } else if (/\b(uma\s+hora\s+e\s+meia|one\s+and\s+a\s+half\s+hours?|an\s+hour\s+and\s+a\s+half)\b/i.test(lower)) {
    delayMin = 90;
  } else if (/\b(meia\s+hora|half\s+(?:an\s+)?hour)\b/i.test(lower)) {
    delayMin = 30;
  } else if (/\b(um\s+quarto\s+de\s+hora|(?:a\s+)?quarter\s+(?:of\s+an\s+)?hour)\b/i.test(lower)) {
    delayMin = 15;
  } else if (/\b(uma\s+hora|(?:an|one)\s+hour)\b/i.test(lower)) {
    delayMin = 60;
  } else if (hoursMatch) {
    const h = Number(hoursMatch[1]);
    if (h > 0 && h <= 6) delayMin = h * 60;
  } else if (contextNumMatch) {
    const n = Number(contextNumMatch[1]);
    if (n > 0 && n <= 360) delayMin = n;
  } else {
    for (const entry of PT_EN_NUMBER_WORDS) {
      if (entry.pattern.test(lower)) {
        delayMin = entry.minutes;
        break;
      }
    }
  }

  let reason: string | null = null;
  if (/\b(acidente|accident|crash|collision|choque)\b/i.test(lower)) {
    reason = 'acidente';
  } else if (/\b(tr[âa]nsito|traffic|engarrafamento|congestionamento|jam)\b/i.test(lower)) {
    reason = 'trânsito';
  } else if (/\b(obras|roadworks?|construction)\b/i.test(lower)) {
    reason = 'obras na via';
  } else if (/\b(chuva|mau\s+tempo|temporal|weather|rain|storm)\b/i.test(lower)) {
    reason = 'condições meteorológicas';
  } else if (/\b(avaria|furo|breakdown|flat\s+tire)\b/i.test(lower)) {
    reason = 'avaria no veículo';
  } else if (/\b(greve|strike|comboio|metro|autocarro|train|bus)\b/i.test(lower)) {
    reason = 'constrangimentos nos transportes';
  } else if (/\b(estacionamento|parking)\b/i.test(lower)) {
    reason = 'dificuldade de estacionamento';
  }

  const targetNicknames = trip.recipients
    .map((r) => (r.nickname || r.name || '').trim())
    .filter((label) => {
      if (label.length < 2) return false;
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(trimmed);
    });

  const hasPositiveDelay = delayMin !== null && delayMin > 0;
  const intent: VoiceInterpretIntent = hasPositiveDelay ? 'notify_delay' : 'unknown';
  const confidence = hasPositiveDelay ? 0.8 : 0.35;
  const clarification = hasPositiveDelay
    ? null
    : isEn
    ? 'Could not detect how many minutes late you will arrive. Please try again and include the delay in minutes (e.g., "15 minutes late").'
    : 'Não foi possível detetar quantos minutos de atraso terá. Tente novamente e indique os minutos de atraso (ex.: "15 minutos atrasado").';

  const safeTitle = (trip.title || 'Reunião').trim();
  const safeScheduled = (trip.scheduledTime || '00:00').trim();
  const arrivalStr = computeArrivalTime(safeScheduled, delayMin, trip.liveEtaStr);
  const safeSender =
    trip.senderName && trip.senderName !== 'Guest Account' ? trip.senderName : 'Condutor';
  const reasonClause = reason ? ` devido a ${reason}` : '';

  const subject = `Aviso de atraso — ${safeTitle} (${safeScheduled})`;

  let body: string;
  if (trip.voiceTone === 'Direct & Concise') {
    body = hasPositiveDelay
      ? `Olá,\n\nInformo que chegarei com ${delayMin} minutos de atraso à reunião "${safeTitle}" (marcada para as ${safeScheduled})${reasonClause}. Nova hora prevista de chegada: ${arrivalStr}.\n\nCumprimentos,\n${safeSender}`
      : `Olá,\n\nPrevê-se um atraso para a reunião "${safeTitle}" (marcada para as ${safeScheduled})${reasonClause}. Hora prevista de chegada: ${arrivalStr}.\n\nCumprimentos,\n${safeSender}`;
  } else if (trip.voiceTone === 'Executive Formal') {
    body = hasPositiveDelay
      ? `Estimado(a) participante,\n\nVenho por este meio informar que, ${reason ? `devido a ${reason}, ` : ''}deverei chegar com um atraso de ${delayMin} minutos à reunião "${safeTitle}", agendada para as ${safeScheduled}. A nova hora prevista de chegada será às ${arrivalStr}.\n\nAgradeço desde já a compreensão.\n\nCom os melhores cumprimentos,\n${safeSender}`
      : `Estimado(a) participante,\n\nVenho por este meio informar de um possível atraso para a reunião "${safeTitle}", agendada para as ${safeScheduled}${reasonClause}. A hora prevista de chegada é às ${arrivalStr}.\n\nCom os melhores cumprimentos,\n${safeSender}`;
  } else {
    body = hasPositiveDelay
      ? `Olá,\n\nPeço desculpa pelo incómodo, mas vou chegar com ${delayMin} minutos de atraso à reunião "${safeTitle}", marcada para as ${safeScheduled}${reasonClause}.\n\nA nova hora prevista de chegada é às ${arrivalStr}. Obrigado pela compreensão.\n\nCom os melhores cumprimentos,\n${safeSender}`
      : `Olá,\n\nPeço desculpa pelo incómodo, mas prevejo chegar com atraso à reunião "${safeTitle}", marcada para as ${safeScheduled}${reasonClause}.\n\nA hora prevista de chegada é às ${arrivalStr}. Obrigado pela compreensão.\n\nCom os melhores cumprimentos,\n${safeSender}`;
  }

  return {
    transcript: trimmed,
    intent,
    delayMin,
    reason,
    targetNicknames,
    confidence,
    subject,
    body,
    clarification,
  };
}

function getSpeechRecognitionCtor(): any {
  if (typeof window === 'undefined') return undefined;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
}

function getSupportedRecordingMimeType(): string {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return '';
  }
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  if (typeof window.MediaRecorder.isTypeSupported === 'function') {
    const match = candidates.find((t) => window.MediaRecorder.isTypeSupported(t));
    if (match) return match;
  }
  return '';
}

function mapSpeechErrorMessage(errorCode: string, isEn: boolean): string {
  switch (errorCode) {
    case 'not-allowed':
      return isEn
        ? 'Microphone permission was denied. Click the lock or microphone icon in your browser address bar, allow microphone access, and try again — or type your message below.'
        : 'A permissão do microfone foi recusada. Clique no ícone de cadeado ou microfone na barra de endereço do navegador, selecione "Permitir" e tente novamente — ou escreva abaixo.';
    case 'service-not-allowed':
      return isEn
        ? 'Browser speech recognition service is blocked or not allowed. Allow microphone permissions in your browser settings or type your instruction below.'
        : 'O serviço de reconhecimento de voz do navegador não é permitido neste contexto. Permita o acesso ao microfone nas definições do navegador ou escreva abaixo.';
    case 'audio-capture':
      return isEn
        ? 'No microphone was found or audio capture failed. Check your device microphone or type below.'
        : 'Nenhum microfone encontrado ou falha na captura de áudio. Verifique o microfone ou escreva abaixo.';
    case 'network':
      return isEn
        ? 'The browser speech recognition service could not connect or was blocked in this browser. Record audio instead, try again, or type your instruction below.'
        : 'O serviço de reconhecimento de voz do navegador não conseguiu ligar-se ou foi bloqueado. Grave áudio em alternativa, tente novamente ou escreva abaixo.';
    case 'no-speech':
      return isEn ? 'No speech detected.' : 'Nenhuma fala detetada.';
    default:
      return isEn
        ? 'Could not capture voice audio. Please try again or type instead.'
        : 'Não foi possível captar áudio de voz. Tente novamente ou escreva em alternativa.';
  }
}

let speechRecognitionBlockedInSession = false;

export const VoiceAIDispatchHUD: React.FC<VoiceAIDispatchHUDProps> = ({
  isOpen,
  onClose,
  targetTrip,
  currentTime = new Date(),
  senderName = '',
  voiceTone = 'Empathetic & Professional',
  language = 'pt',
  gmailConnectedEmail = null,
  onConnectGmail,
  onUpdateAttendees,
  onToggleAutoAiWarning,
  onConfirmSendNow,
}) => {
  const isEn = language === 'en';
  const isTempTrip = targetTrip.id === 'temp-trip';

  const { etaStr: liveEtaStr, delayMin: liveDelayMin } = computeTripLiveEta(
    targetTrip,
    currentTime
  );
  const validRecipients = extractValidRecipients(targetTrip.attendees);
  const hasGmailToken = Boolean(getGmailAccessToken() || gmailConnectedEmail);

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const mediaRecorderSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined';

  // HUD step & status strictly following spec:
  // Step order: 'voice' -> 'configure' -> 'sent'
  // Status values from VoiceAIDispatchState: 'idle' | 'listening' | 'analyzing' | 'preview' | 'sent'
  const [step, setStep] = useState<VoiceHUDStep>('voice');
  const [status, setStatus] = useState<VoiceStatus>('idle');

  // Voice capture state
  const [captureMode, setCaptureMode] = useState<'speech' | 'recorder'>('speech');
  const [audioLevel, setAudioLevel] = useState(0);
  const [waveformBars, setWaveformBars] = useState<number[]>(() => Array(12).fill(18));
  const [transcript, setTranscript] = useState('');
  const [typedText, setTypedText] = useState('');
  const [showTextFallback, setShowTextFallback] = useState(
    !speechSupported && !mediaRecorderSupported
  );
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [localFallbackNotice, setLocalFallbackNotice] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [noSpeechDetected, setNoSpeechDetected] = useState(false);
  const [silentAudioDetected, setSilentAudioDetected] = useState(false);

  // Interpretation & review state ('configure')
  const [voiceIntent, setVoiceIntent] = useState<VoiceInterpretIntent>('unknown');
  const [delayMinutes, setDelayMinutes] = useState<number | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [confidence, setConfidence] = useState<number>(0);
  const [clarification, setClarification] = useState<string | null>(null);
  const [selectedRecipientEmails, setSelectedRecipientEmails] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [autoArm, setAutoArm] = useState<boolean>(false);

  // Sending / auth feedback
  const [isConnectingGmail, setIsConnectingGmail] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{
    sentAt: string;
    delayMin: number;
    recipientCount: number;
  } | null>(null);

  // Refs to prevent infinite loops and ensure full hardware cleanup
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const stepRef = useRef(step);
  stepRef.current = step;
  const isMountedRef = useRef(true);

  const isListeningRef = useRef(false);
  const isManualAbortRef = useRef(false);
  const hadErrorRef = useRef(false);
  const hasStartedRef = useRef(false);
  const hasAudioStartedRef = useRef(false);
  const hasSpeechStartedRef = useRef(false);
  const hasFinalResultRef = useRef(false);
  const autoAudioFallbackUsedRef = useRef(false);
  const preferAudioRecorderRef = useRef(false);
  const transcriptRef = useRef('');
  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const peakAudioLevelRef = useRef(0);
  const analyserAttachedRef = useRef(false);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const textTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const openAndFocusTextFallback = () => {
    setShowTextFallback(true);
    setTimeout(() => {
      if (isMountedRef.current && textTextareaRef.current) {
        textTextareaRef.current.focus();
      }
    }, 60);
  };

  const getCalmMicBlockedMessage = () =>
    isEn
      ? 'Microphone access was blocked by the browser or embedded preview. You can open the app in a standalone tab or type your delay message below.'
      : 'O acesso ao microfone foi bloqueado pelo navegador ou pela pré-visualização incorporada. Pode abrir num separador autónomo ou escrever a sua mensagem abaixo.';

  const detachRecognitionHandlers = (rec: any) => {
    if (!rec) return;
    rec.onstart = null;
    rec.onaudiostart = null;
    rec.onspeechstart = null;
    rec.onnomatch = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
  };

  const clearTimers = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
  };

  const stopAudioMeter = () => {
    if (meterRafRef.current !== null) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (audioSourceRef.current) {
      try {
        audioSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      audioSourceRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // ignore
      }
      analyserRef.current = null;
    }
    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      if (ctx.state !== 'closed') {
        ctx.close().catch(() => {
          // ignore
        });
      }
    }
    analyserAttachedRef.current = false;
    setAudioLevel(0);
    setWaveformBars(Array(12).fill(18));
  };

  const startAudioMeter = async (stream: MediaStream) => {
    stopAudioMeter();
    peakAudioLevelRef.current = 0;

    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx: AudioContext = new AudioCtx();
      audioContextRef.current = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {
          // ignore resume rejection
        });
      }

      if (
        !isOpenRef.current ||
        !isMountedRef.current ||
        stepRef.current !== 'voice' ||
        isManualAbortRef.current
      ) {
        stopAudioMeter();
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);

      audioSourceRef.current = source;
      analyserRef.current = analyser;
      analyserAttachedRef.current = true;

      const timeData = new Uint8Array(analyser.fftSize);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      let lastUiUpdate = 0;

      const tick = (now: number) => {
        if (!analyserRef.current || !isListeningRef.current) return;
        analyserRef.current.getByteTimeDomainData(timeData);

        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const norm = (timeData[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        if (rms > peakAudioLevelRef.current) {
          peakAudioLevelRef.current = rms;
        }

        if (now - lastUiUpdate >= 60) {
          lastUiUpdate = now;
          const pct = Math.min(100, Math.round(rms * 350));
          setAudioLevel(pct);

          analyserRef.current.getByteFrequencyData(freqData);
          const bars: number[] = [];
          const stepSize = Math.max(1, Math.floor(freqData.length / 16));
          for (let b = 0; b < 12; b++) {
            const val = freqData[b * stepSize] || 0;
            bars.push(Math.max(10, Math.min(54, Math.round(10 + (val / 255) * 44))));
          }
          setWaveformBars(bars);
        }

        meterRafRef.current = requestAnimationFrame(tick);
      };

      meterRafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      console.warn('[VoiceAIDispatchHUD] Web Audio meter initialization skipped', err);
      analyserAttachedRef.current = false;
    }
  };

  const stopMediaTracks = () => {
    stopAudioMeter();
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      mediaStreamRef.current = null;
    }
  };

  const cleanupCapture = () => {
    isManualAbortRef.current = true;
    clearTimers();
    isListeningRef.current = false;

    if (recognitionRef.current) {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      detachRecognitionHandlers(rec);
      try {
        rec.abort();
      } catch {
        // ignore
      }
    }

    if (mediaRecorderRef.current) {
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch {
        // ignore
      }
    }

    stopMediaTracks();
    audioChunksRef.current = [];

    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
      analyzeAbortRef.current = null;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cleanupCapture();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reset all voice state when HUD opens or closes (never start listening on open)
  useEffect(() => {
    cleanupCapture();

    if (!isOpen) {
      setStep('voice');
      setStatus('idle');
      return;
    }

    const SpeechCtor = getSpeechRecognitionCtor();
    const hasRec =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof window !== 'undefined' &&
      typeof window.MediaRecorder !== 'undefined';

    const useRecorderPrimary =
      (speechRecognitionBlockedInSession || !SpeechCtor) && hasRec;

    setStep('voice');
    setStatus('idle');
    setCaptureMode(useRecorderPrimary ? 'recorder' : 'speech');
    setAudioLevel(0);
    setWaveformBars(Array(12).fill(18));
    setTranscript('');
    transcriptRef.current = '';
    setTypedText('');
    setShowTextFallback(!SpeechCtor && !hasRec);
    setCaptureNotice(null);
    setLocalFallbackNotice(null);
    setCaptureError(null);
    setNoSpeechDetected(false);
    setSilentAudioDetected(false);
    autoAudioFallbackUsedRef.current = false;
    preferAudioRecorderRef.current = speechRecognitionBlockedInSession;

    setVoiceIntent('unknown');
    setDelayMinutes(null);
    setReason(null);
    setConfidence(0);
    setClarification(null);
    setSelectedRecipientEmails(validRecipients.map((r) => r.email));
    setSubject('');
    setBody('');
    setAutoArm(false);

    setConnectError(null);
    setSendError(targetTrip.lastEmailError || null);
    setSentResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetTrip.id]);

  // Also clean up capture whenever step changes away from 'voice'
  useEffect(() => {
    if (step !== 'voice') {
      isManualAbortRef.current = true;
      clearTimers();
      isListeningRef.current = false;
      if (recognitionRef.current) {
        const rec = recognitionRef.current;
        recognitionRef.current = null;
        detachRecognitionHandlers(rec);
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
      if (mediaRecorderRef.current) {
        const recorder = mediaRecorderRef.current;
        mediaRecorderRef.current = null;
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        try {
          if (recorder.state !== 'inactive') {
            recorder.stop();
          }
        } catch {
          // ignore
        }
      }
      stopMediaTracks();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Keep selectedRecipientEmails valid if user edits recipients in configure step
  useEffect(() => {
    const validSet = new Set(validRecipients.map((r) => r.email.toLowerCase()));
    setSelectedRecipientEmails((prev) => {
      const kept = prev.filter((e) => validSet.has(e.toLowerCase()));
      if (kept.length === 0 && validRecipients.length > 0 && prev.length === 0) {
        return validRecipients.map((r) => r.email);
      }
      return kept;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetTrip.attendees]);

  const applyInterpretationResult = (
    parsed: VoiceInterpretResponse,
    fallbackTranscript?: string
  ) => {
    const finalTranscript = (parsed.transcript || fallbackTranscript || '').trim();

    if (!finalTranscript) {
      setStatus('idle');
      setNoSpeechDetected(true);
      setStep('voice');
      return;
    }

    setTranscript(finalTranscript);
    setVoiceIntent(parsed.intent || 'unknown');
    setDelayMinutes(
      typeof parsed.delayMin === 'number' && parsed.delayMin > 0
        ? Math.round(parsed.delayMin)
        : null
    );
    setReason(parsed.reason || null);
    setConfidence(
      typeof parsed.confidence === 'number' ? Math.min(1, Math.max(0, parsed.confidence)) : 0.5
    );
    setClarification(parsed.clarification || null);
    setSubject(parsed.subject || '');
    setBody(parsed.body || '');

    const currentValid = extractValidRecipients(targetTrip.attendees);
    if (Array.isArray(parsed.targetNicknames) && parsed.targetNicknames.length > 0) {
      const needleSet = parsed.targetNicknames.map((n) => n.trim().toLowerCase());
      const matched = currentValid.filter((r) => {
        const nick = (r.nickname || '').trim().toLowerCase();
        const name = (r.name || '').trim().toLowerCase();
        return needleSet.some(
          (needle) =>
            (nick && (nick === needle || nick.includes(needle) || needle.includes(nick))) ||
            (name && (name === needle || name.includes(needle) || needle.includes(name)))
        );
      });
      setSelectedRecipientEmails(
        matched.length > 0
          ? matched.map((r) => r.email)
          : currentValid.map((r) => r.email)
      );
    } else {
      setSelectedRecipientEmails(currentValid.map((r) => r.email));
    }

    setStep('configure');
    setStatus('preview');
  };

  const applyLocalTypedFallback = (rawText: string, missingKey: boolean) => {
    const localParsed = parseTypedTextLocally(rawText, isEn, {
      title: targetTrip.title,
      scheduledTime: targetTrip.scheduledTime,
      liveEtaStr,
      recipients: targetTrip.attendees,
      senderName: senderName && senderName !== 'Guest Account' ? senderName : 'Condutor',
      voiceTone,
    });
    setLocalFallbackNotice(
      missingKey
        ? isEn
          ? 'Local fallback parser used (server AI key missing). Please review the draft before sending.'
          : 'Foi usada interpretação local do texto (chave de IA em falta no servidor). Reveja o rascunho antes de enviar.'
        : isEn
        ? 'Local fallback parser used (AI server unavailable). Please review the draft before sending.'
        : 'Foi usada interpretação local do texto (servidor de IA indisponível). Reveja o rascunho antes de enviar.'
    );
    applyInterpretationResult(localParsed, rawText);
  };

  const analyzeWithServer = async (input: {
    transcript?: string;
    audioBase64?: string;
    mimeType?: string;
    allowLocalTextFallback?: boolean;
  }) => {
    if (!isOpenRef.current || !isMountedRef.current) return;

    setStatus('analyzing');
    setCaptureError(null);
    setLocalFallbackNotice(null);
    setNoSpeechDetected(false);

    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    const clientTimeout = setTimeout(() => controller.abort(), 26000);
    let missingApiKeyFailure = false;

    try {
      const clientFallbackApiKey = (import.meta.env.VITE_GEMINI_API_KEY || '').trim();
      const response = await fetch('/api/voice-interpret', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          transcript: input.transcript,
          audioBase64: input.audioBase64,
          mimeType: input.mimeType,
          ...(clientFallbackApiKey ? { apiKey: clientFallbackApiKey } : {}),
          language,
          trip: {
            title: targetTrip.title,
            scheduledTime: targetTrip.scheduledTime,
            liveEtaStr,
            liveDelayMin: liveDelayMin > 0 ? liveDelayMin : 0,
            recipients: targetTrip.attendees.map((a) => ({
              name: a.name,
              ...(a.nickname ? { nickname: a.nickname } : {}),
            })),
            senderName:
              senderName && senderName !== 'Guest Account' ? senderName : 'Condutor',
            voiceTone,
          },
        }),
      });

      const contentType = response.headers.get('content-type') || '';
      const rawText = await response.text();
      let payload: any = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || typeof payload !== 'object') {
        console.error('[VoiceAIDispatchHUD] /api/voice-interpret HTTP error', {
          status: response.status,
          statusText: response.statusText,
          contentType,
          rawPreview: rawText.slice(0, 500),
        });

        if (payload?.code === 'MISSING_GEMINI_API_KEY') {
          missingApiKeyFailure = true;
          throw new Error(
            isEn
              ? `Server AI key (GEMINI_API_KEY) is missing on the server (HTTP ${response.status}).`
              : `A chave de IA (GEMINI_API_KEY) falta no servidor (HTTP ${response.status}).`
          );
        }

        if (response.status === 404) {
          throw new Error(
            isEn
              ? 'Voice backend (/api/voice-interpret) was not found (HTTP 404). Make sure the API serverless route is deployed.'
              : 'O endpoint de voz (/api/voice-interpret) não foi encontrado (HTTP 404). Verifique se a rota serverless da API está publicada.'
          );
        }

        if (!payload) {
          throw new Error(
            isEn
              ? `Voice server returned an invalid non-JSON response (HTTP ${response.status}, ${contentType || 'unknown'}). Check server deployment logs and GEMINI_API_KEY.`
              : `O servidor de voz devolveu uma resposta inválida não-JSON (HTTP ${response.status}, ${contentType || 'desconhecido'}). Verifique os logs do servidor e a variável GEMINI_API_KEY.`
          );
        }

        const errMsg =
          typeof payload.error === 'string' && payload.error
            ? `${payload.error} (HTTP ${response.status})`
            : isEn
            ? `Failed to interpret voice command (HTTP ${response.status}).`
            : `Falha ao interpretar o comando de voz (HTTP ${response.status}).`;
        throw new Error(errMsg);
      }

      if (!isOpenRef.current || !isMountedRef.current) return;

      applyInterpretationResult(payload as VoiceInterpretResponse, input.transcript);
    } catch (err) {
      if (!isOpenRef.current || !isMountedRef.current) return;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort && isManualAbortRef.current) {
        return;
      }
      if (input.allowLocalTextFallback && input.transcript && input.transcript.trim()) {
        applyLocalTypedFallback(input.transcript.trim(), missingApiKeyFailure);
        return;
      }
      setStatus('idle');
      setStep('voice');
      openAndFocusTextFallback();
      if (missingApiKeyFailure) {
        setCaptureError(null);
        setCaptureNotice(
          isEn
            ? 'Direct audio transcription requires a server AI key. Type your delay notice below and your email draft will be prepared automatically.'
            : 'A transcrição direta de áudio gravado requer uma chave de IA no servidor. Escreva o seu aviso de atraso abaixo para gerar o rascunho automaticamente.'
        );
        return;
      }
      setCaptureError(
        isAbort
          ? isEn
            ? 'Voice interpretation timed out waiting for the server. Please try again or type below.'
            : 'A interpretação de voz excedeu o tempo limite do servidor. Tente novamente ou escreva abaixo.'
          : err instanceof Error
          ? err.message
          : isEn
          ? 'Could not analyze voice instruction.'
          : 'Não foi possível analisar a instrução de voz.'
      );
    } finally {
      clearTimeout(clientTimeout);
      analyzeAbortRef.current = null;
    }
  };

  const stopActiveCapture = () => {
    clearTimers();
    isListeningRef.current = false;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      return;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        if (typeof mediaRecorderRef.current.requestData === 'function') {
          try {
            mediaRecorderRef.current.requestData();
          } catch {
            // ignore
          }
        }
        mediaRecorderRef.current.stop();
      } catch {
        stopMediaTracks();
        setStatus('idle');
      }
    } else {
      stopMediaTracks();
      setStatus('idle');
    }
  };

  const startWebSpeechCapture = () => {
    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) return;

    if (recognitionRef.current) {
      const stale = recognitionRef.current;
      recognitionRef.current = null;
      detachRecognitionHandlers(stale);
      try {
        stale.abort();
      } catch {
        // ignore
      }
    }

    // One recognition instance per tap stored in ref; never call start() inside onend or onerror
    const recognition = new SpeechCtor();
    recognitionRef.current = recognition;
    recognition.lang = language === 'en' ? 'en-GB' : 'pt-PT';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    transcriptRef.current = '';
    setTranscript('');
    setCaptureMode('speech');
    setCaptureNotice(null);
    hadErrorRef.current = false;
    hasStartedRef.current = false;
    hasAudioStartedRef.current = false;
    hasSpeechStartedRef.current = false;
    hasFinalResultRef.current = false;
    isManualAbortRef.current = false;
    isListeningRef.current = true;
    setStatus('listening');

    const scheduleSilenceTimeout = () => {
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = setTimeout(() => {
        if (!isListeningRef.current) return;
        const words = transcriptRef.current.trim().split(/\s+/).filter(Boolean);
        if (words.length < 3) {
          isManualAbortRef.current = true;
          const activeRec = recognitionRef.current;
          recognitionRef.current = null;
          isListeningRef.current = false;
          if (activeRec) {
            detachRecognitionHandlers(activeRec);
            try {
              activeRec.abort();
            } catch {
              // ignore
            }
          }
          setStatus('idle');
          setNoSpeechDetected(true);
        }
      }, 10000);
    };

    scheduleSilenceTimeout();

    recognition.onstart = () => {
      hasStartedRef.current = true;
    };

    recognition.onaudiostart = () => {
      hasAudioStartedRef.current = true;
    };

    recognition.onspeechstart = () => {
      hasSpeechStartedRef.current = true;
    };

    recognition.onnomatch = () => {
      console.warn('[VoiceAIDispatchHUD] SpeechRecognition nomatch', {
        hasStarted: hasStartedRef.current,
        hasAudioStarted: hasAudioStartedRef.current,
        hasSpeechStarted: hasSpeechStartedRef.current,
        lang: recognition.lang,
      });
    };

    recognition.onresult = (event: any) => {
      if (!isOpenRef.current || isManualAbortRef.current) return;
      let combined = '';
      let hasFinal = false;
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        if (res?.[0]?.transcript) {
          combined += (combined ? ' ' : '') + res[0].transcript;
        }
        if (res.isFinal) {
          hasFinal = true;
        }
      }
      const cleaned = combined.trim();
      transcriptRef.current = cleaned;
      setTranscript(cleaned);

      if (hasFinal) {
        hasFinalResultRef.current = true;
        clearTimers();
        try {
          recognition.stop();
        } catch {
          // ignore
        }
      } else if (cleaned.length > 0) {
        scheduleSilenceTimeout();
      }
    };

    recognition.onerror = (event: any) => {
      clearTimers();
      isListeningRef.current = false;
      const activeRec = recognitionRef.current;
      recognitionRef.current = null;
      if (activeRec) {
        detachRecognitionHandlers(activeRec);
        try {
          activeRec.abort();
        } catch {
          // ignore
        }
      }
      if (isManualAbortRef.current) return;

      hadErrorRef.current = true;
      const errCode = String(event?.error || 'unknown');
      const diagContext = {
        error: errCode,
        message: typeof event?.message === 'string' ? event.message : '',
        hasStarted: hasStartedRef.current,
        hasAudioStarted: hasAudioStartedRef.current,
        hasSpeechStarted: hasSpeechStartedRef.current,
        hasFinalResult: hasFinalResultRef.current,
        transcriptLength: transcriptRef.current.trim().length,
        onLine: typeof navigator !== 'undefined' ? navigator.onLine : undefined,
        isSecureContext: typeof window !== 'undefined' ? window.isSecureContext : undefined,
        inIframe:
          typeof window !== 'undefined'
            ? (() => {
                try {
                  return window.self !== window.top;
                } catch {
                  return true;
                }
              })()
            : undefined,
        lang: recognition.lang,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      };

      console.warn('[VoiceAIDispatchHUD] SpeechRecognition error', diagContext);
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        navigator.permissions
          .query({ name: 'microphone' as PermissionName })
          .then((perm) => {
            console.warn('[VoiceAIDispatchHUD] Microphone permission state on error:', perm.state);
          })
          .catch(() => {
            // Permissions API query unsupported for microphone in this browser
          });
      }

      if (errCode === 'no-speech' || errCode === 'aborted') {
        setStatus('idle');
        setNoSpeechDetected(true);
        return;
      }

      if (errCode === 'network') {
        speechRecognitionBlockedInSession = true;
        preferAudioRecorderRef.current = true;
        if (mediaRecorderSupported && !autoAudioFallbackUsedRef.current && !hasFinalResultRef.current) {
          autoAudioFallbackUsedRef.current = true;
          setCaptureError(null);
          setNoSpeechDetected(false);
          setSilentAudioDetected(false);
          setCaptureNotice(
            isEn
              ? 'Browser speech service was blocked (network) — switched to direct microphone recording for AI transcription.'
              : 'O serviço de voz do navegador foi bloqueado (network) — a gravar áudio diretamente do microfone para transcrição por IA.'
          );
          void (async () => {
            await new Promise((resolve) => setTimeout(resolve, 80));
            if (
              !isOpenRef.current ||
              !isMountedRef.current ||
              stepRef.current !== 'voice'
            ) {
              return;
            }
            try {
              await startMediaRecorderCapture();
            } catch (fallbackErr) {
              console.error(
                '[VoiceAIDispatchHUD] Fallback startMediaRecorderCapture failed',
                fallbackErr
              );
              setStatus('idle');
              setCaptureNotice(null);
              setShowTextFallback(true);
              setCaptureError(mapSpeechErrorMessage('network', isEn));
            }
          })();
          return;
        }
        setStatus('idle');
        setShowTextFallback(true);
        setCaptureError(mapSpeechErrorMessage('network', isEn));
        return;
      }

      const capturedWords = transcriptRef.current.trim().split(/\s+/).filter(Boolean);
      if (capturedWords.length >= 3 && hasFinalResultRef.current) {
        void analyzeWithServer({
          transcript: transcriptRef.current.trim(),
          allowLocalTextFallback: true,
        });
        return;
      }

      if (errCode === 'service-not-allowed' || errCode === 'not-allowed') {
        speechRecognitionBlockedInSession = true;
        preferAudioRecorderRef.current = true;
        setStatus('idle');
        setCaptureError(null);
        setNoSpeechDetected(false);
        setCaptureNotice(getCalmMicBlockedMessage());
        openAndFocusTextFallback();
        return;
      }

      setStatus('idle');
      if (errCode === 'audio-capture') {
        openAndFocusTextFallback();
      }

      setCaptureError(mapSpeechErrorMessage(errCode, isEn));
    };

    recognition.onend = () => {
      clearTimers();
      isListeningRef.current = false;
      const activeRec = recognitionRef.current;
      recognitionRef.current = null;
      if (activeRec) {
        detachRecognitionHandlers(activeRec);
      }
      if (isManualAbortRef.current || hadErrorRef.current || !isOpenRef.current) {
        return;
      }

      const finalText = transcriptRef.current.trim();
      const words = finalText.split(/\s+/).filter(Boolean);
      if (words.length >= 3) {
        void analyzeWithServer({ transcript: finalText, allowLocalTextFallback: true });
      } else {
        setStatus('idle');
        setNoSpeechDetected(true);
      }
    };

    try {
      recognition.start();
    } catch (startErr) {
      console.error('[VoiceAIDispatchHUD] SpeechRecognition start() failed', startErr);
      clearTimers();
      isListeningRef.current = false;
      recognitionRef.current = null;
      detachRecognitionHandlers(recognition);
      setStatus('idle');
      openAndFocusTextFallback();
      setCaptureError(mapSpeechErrorMessage('audio-capture', isEn));
    }
  };

  const startMediaRecorderCapture = async () => {
    if (!mediaRecorderSupported) {
      openAndFocusTextFallback();
      return;
    }
    if (isListeningRef.current || mediaStreamRef.current) {
      return;
    }

    isManualAbortRef.current = false;
    hadErrorRef.current = false;
    setSilentAudioDetected(false);
    setCaptureMode('recorder');

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      const name = String(err?.name || '');
      console.warn('[VoiceAIDispatchHUD] getUserMedia failed', { name, message: err?.message });
      setStatus('idle');
      openAndFocusTextFallback();
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCaptureError(null);
        setCaptureNotice(getCalmMicBlockedMessage());
      } else {
        setCaptureNotice(null);
        setCaptureError(mapSpeechErrorMessage('audio-capture', isEn));
      }
      return;
    }

    if (
      !isOpenRef.current ||
      !isMountedRef.current ||
      stepRef.current !== 'voice' ||
      isManualAbortRef.current
    ) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    stopMediaTracks();
    mediaStreamRef.current = stream;
    const chosenMimeType = getSupportedRecordingMimeType();
    audioChunksRef.current = [];

    let recorder: MediaRecorder;
    try {
      recorder = chosenMimeType
        ? new MediaRecorder(stream, { mimeType: chosenMimeType })
        : new MediaRecorder(stream);
    } catch (recErr) {
      console.warn('[VoiceAIDispatchHUD] MediaRecorder constructor failed', recErr);
      stream.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      setStatus('idle');
      setCaptureNotice(null);
      setShowTextFallback(true);
      setCaptureError(mapSpeechErrorMessage('audio-capture', isEn));
      return;
    }

    mediaRecorderRef.current = recorder;
    isListeningRef.current = true;
    setStatus('listening');
    void startAudioMeter(stream);

    maxDurationTimerRef.current = setTimeout(() => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        try {
          if (typeof mediaRecorderRef.current.requestData === 'function') {
            try {
              mediaRecorderRef.current.requestData();
            } catch {
              // ignore
            }
          }
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
    }, 15000);

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        audioChunksRef.current.push(event.data);
      }
    };

    recorder.onerror = (recErr) => {
      console.warn('[VoiceAIDispatchHUD] MediaRecorder error', recErr);
      clearTimers();
      isListeningRef.current = false;
      mediaRecorderRef.current = null;
      stopMediaTracks();
      if (!isManualAbortRef.current) {
        setStatus('idle');
        setCaptureNotice(null);
        setShowTextFallback(true);
        setCaptureError(mapSpeechErrorMessage('audio-capture', isEn));
      }
    };

    recorder.onstop = () => {
      clearTimers();
      isListeningRef.current = false;
      const mime = recorder.mimeType || chosenMimeType || 'audio/webm';
      const peakLevel = peakAudioLevelRef.current;
      const hadMeter = analyserAttachedRef.current;
      mediaRecorderRef.current = null;
      stopMediaTracks();

      if (isManualAbortRef.current || !isOpenRef.current) {
        audioChunksRef.current = [];
        return;
      }

      const audioBlob = new Blob(audioChunksRef.current, { type: mime });
      audioChunksRef.current = [];

      console.info('[VoiceAIDispatchHUD] MediaRecorder stopped', {
        audioBlobSize: audioBlob.size,
        audioBlobType: audioBlob.type || mime,
        peakAudioLevel: Number(peakLevel.toFixed(4)),
        analyserAttached: hadMeter,
      });

      const isSilentStream = hadMeter && peakLevel < 0.002;
      if (audioBlob.size <= 2048 || isSilentStream) {
        setStatus('idle');
        setCaptureNotice(null);
        setSilentAudioDetected(isSilentStream || audioBlob.size <= 2048);
        setNoSpeechDetected(true);
        setShowTextFallback(true);
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => {
        if (!isOpenRef.current || isManualAbortRef.current) return;
        setStatus('idle');
        setCaptureNotice(null);
        setShowTextFallback(true);
        setCaptureError(mapSpeechErrorMessage('audio-capture', isEn));
      };
      reader.onloadend = () => {
        if (!isOpenRef.current || isManualAbortRef.current) return;
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        if (!base64) {
          setStatus('idle');
          setCaptureNotice(null);
          setNoSpeechDetected(true);
          return;
        }
        setCaptureNotice(null);
        void analyzeWithServer({ audioBase64: base64, mimeType: mime });
      };
      reader.readAsDataURL(audioBlob);
    };

    try {
      recorder.start();
    } catch (startErr) {
      console.warn('[VoiceAIDispatchHUD] MediaRecorder start() failed', startErr);
      clearTimers();
      isListeningRef.current = false;
      mediaRecorderRef.current = null;
      stopMediaTracks();
      setStatus('idle');
      setCaptureNotice(null);
      setShowTextFallback(true);
      setCaptureError(mapSpeechErrorMessage('audio-capture', isEn));
    }
  };

  const handleMicTap = () => {
    if (status === 'analyzing') return;
    if (isListeningRef.current) {
      stopActiveCapture();
      return;
    }

    setCaptureError(null);
    setCaptureNotice(null);
    setNoSpeechDetected(false);
    setSilentAudioDetected(false);

    if ((preferAudioRecorderRef.current || speechRecognitionBlockedInSession) && mediaRecorderSupported) {
      void startMediaRecorderCapture();
    } else if (speechSupported) {
      startWebSpeechCapture();
    } else if (mediaRecorderSupported) {
      void startMediaRecorderCapture();
    } else {
      setShowTextFallback(true);
    }
  };

  const handleRecordAudioFallback = () => {
    if (status === 'analyzing') return;
    cleanupCapture();
    preferAudioRecorderRef.current = true;
    setCaptureError(null);
    setCaptureNotice(null);
    setNoSpeechDetected(false);
    setSilentAudioDetected(false);
    void startMediaRecorderCapture();
  };

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = typedText.trim();
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length < 3) {
      setCaptureError(
        isEn
          ? 'Please enter at least 3 words describing your delay notice.'
          : 'Escreva pelo menos 3 palavras a descrever o aviso de atraso.'
      );
      return;
    }
    cleanupCapture();
    void analyzeWithServer({ transcript: cleaned, allowLocalTextFallback: true });
  };

  const handleTryAgain = () => {
    cleanupCapture();
    setStep('voice');
    setStatus('idle');
    setTranscript('');
    transcriptRef.current = '';
    setCaptureNotice(null);
    setLocalFallbackNotice(null);
    setCaptureError(null);
    setNoSpeechDetected(false);
    setSilentAudioDetected(false);
    setVoiceIntent('unknown');
    setDelayMinutes(null);
    setReason(null);
    setClarification(null);
    setSendError(null);
  };

  const handleConnectGoogle = async () => {
    if (!onConnectGmail) return;
    setConnectError(null);
    setIsConnectingGmail(true);
    try {
      await onConnectGmail();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnectError(msg || 'Não foi possível ligar a sua conta Google.');
    } finally {
      setIsConnectingGmail(false);
    }
  };

  const toggleRecipientSelection = (email: string) => {
    setSelectedRecipientEmails((prev) => {
      const exists = prev.some((e) => e.toLowerCase() === email.toLowerCase());
      if (exists) {
        return prev.filter((e) => e.toLowerCase() !== email.toLowerCase());
      }
      return [...prev, email];
    });
  };

  const chosenRecipients = validRecipients.filter((r) =>
    selectedRecipientEmails.some((sel) => sel.toLowerCase() === r.email.toLowerCase())
  );

  const computedArrivalStr = computeArrivalTime(
    targetTrip.scheduledTime,
    delayMinutes,
    liveEtaStr
  );

  const effectiveDelayForRule = delayMinutes ?? 0;
  const sendRuleCheck = canSendLateWarningForTrip(
    targetTrip,
    liveDelayMin,
    effectiveDelayForRule > 0 ? effectiveDelayForRule : undefined
  );

  const canConfirmAndSend =
    voiceIntent === 'notify_delay' &&
    delayMinutes !== null &&
    delayMinutes > 0 &&
    !isSending &&
    !isTempTrip;

  const handleConfirmSend = async () => {
    setSendError(null);

    if (voiceIntent !== 'notify_delay' || delayMinutes === null || delayMinutes <= 0) {
      return;
    }

    if (isTempTrip) {
      setSendError(
        isEn
          ? 'Create a trip first before sending a Gmail warning.'
          : 'Crie primeiro um trajeto antes de enviar um aviso pelo Gmail.'
      );
      return;
    }

    if (chosenRecipients.length === 0) {
      setSendError(
        isEn
          ? 'Select or add at least one valid recipient email.'
          : 'Selecione ou adicione pelo menos um endereço de e-mail válido.'
      );
      return;
    }

    if (!sendRuleCheck.allowed) {
      setSendError(
        sendRuleCheck.reason ||
          (isEn
            ? 'Email already sent for this delay tier.'
            : 'Aviso já enviado para este nível de atraso.')
      );
      return;
    }

    if (!hasGmailToken) {
      setSendError(
        isEn
          ? 'Sign in with Google first to send from your Gmail account.'
          : 'Inicie sessão com o Google primeiro para enviar o e-mail a partir da sua conta Gmail.'
      );
      return;
    }

    if (!onConfirmSendNow) return;

    setIsSending(true);
    try {
      const res = await onConfirmSendNow({
        trip: targetTrip,
        customSubject: subject,
        customBody: body,
        enableAutoWarning: autoArm,
        voiceDelayMin: delayMinutes,
        reason: reason || undefined,
        targetRecipients: chosenRecipients,
      });
      setSentResult(res);
      setStep('sent');
      setStatus('sent');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSendError(msg || 'Falha ao enviar email pelo Gmail.');
    } finally {
      setIsSending(false);
    }
  };

  if (!isOpen) return null;

  const statusBadge = (() => {
    if (status === 'listening') {
      return {
        label: isEn ? 'Listening' : 'A escutar',
        cls: 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border-rose-200 dark:border-rose-800',
        dotCls: 'bg-rose-500 animate-ping',
      };
    }
    if (status === 'analyzing') {
      return {
        label: isEn ? 'Analyzing' : 'A analisar',
        cls: 'bg-sky-50 dark:bg-sky-950/60 text-[#0284C7] dark:text-[#38BDF8] border-sky-200 dark:border-sky-800',
        dotCls: 'bg-[#0284C7] animate-pulse',
      };
    }
    if (status === 'sent') {
      return {
        label: isEn ? 'Sent' : 'Enviado',
        cls: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
        dotCls: 'bg-emerald-500',
      };
    }
    return {
      label: isEn ? 'Ready' : 'Pronto',
      cls: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      dotCls: 'bg-emerald-500',
    };
  })();

  const handleCloseModal = () => {
    if (isSending) return;
    cleanupCapture();
    onClose();
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 overflow-hidden">
        {/* Darkened backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-[#070D18]/85 backdrop-blur-md"
          onClick={handleCloseModal}
        />

        {/* Modal Container */}
        <motion.div
          initial={{ scale: 0.94, y: 20, opacity: 0 }}
          animate={{ scale: 1, y: 0, opacity: 1 }}
          exit={{ scale: 0.94, y: 16, opacity: 0 }}
          transition={{ type: 'spring', damping: 26, stiffness: 300 }}
          className="relative z-10 w-full max-w-xl bg-white dark:bg-[#0E1726] border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        >
          {/* Header Bar */}
          <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800/80 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/60">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-8 h-8 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-[#FF6B57] flex items-center justify-center shrink-0">
                <Mic size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <span className="font-mono-telemetry text-[11px] sm:text-xs font-bold text-slate-800 dark:text-slate-200 tracking-wider uppercase block truncate">
                  {isEn ? 'AVISO IA // VOICE DISPATCH' : 'AVISO IA // COMANDO DE VOZ'}
                </span>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono-telemetry truncate">
                  {targetTrip.title} · {targetTrip.scheduledTime}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`px-2.5 py-0.5 rounded-full border font-mono-telemetry text-[10px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap ${statusBadge.cls}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotCls}`} />
                {statusBadge.label}
              </span>

              <button
                type="button"
                onClick={handleCloseModal}
                disabled={isSending}
                className="min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-white transition-colors"
                aria-label={isEn ? 'Close' : 'Fechar'}
              >
                <X size={20} />
              </button>
            </div>
          </div>

          {/* Body Content */}
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 flex flex-col gap-4">
            {/* STEP 1: VOICE CAPTURE */}
            {step === 'voice' && (
              <div className="flex flex-col items-center text-center space-y-4 py-2">
                {status !== 'analyzing' ? (
                  <>
                    {/* Large Mic Button (starts listening ONLY on tap) */}
                    <div className="relative w-32 h-32 flex items-center justify-center my-1">
                      {status === 'listening' && (
                        <>
                          <motion.div
                            animate={{ scale: [1, 1.3, 1], opacity: [0.35, 0.7, 0.35] }}
                            transition={{ repeat: Infinity, duration: 1.5 }}
                            className="absolute inset-0 rounded-full bg-[#FF6B57]/30 blur-xl"
                          />
                          <motion.div
                            animate={{ scale: [1, 1.15, 1] }}
                            transition={{ repeat: Infinity, duration: 1.1 }}
                            className="absolute inset-2 rounded-full border-2 border-[#FF6B57]/50"
                          />
                        </>
                      )}

                      <button
                        type="button"
                        onClick={handleMicTap}
                        aria-label={
                          status === 'listening'
                            ? isEn
                              ? 'Stop listening'
                              : 'Parar captura'
                            : isEn
                            ? 'Tap microphone to speak'
                            : 'Tocar no microfone para falar'
                        }
                        className={`relative z-10 w-24 h-24 rounded-full text-white flex items-center justify-center shadow-xl transition-all active:scale-95 ${
                          status === 'listening'
                            ? 'bg-gradient-to-tr from-rose-600 to-[#FF6B57] shadow-rose-500/35 ring-4 ring-rose-500/20'
                            : 'bg-gradient-to-tr from-[#0284C7] to-[#29B6F6] shadow-[#29B6F6]/30 hover:scale-105'
                        }`}
                      >
                        {status === 'listening' ? <Square size={28} /> : <Mic size={36} />}
                      </button>
                    </div>

                    {/* Live Waveform & Audio Meter while listening */}
                    {status === 'listening' && (
                      <div className="w-full max-w-xs space-y-2">
                        <div className="flex items-center justify-center gap-1.5 h-12">
                          {captureMode === 'recorder'
                            ? waveformBars.map((h, i) => (
                                <div
                                  key={i}
                                  style={{ height: `${h}px` }}
                                  className={`w-1.5 rounded-full transition-[height] duration-75 ${
                                    audioLevel > 5 ? 'bg-[#29B6F6]' : 'bg-slate-300 dark:bg-slate-700'
                                  }`}
                                />
                              ))
                            : [20, 38, 18, 46, 28, 52, 22, 42, 30, 48, 18, 34].map((h, i) => (
                                <motion.div
                                  key={i}
                                  animate={{ height: [h * 0.3, h, h * 0.35] }}
                                  transition={{
                                    repeat: Infinity,
                                    duration: 0.55 + (i % 3) * 0.18,
                                    delay: i * 0.04,
                                  }}
                                  className="w-1.5 rounded-full bg-[#29B6F6]"
                                />
                              ))}
                        </div>

                        {captureMode === 'recorder' && (
                          <div className="space-y-1">
                            <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                              <div
                                style={{ width: `${audioLevel}%` }}
                                className={`h-full rounded-full transition-[width] duration-75 ${
                                  audioLevel > 8 ? 'bg-emerald-500' : 'bg-amber-400'
                                }`}
                              />
                            </div>
                            <span className="font-mono-telemetry text-[10px] text-slate-500 dark:text-slate-400 block">
                              {audioLevel > 3
                                ? isEn
                                  ? `Mic signal detected (${audioLevel}%)`
                                  : `Sinal do microfone detetado (${audioLevel}%)`
                                : isEn
                                ? 'Waiting for sound — speak close to the mic...'
                                : 'A aguardar som — fale próximo do microfone...'}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-1">
                      <h3 className="font-headline font-bold text-xl text-[#0F172A] dark:text-[#F8FAFC]">
                        {status === 'listening'
                          ? captureMode === 'recorder'
                            ? isEn
                              ? 'Recording audio... Tap to Stop'
                              : 'A gravar áudio... Toque para parar'
                            : isEn
                            ? 'Listening... Tap to Stop'
                            : 'A escutar... Toque para parar'
                          : isEn
                          ? 'Tap the mic to dictate a delay notice'
                          : 'Toque no microfone para ditar o aviso'}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                        {isEn
                          ? 'E.g., "Tell the client I will arrive 15 minutes late due to an accident."'
                          : 'Ex.: "Avisa o cliente que vou chegar 15 minutos atrasado por causa de um acidente."'}
                      </p>
                    </div>

                    {/* Automatic audio fallback notice */}
                    {captureNotice && (
                      <div className="w-full p-3 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-left text-xs text-sky-800 dark:text-sky-200 flex items-start gap-2">
                        <Sparkles size={15} className="shrink-0 mt-0.5 text-[#0284C7] dark:text-[#38BDF8]" />
                        <span className="break-words min-w-0">{captureNotice}</span>
                      </div>
                    )}

                    {/* Live transcript preview box under the mic */}
                    {(status === 'listening' || transcript) && (
                      <div className="w-full p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-left">
                        <span className="font-mono-telemetry text-[10px] text-slate-400 uppercase tracking-wider block mb-1">
                          {captureMode === 'recorder'
                            ? isEn
                              ? 'AUDIO RECORDING'
                              : 'GRAVAÇÃO DE ÁUDIO'
                            : isEn
                            ? 'LIVE TRANSCRIPT'
                            : 'TRANSCRIÇÃO EM TEMPO REAL'}
                        </span>
                        <p className="font-body text-sm text-[#0F172A] dark:text-slate-200 italic min-h-[24px] break-words">
                          {transcript ||
                            (status === 'listening' && captureMode === 'recorder'
                              ? isEn
                                ? 'Recording audio directly (up to 15s)... Speak clearly and tap Stop when done.'
                                : 'A gravar áudio diretamente (até 15s)... Fale claramente e toque em Parar ao terminar.'
                              : isEn
                              ? 'Waiting for speech...'
                              : 'A aguardar fala...')}
                        </p>
                      </div>
                    )}

                    {/* No speech / silent mic detected notice + Try again */}
                    {noSpeechDetected && (
                      <div className="w-full p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-left space-y-2.5">
                        <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300 text-xs font-medium">
                          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                          <span>
                            {silentAudioDetected
                              ? isEn
                                ? 'Your microphone stream returned silence or empty audio (common in embedded iframes or with the wrong input device). Check your mic input, try recording again, or type below.'
                                : 'O fluxo do microfone devolveu silêncio ou áudio vazio (comum em iframes ou com o dispositivo de entrada errado). Verifique o microfone, tente gravar novamente ou escreva abaixo.'
                              : isEn
                              ? 'No speech detected. Speak clearly for at least 3 words and try again.'
                              : 'Sem fala detetada. Fale claramente pelo menos 3 palavras e tente novamente.'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<RotateCcw size={14} />}
                            onClick={handleTryAgain}
                          >
                            {isEn ? 'Try again' : 'Tentar novamente'}
                          </Button>
                          {mediaRecorderSupported && captureMode !== 'recorder' && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              icon={<Mic size={14} />}
                              onClick={handleRecordAudioFallback}
                            >
                              {isEn ? 'Record audio instead' : 'Gravar áudio em alternativa'}
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Mic Permission / Capture Error Banner */}
                    {captureError && (
                      <div className="w-full p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-left space-y-2.5">
                        <div className="flex items-start gap-2 text-rose-700 dark:text-rose-300 text-xs font-medium leading-relaxed">
                          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                          <span className="break-words min-w-0">{captureError}</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<RotateCcw size={14} />}
                            onClick={handleTryAgain}
                          >
                            {isEn ? 'Try again' : 'Tentar novamente'}
                          </Button>
                          {mediaRecorderSupported && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              icon={<Mic size={14} />}
                              onClick={handleRecordAudioFallback}
                            >
                              {isEn ? 'Record audio instead' : 'Gravar áudio em alternativa'}
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Visible "Type instead" link in every case + optional text input */}
                    <div className="w-full pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (isListeningRef.current) {
                            cleanupCapture();
                            setStatus('idle');
                          }
                          setShowTextFallback((v) => !v);
                        }}
                        className="text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-1.5"
                      >
                        <Keyboard size={13} />
                        <span>{isEn ? 'Type instead' : 'Escrever em alternativa'}</span>
                      </button>

                      {showTextFallback && (
                        <form onSubmit={handleTextSubmit} className="mt-3 space-y-2 text-left">
                          <textarea
                            ref={textTextareaRef}
                            value={typedText}
                            onChange={(e) => setTypedText(e.target.value)}
                            rows={3}
                            placeholder={
                              isEn
                                ? 'Type your delay instruction (e.g. "I will be 15 minutes late due to traffic")'
                                : 'Escreva a sua instrução (ex.: "Avisa o cliente que vou chegar 15 minutos atrasado por trânsito")'
                            }
                            className="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-[#0F172A] dark:text-white placeholder:text-slate-400 outline-none focus:border-[#29B6F6]"
                          />
                          <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            icon={<Sparkles size={14} />}
                            className="w-full"
                          >
                            {isEn ? 'Analyze Instruction' : 'Analisar Instrução'}
                          </Button>
                        </form>
                      )}
                    </div>
                  </>
                ) : (
                  /* ANALYZING STATE */
                  <div className="flex flex-col items-center justify-center py-10 space-y-4">
                    <div className="relative w-24 h-24 flex items-center justify-center">
                      <RefreshCw size={40} className="text-[#29B6F6] animate-spin" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="font-headline font-bold text-lg text-[#0F172A] dark:text-[#F8FAFC]">
                        {isEn
                          ? 'Interpreting speech with Gemini AI...'
                          : 'A interpretar comando com IA...'}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                        {isEn
                          ? 'Extracting spoken delay, reason, target recipients and drafting PT-PT notice.'
                          : 'A extrair atraso falado, motivo, destinatários e a redigir aviso em PT-PT.'}
                      </p>
                    </div>
                    {transcript && (
                      <div className="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs italic text-slate-600 dark:text-slate-300">
                        &ldquo;{transcript}&rdquo;
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* STEP 2: REVIEW & CONFIRM (configure) */}
            {step === 'configure' && (
              <>
                {localFallbackNotice && (
                  <div className="p-3 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-xs text-sky-800 dark:text-sky-200 flex items-start gap-2">
                    <Sparkles size={15} className="shrink-0 mt-0.5 text-[#0284C7] dark:text-[#38BDF8]" />
                    <span className="break-words min-w-0">{localFallbackNotice}</span>
                  </div>
                )}

                {/* Clarification or Unknown Intent Warning + Try Again */}
                {(voiceIntent === 'unknown' || Boolean(clarification)) && (
                  <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2.5">
                    <div className="flex items-start gap-2.5 text-amber-800 dark:text-amber-200 text-xs">
                      <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                      <div className="space-y-1 min-w-0 flex-1">
                        <span className="font-mono-telemetry font-bold uppercase text-[10px] block">
                          {isEn ? 'CLARIFICATION NEEDED' : 'ESCLARECIMENTO NECESSÁRIO'}
                        </span>
                        <p className="leading-snug break-words">
                          {clarification ||
                            (isEn
                              ? 'Could not detect a clear delay notice. Please try again.'
                              : 'Não foi possível detetar um aviso de atraso claro. Tente novamente.')}
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={<RotateCcw size={14} />}
                      onClick={handleTryAgain}
                    >
                      {isEn ? 'Try again' : 'Tentar novamente'}
                    </Button>
                  </div>
                )}

                {/* Interpreted Metrics Grid: Delay, Reason, Arrival, Confidence */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-mono-telemetry">
                  <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                    <span className="text-[9px] text-slate-400 uppercase block">
                      {isEn ? 'Delay' : 'Atraso'}
                    </span>
                    <span
                      className={`font-bold text-sm block mt-0.5 ${
                        delayMinutes && delayMinutes > 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {delayMinutes && delayMinutes > 0 ? `+${delayMinutes} min` : '—'}
                    </span>
                  </div>

                  <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                    <span className="text-[9px] text-slate-400 uppercase block">
                      {isEn ? 'New ETA' : 'Chegada'}
                    </span>
                    <span className="font-bold text-sm text-[#0284C7] dark:text-[#38BDF8] block mt-0.5">
                      {computedArrivalStr}
                    </span>
                  </div>

                  <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                    <span className="text-[9px] text-slate-400 uppercase block">
                      {isEn ? 'Reason' : 'Motivo'}
                    </span>
                    <span className="font-bold text-xs text-[#0F172A] dark:text-white block mt-0.5 truncate">
                      {reason || (isEn ? 'None' : 'Não indicado')}
                    </span>
                  </div>

                  <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                    <span className="text-[9px] text-slate-400 uppercase block">
                      {isEn ? 'Confidence' : 'Confiança'}
                    </span>
                    <span className="font-bold text-sm text-emerald-600 dark:text-emerald-400 block mt-0.5">
                      {Math.round(confidence * 100)}%
                    </span>
                  </div>
                </div>

                {/* Editable Transcript */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono-telemetry uppercase tracking-wider font-bold text-slate-600 dark:text-slate-300">
                      {isEn ? 'Captured Transcript' : 'Transcrição Captada'}
                    </span>
                    <button
                      type="button"
                      onClick={handleTryAgain}
                      className="text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-1"
                    >
                      <RotateCcw size={11} />
                      <span>{isEn ? 'Record again' : 'Gravar de novo'}</span>
                    </button>
                  </div>
                  <textarea
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    rows={2}
                    aria-label={isEn ? 'Editable transcript' : 'Transcrição editável'}
                    className="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-[#0F172A] dark:text-slate-200 outline-none focus:border-[#29B6F6]"
                  />
                </div>

                {/* Error Banner */}
                {(sendError || connectError) && (
                  <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <span className="break-words min-w-0 font-medium">
                      {sendError || connectError}
                    </span>
                  </div>
                )}

                {/* Gmail Account Authorization Card */}
                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-telemetry text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                      <Mail size={13} className="text-[#FF6B57]" />
                      {isEn ? 'Sender Gmail Account' : 'Conta Gmail de Envio'}
                    </span>
                    {hasGmailToken && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-mono-telemetry text-[10px] font-bold">
                        {gmailConnectedEmail || 'Google Ligado'}
                      </span>
                    )}
                  </div>

                  {!hasGmailToken && (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug">
                        {isEn
                          ? 'Sign in with Google to send this notice from your own Gmail account.'
                          : 'Inicie sessão com o Google para enviar este aviso pela sua própria conta Gmail.'}
                      </p>
                      <GoogleSignInButton
                        onClick={() => {
                          void handleConnectGoogle();
                        }}
                        disabled={isConnectingGmail}
                        label={
                          isConnectingGmail
                            ? isEn
                              ? 'Connecting...'
                              : 'A ligar...'
                            : isEn
                            ? 'Sign in with Google'
                            : 'Iniciar sessão com o Google'
                        }
                      />
                    </div>
                  )}
                </div>

                {/* Recipient Selection + Quick Add */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-mono-telemetry uppercase tracking-wider font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                      <Users size={13} className="text-[#0284C7]" />
                      <span>
                        {isEn
                          ? `Selected Recipients (${chosenRecipients.length}/${validRecipients.length})`
                          : `Destinatários Selecionados (${chosenRecipients.length}/${validRecipients.length})`}
                      </span>
                    </span>
                    {validRecipients.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedRecipientEmails(validRecipients.map((r) => r.email))
                        }
                        className="text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline"
                      >
                        {isEn ? 'Select all' : 'Selecionar todos'}
                      </button>
                    )}
                  </div>

                  {validRecipients.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {validRecipients.map((r) => {
                        const checked = selectedRecipientEmails.some(
                          (e) => e.toLowerCase() === r.email.toLowerCase()
                        );
                        return (
                          <button
                            key={r.email}
                            type="button"
                            onClick={() => toggleRecipientSelection(r.email)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-mono-telemetry border transition-all inline-flex items-center gap-1.5 ${
                              checked
                                ? 'bg-sky-50 dark:bg-sky-950/60 border-[#29B6F6] text-[#0284C7] dark:text-[#38BDF8] font-bold'
                                : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            <span>{r.nickname || r.name}</span>
                            <span className="opacity-70">({r.email})</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {onUpdateAttendees && !isTempTrip && (
                    <RecipientManager
                      recipients={targetTrip.attendees}
                      onChange={(next) => onUpdateAttendees(targetTrip.id, next)}
                      language={language}
                      compact
                    />
                  )}
                </div>

                {/* Editable PT-PT Subject and Body */}
                <div className="space-y-2">
                  <span className="text-xs font-mono-telemetry uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Sparkles size={12} className="text-[#29B6F6] shrink-0" />
                    <span>
                      {isEn
                        ? 'Email Draft (European Portuguese)'
                        : 'Rascunho do Email (Português Europeu)'}
                    </span>
                  </span>

                  <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-body space-y-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="text"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      aria-label={isEn ? 'Email subject' : 'Assunto do email'}
                      className="w-full font-semibold text-slate-900 dark:text-white pb-1.5 border-b border-slate-100 dark:border-slate-800 bg-transparent outline-none"
                    />
                    <textarea
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      rows={5}
                      aria-label={isEn ? 'Email body' : 'Corpo do email'}
                      className="w-full bg-transparent resize-none outline-none font-body text-xs leading-relaxed"
                    />
                  </div>
                </div>

                {/* Explicit Auto-Warning Toggle (defaults to false) */}
                <label className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 cursor-pointer">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <span className="font-headline font-bold text-xs text-[#0F172A] dark:text-white block">
                      {isEn
                        ? 'Enable future automatic Gmail "Aviso IA" updates (≥ 10 min)'
                        : 'Ativar atualizações automáticas do Aviso IA se o atraso crescer ≥ 10 min'}
                    </span>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                      {isEn
                        ? 'Off by default. When enabled, sends updates automatically only if delay increases by 10 minutes or more.'
                        : 'Desativado por defeito. Quando ativo, envia atualização automática apenas se o atraso crescer 10 minutos ou mais.'}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoArm}
                    onChange={(e) => setAutoArm(e.target.checked)}
                    className="w-5 h-5 accent-[#FF6B57] rounded shrink-0 mt-0.5"
                  />
                </label>

                {/* Review Actions */}
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    className="flex-1 min-w-[110px]"
                    onClick={handleTryAgain}
                    disabled={isSending}
                  >
                    {isEn ? 'Try again' : 'Tentar novamente'}
                  </Button>

                  <Button
                    type="button"
                    variant="urgent"
                    className="flex-1 min-w-[160px]"
                    isLoading={isSending}
                    disabled={!canConfirmAndSend}
                    icon={
                      isSending ? (
                        <RefreshCw size={15} className="animate-spin" />
                      ) : (
                        <Send size={15} />
                      )
                    }
                    onClick={() => {
                      void handleConfirmSend();
                    }}
                  >
                    {isEn ? 'Confirm & Send' : 'Confirmar e Enviar'}
                  </Button>
                </div>
              </>
            )}

            {/* STEP 3: SENT CONFIRMATION (shown ONLY after Gmail returns success) */}
            {step === 'sent' && sentResult && (
              <div className="flex flex-col items-center justify-center py-8 text-center space-y-3">
                <motion.div
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 350, damping: 20 }}
                  className="w-20 h-20 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-600 flex items-center justify-center shadow-lg shadow-emerald-500/20"
                >
                  <CheckCircle2 size={44} />
                </motion.div>

                <h3 className="font-headline font-bold text-2xl text-[#0F172A] dark:text-[#F8FAFC]">
                  Email enviado às {sentResult.sentAt}
                </h3>

                <p className="text-sm text-slate-600 dark:text-slate-300 max-w-sm">
                  {isEn
                    ? `Delivered via your Gmail to ${sentResult.recipientCount} recipient(s) notifying a +${sentResult.delayMin} min delay (ETA ${computedArrivalStr}).`
                    : `Entregue através do seu Gmail para ${sentResult.recipientCount} destinatário${
                        sentResult.recipientCount === 1 ? '' : 's'
                      }, a informar atraso de +${sentResult.delayMin} minutos (ETA às ${computedArrivalStr}).`}
                </p>

                <div className="pt-2 w-full max-w-xs">
                  <Button
                    type="button"
                    variant="primary"
                    className="w-full"
                    onClick={handleCloseModal}
                  >
                    {isEn ? 'Done' : 'Concluir'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
