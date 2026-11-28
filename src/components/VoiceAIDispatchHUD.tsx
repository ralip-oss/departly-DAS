import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Mail,
  X,
  Send,
  AlertTriangle,
  Clock,
  Sparkles,
  CheckCircle2,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { TripEvent, TripAttendee, AppLanguage } from '../types';
import { Button } from './UIComponents';
import { RecipientManager } from './RecipientManager';
import { GoogleSignInButton } from './GoogleSignInButton';
import { computeTripLiveEta } from '../utils/etaCalculator';
import {
  buildPortugueseLateEmail,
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
  }) => Promise<{ sentAt: string; delayMin: number; recipientCount: number }>;
  onDispatchSuccess?: (tripId: string, delayMin: number, message: string) => void;
}

export const VoiceAIDispatchHUD: React.FC<VoiceAIDispatchHUDProps> = ({
  isOpen,
  onClose,
  targetTrip,
  currentTime = new Date(),
  senderName = '',
  language = 'pt',
  gmailConnectedEmail = null,
  onConnectGmail,
  onUpdateAttendees,
  onToggleAutoAiWarning,
  onConfirmSendNow,
}) => {
  const isEn = language === 'en';
  const isTempTrip = targetTrip.id === 'temp-trip';

  const { etaStr, delayMin, isLateByEta } = computeTripLiveEta(targetTrip, currentTime);
  const validRecipients = extractValidRecipients(targetTrip.attendees);
  const sendCheck = canSendLateWarningForTrip(targetTrip, delayMin);
  const hasGmailToken = Boolean(getGmailAccessToken() || gmailConnectedEmail);

  const [step, setStep] = useState<'configure' | 'sent'>('configure');
  const [autoArm, setAutoArm] = useState<boolean>(Boolean(targetTrip.autoAiWarningEnabled ?? true));
  const [hasManualEdit, setHasManualEdit] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [isConnectingGmail, setIsConnectingGmail] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{
    sentAt: string;
    delayMin: number;
    recipientCount: number;
  } | null>(null);

  // Reset modal state on open or trip change
  useEffect(() => {
    if (!isOpen || !targetTrip) return;
    setStep('configure');
    setAutoArm(targetTrip.autoAiWarningEnabled ?? true);
    setHasManualEdit(false);
    setConnectError(null);
    setSendError(targetTrip.lastEmailError || null);
    setSentResult(null);

    const previewDelay = delayMin > 0 ? delayMin : 10;
    const draft = buildPortugueseLateEmail({
      trip: targetTrip,
      etaStr,
      delayMin: previewDelay,
      senderName,
      isUpdate: targetTrip.lastNotifiedDelayMin !== undefined,
    });
    setSubject(draft.subject);
    setBody(draft.body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetTrip.id]);

  // Keep preview text fresh with live ETA / attendees unless manually edited
  useEffect(() => {
    if (!isOpen || hasManualEdit) return;
    const previewDelay = delayMin > 0 ? delayMin : 10;
    const draft = buildPortugueseLateEmail({
      trip: targetTrip,
      etaStr,
      delayMin: previewDelay,
      senderName,
      isUpdate: targetTrip.lastNotifiedDelayMin !== undefined,
    });
    setSubject(draft.subject);
    setBody(draft.body);
  }, [isOpen, hasManualEdit, etaStr, delayMin, senderName, targetTrip]);

  if (!isOpen) return null;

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

  const handleConfirmSubmit = async () => {
    setSendError(null);

    if (isTempTrip) {
      setSendError(
        isEn
          ? 'Create a trip first to configure and send Gmail warnings.'
          : 'Crie primeiro um trajeto para configurar e enviar avisos pelo Gmail.'
      );
      return;
    }

    if (validRecipients.length === 0) {
      setSendError(
        isEn
          ? 'Add at least one valid recipient email before confirming.'
          : 'Adicione pelo menos um endereço de e-mail válido nos destinatários.'
      );
      return;
    }

    // If user enabled auto-arm and either ETA hasn't passed or send rule blocks duplicate (<10m delta)
    if (!isLateByEta || !sendCheck.allowed) {
      if (onToggleAutoAiWarning) {
        onToggleAutoAiWarning(targetTrip.id, autoArm);
      }
      if (autoArm && !hasGmailToken) {
        setSendError(
          isEn
            ? 'Auto-warning saved, but please Sign in with Google so Gmail can send automatically.'
            : 'Aviso IA guardado, mas inicie sessão com o Google para permitir o envio automático pelo Gmail.'
        );
        return;
      }
      onClose();
      return;
    }

    // ETA is past meeting time and sending is allowed by 1x / >=10m rule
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
      });
      setSentResult(res);
      setStep('sent');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSendError(msg || 'Falha ao enviar email pelo Gmail.');
    } finally {
      setIsSending(false);
    }
  };

  const displaySentTime = sentResult?.sentAt || targetTrip.lastEmailSentAt;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 overflow-hidden">
        {/* Darkened backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-[#070D18]/85 backdrop-blur-md"
          onClick={() => !isSending && onClose()}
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
                <Mail size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <span className="font-mono-telemetry text-[11px] sm:text-xs font-bold text-slate-800 dark:text-slate-200 tracking-wider uppercase block truncate">
                  {isEn ? 'AVISO IA // GMAIL LATE DISPATCH' : 'AVISO IA // ENVIO AUTOMÁTICO GMAIL'}
                </span>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono-telemetry truncate">
                  {targetTrip.title} · {targetTrip.scheduledTime}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              disabled={isSending}
              className="min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-white transition-colors"
              aria-label="Fechar"
            >
              <X size={20} />
            </button>
          </div>

          {/* Body Content */}
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 flex flex-col gap-4">
            {step === 'configure' && (
              <>
                {/* Live ETA vs Meeting Time Banner */}
                <div
                  className={`p-3.5 rounded-2xl border flex flex-wrap items-start sm:items-center justify-between gap-2.5 ${
                    isLateByEta
                      ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
                      : 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/60'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        isLateByEta
                          ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-600'
                          : 'bg-sky-100 dark:bg-sky-900/60 text-[#0284C7] dark:text-[#38BDF8]'
                      }`}
                    >
                      {isLateByEta ? <AlertTriangle size={20} /> : <Clock size={20} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <span
                        className={`font-mono-telemetry text-xs font-bold block break-words ${
                          isLateByEta
                            ? 'text-rose-700 dark:text-rose-400'
                            : 'text-[#0284C7] dark:text-[#38BDF8]'
                        }`}
                      >
                        {isLateByEta
                          ? isEn
                            ? `ESTIMATED DELAY: +${delayMin} MINUTES`
                            : `ATRASO PREVISTO: +${delayMin} MINUTOS`
                          : isEn
                          ? 'CURRENTLY ON TIME (ETA ≤ MEETING)'
                          : 'DENTRO DO HORÁRIO (ETA ≤ REUNIÃO)'}
                      </span>
                      <span className="text-[11px] text-slate-600 dark:text-slate-300 break-words">
                        {isEn
                          ? `Predicted arrival (ETA): ${etaStr} · Original time: ${targetTrip.scheduledTime}`
                          : `Nova chegada (ETA): ${etaStr} · Hora original: ${targetTrip.scheduledTime}`}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Sent Status Banner (if already sent previously for this trip) */}
                {displaySentTime && (
                  <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-mono-telemetry text-emerald-700 dark:text-emerald-300 space-y-1">
                    <div className="flex items-center gap-2 font-bold">
                      <CheckCircle2 size={15} className="shrink-0" />
                      <span>Email enviado às {displaySentTime}</span>
                      {targetTrip.lastNotifiedDelayMin !== undefined && (
                        <span>(+{targetTrip.lastNotifiedDelayMin} min)</span>
                      )}
                    </div>
                    {!sendCheck.allowed && isLateByEta && sendCheck.reason && (
                      <p className="text-[11px] opacity-90 font-sans leading-snug">
                        {sendCheck.reason}
                      </p>
                    )}
                  </div>
                )}

                {/* Error Banner if sending or connection failed */}
                {(sendError || connectError) && (
                  <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <span className="break-words min-w-0 font-medium">
                      {sendError || connectError}
                    </span>
                  </div>
                )}

                {/* Gmail Account Authorization Card */}
                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-telemetry text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                      {isEn ? 'Sender Gmail Account' : 'Conta Gmail de Envio'}
                    </span>
                    {hasGmailToken && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-mono-telemetry text-[10px] font-bold">
                        {gmailConnectedEmail || 'Google Ligado'}
                      </span>
                    )}
                  </div>

                  {!hasGmailToken ? (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug">
                        {isEn
                          ? 'Sign in with Google so emails are sent from your own Gmail account. Access tokens are never stored in browser storage.'
                          : 'Inicie sessão com o Google para enviar avisos pela sua própria conta Gmail. O token de acesso fica apenas em memória.'}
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
                  ) : (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <ShieldCheck size={14} className="text-emerald-500 shrink-0" />
                      <span>
                        {isEn
                          ? 'Ready to send directly via your Gmail (token kept strictly in memory).'
                          : 'Pronto para enviar diretamente pelo seu Gmail (token apenas em memória).'}
                      </span>
                    </p>
                  )}
                </div>

                {/* Multi-Recipient Emails & Nicknames */}
                <div className="space-y-1.5">
                  <span className="text-xs font-mono-telemetry uppercase tracking-wider font-bold text-slate-600 dark:text-slate-300 block">
                    {isEn
                      ? `Warning Recipients (${validRecipients.length} valid)`
                      : `Destinatários do Aviso (${validRecipients.length} válido${validRecipients.length === 1 ? '' : 's'})`}
                  </span>
                  {onUpdateAttendees && !isTempTrip ? (
                    <RecipientManager
                      recipients={targetTrip.attendees}
                      onChange={(next) => onUpdateAttendees(targetTrip.id, next)}
                      language={language}
                      compact
                    />
                  ) : (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                      {targetTrip.attendees.map((a) => a.email).filter(Boolean).join(', ') ||
                        (isEn ? 'No recipients configured.' : 'Sem destinatários configurados.')}
                    </div>
                  )}
                </div>

                {/* European Portuguese Email Draft Preview */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-mono-telemetry uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5 min-w-0">
                      <Sparkles size={12} className="text-[#29B6F6] shrink-0" />
                      <span className="break-words">
                        {isEn
                          ? 'Email Preview (European Portuguese)'
                          : 'Pré-visualização do Email (PT-PT)'}
                      </span>
                    </span>
                    {hasManualEdit && (
                      <button
                        type="button"
                        onClick={() => setHasManualEdit(false)}
                        className="text-[11px] text-[#0284C7] dark:text-[#38BDF8] hover:underline shrink-0 whitespace-nowrap"
                      >
                        {isEn ? 'Reset to live ETA' : 'Repor com ETA atual'}
                      </button>
                    )}
                  </div>

                  <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-body space-y-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="text"
                      value={subject}
                      onChange={(e) => {
                        setHasManualEdit(true);
                        setSubject(e.target.value);
                      }}
                      aria-label="Assunto do email"
                      className="w-full font-semibold text-slate-900 dark:text-white pb-1.5 border-b border-slate-100 dark:border-slate-800 bg-transparent outline-none"
                    />
                    <textarea
                      value={body}
                      onChange={(e) => {
                        setHasManualEdit(true);
                        setBody(e.target.value);
                      }}
                      rows={6}
                      aria-label="Corpo do email"
                      className="w-full bg-transparent resize-none outline-none font-body text-xs leading-relaxed"
                    />
                  </div>
                </div>

                {/* Auto-Warning Rule Toggle Card */}
                <label className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 cursor-pointer">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <span className="font-headline font-bold text-xs text-[#0F172A] dark:text-white block">
                      {isEn
                        ? 'Enable automatic Gmail "Aviso IA" for this meeting'
                        : 'Ativar Aviso IA automático por Gmail nesta reunião'}
                    </span>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                      {isEn
                        ? 'Automatically sends to every recipient when ETA passes meeting time. Sends once per trip; updates only if delay increases by 10 minutes or more.'
                        : 'Envia automaticamente para todos os destinatários quando o ETA passar a hora da reunião. Envia 1 vez por viagem e só atualiza se o atraso aumentar 10 minutos ou mais.'}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoArm}
                    onChange={(e) => setAutoArm(e.target.checked)}
                    className="w-5 h-5 accent-[#FF6B57] rounded shrink-0 mt-0.5"
                  />
                </label>

                {/* Explicit Confirmation Actions */}
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    className="flex-1 min-w-[120px]"
                    onClick={onClose}
                    disabled={isSending}
                  >
                    {isEn ? 'Cancel' : 'Cancelar'}
                  </Button>

                  <Button
                    type="button"
                    variant={isLateByEta && sendCheck.allowed ? 'urgent' : 'primary'}
                    className="flex-1 min-w-[160px]"
                    isLoading={isSending}
                    icon={
                      isSending ? (
                        <RefreshCw size={15} className="animate-spin" />
                      ) : (
                        <Send size={15} />
                      )
                    }
                    onClick={() => {
                      void handleConfirmSubmit();
                    }}
                  >
                    {isLateByEta && sendCheck.allowed
                      ? isEn
                        ? 'Confirm & Send Gmail'
                        : 'Confirmar e Enviar Gmail'
                      : isEn
                      ? 'Confirm Auto-Warning'
                      : 'Confirmar Aviso IA'}
                  </Button>
                </div>
              </>
            )}

            {/* Sent Confirmation Screen */}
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
                    ? `Sent via your Gmail to ${sentResult.recipientCount} recipient(s) notifying a +${sentResult.delayMin} min delay (ETA ${etaStr}).`
                    : `Enviado através do seu Gmail para ${sentResult.recipientCount} destinatário${
                        sentResult.recipientCount === 1 ? '' : 's'
                      }, a informar atraso de +${sentResult.delayMin} minutos (ETA às ${etaStr}).`}
                </p>

                <div className="pt-2 w-full max-w-xs">
                  <Button
                    type="button"
                    variant="primary"
                    className="w-full"
                    onClick={onClose}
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
