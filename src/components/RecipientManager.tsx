import React, { useState } from 'react';
import { AppLanguage, TripAttendee } from '../types';
import { FloatingInput, Button } from './UIComponents';
import { Mail, Tag, Plus, Trash2, Search, User } from 'lucide-react';

interface RecipientManagerProps {
  recipients: TripAttendee[];
  onChange: (next: TripAttendee[]) => void;
  language?: AppLanguage;
  compact?: boolean;
}

export const RecipientManager: React.FC<RecipientManagerProps> = ({
  recipients,
  onChange,
  language = 'pt',
  compact = false,
}) => {
  const isEn = language === 'en';
  const [emailInput, setEmailInput] = useState('');
  const [nicknameInput, setNicknameInput] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleAdd = () => {
    const cleanEmail = emailInput.trim();
    const cleanNickname = nicknameInput.trim();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError(
        isEn ? 'Enter a valid email address.' : 'Introduza um endereço de e-mail válido.'
      );
      return;
    }

    if (recipients.some((r) => r.email.trim().toLowerCase() === cleanEmail.toLowerCase())) {
      setError(
        isEn ? 'This recipient email is already added.' : 'Este e-mail já foi adicionado.'
      );
      return;
    }

    if (recipients.length >= 20) {
      setError(isEn ? 'Maximum of 20 recipients per meeting.' : 'Máximo de 20 destinatários por reunião.');
      return;
    }

    const fallbackName = cleanNickname || cleanEmail.split('@')[0];
    const newRecipient: TripAttendee = {
      name: fallbackName,
      nickname: cleanNickname || undefined,
      role: isEn ? 'Recipient' : 'Destinatário',
      email: cleanEmail,
    };

    onChange([...recipients, newRecipient]);
    setEmailInput('');
    setNicknameInput('');
    setError(null);
  };

  const handleRemove = (emailToRemove: string) => {
    onChange(
      recipients.filter(
        (r) => r.email.trim().toLowerCase() !== emailToRemove.trim().toLowerCase()
      )
    );
  };

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visibleRecipients = normalizedFilter
    ? recipients.filter(
        (r) =>
          (r.nickname || '').toLowerCase().includes(normalizedFilter) ||
          r.name.toLowerCase().includes(normalizedFilter) ||
          r.email.toLowerCase().includes(normalizedFilter)
      )
    : recipients;

  return (
    <div className="space-y-3">
      {/* Add Recipient Form */}
      <div className={`p-3 rounded-2xl bg-slate-50/90 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2.5`}>
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="font-mono-telemetry text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
            {isEn ? 'Add Warning Recipient' : 'Adicionar Destinatário de Aviso'}
          </span>
          <span className="font-mono-telemetry text-[10px] text-slate-400">
            {recipients.length}/20
          </span>
        </div>

        <div className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-2'} gap-2`}>
          <FloatingInput
            label={isEn ? 'Nickname (for easy finding)' : 'Alcunha (para encontrar fácil)'}
            placeholder={isEn ? 'e.g. Pedro Finance' : 'ex: Pedro Finanças'}
            value={nicknameInput}
            onChange={(e) => {
              setNicknameInput(e.target.value);
              if (error) setError(null);
            }}
            icon={<Tag size={15} />}
          />

          <FloatingInput
            label={isEn ? 'Recipient Email' : 'E-mail do Destinatário'}
            placeholder="nome@empresa.pt"
            type="email"
            value={emailInput}
            onChange={(e) => {
              setEmailInput(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAdd();
              }
            }}
            icon={<Mail size={15} />}
          />
        </div>

        {error && (
          <p className="text-xs text-rose-500 font-medium pl-1">{error}</p>
        )}

        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Plus size={14} />}
          onClick={handleAdd}
          className="w-full"
        >
          {isEn ? 'Add Recipient' : 'Adicionar Destinatário'}
        </Button>
      </div>

      {/* Quick Filter by Nickname or Email when 2+ recipients */}
      {recipients.length >= 2 && (
        <div className="relative">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
          />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder={
              isEn
                ? 'Find recipient by nickname or email...'
                : 'Procurar destinatário por alcunha ou e-mail...'
            }
            className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-[#131D2E] border border-[#E1E6F0] dark:border-[#2A374A] text-xs font-body text-[#0F172A] dark:text-white placeholder:text-slate-400 outline-none focus:border-[#29B6F6]"
          />
        </div>
      )}

      {/* Recipients List */}
      {visibleRecipients.length > 0 ? (
        <div className="space-y-1.5">
          {visibleRecipients.map((item) => {
            const displayLabel = item.nickname || item.name || item.email.split('@')[0];
            return (
              <div
                key={item.email}
                className="p-2.5 rounded-xl bg-white dark:bg-[#131D2E] border border-[#E1E6F0] dark:border-[#2A374A] flex items-center justify-between gap-2 min-w-0"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="w-8 h-8 rounded-full bg-[#E1F5FE] dark:bg-[#003852] text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center font-bold text-xs shrink-0">
                    {displayLabel ? displayLabel.charAt(0).toUpperCase() : <User size={14} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="font-headline font-bold text-xs text-[#0F172A] dark:text-white truncate max-w-full">
                        {displayLabel}
                      </span>
                      {item.nickname && (
                        <span className="px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 text-[#0284C7] dark:text-[#38BDF8] font-mono-telemetry text-[9px] font-semibold shrink-0">
                          {item.nickname}
                        </span>
                      )}
                    </div>
                    <span className="font-mono-telemetry text-[11px] text-slate-500 dark:text-slate-400 block break-all leading-snug">
                      {item.email}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleRemove(item.email)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors shrink-0"
                  aria-label={isEn ? 'Remove recipient' : 'Remover destinatário'}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[11px] text-slate-400 font-mono-telemetry text-center py-1">
          {recipients.length === 0
            ? isEn
              ? 'No recipients added yet.'
              : 'Nenhum destinatário adicionado ainda.'
            : isEn
            ? 'No recipient matches that nickname or email.'
            : 'Nenhum destinatário corresponde a essa alcunha ou e-mail.'}
        </p>
      )}
    </div>
  );
};
