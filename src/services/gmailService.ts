import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import { auth } from '../firebase';
import { TripAttendee, TripEvent } from '../types';

export const GMAIL_SCOPES = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
];

const googleProvider = new GoogleAuthProvider();
GMAIL_SCOPES.forEach((scope) => googleProvider.addScope(scope));
googleProvider.setCustomParameters({
  prompt: 'consent select_account',
});

// STRICT IN-MEMORY ONLY: Never persist access token in localStorage, sessionStorage, cookies, or Firestore.
let cachedAccessToken: string | null = null;
let connectedGmailEmail: string | null = null;
let isSigningIn = false;

export const initGmailAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        connectedGmailEmail = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      connectedGmailEmail = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const connectGmailWithGoogle = async (): Promise<{
  user: User;
  accessToken: string;
  gmailAddress: string;
}> => {
  isSigningIn = true;
  try {
    let result;
    const currentUser = auth.currentUser;
    const alreadyHasGoogle = currentUser?.providerData.some(
      (p) => p.providerId === 'google.com'
    );

    if (currentUser && !alreadyHasGoogle) {
      try {
        result = await linkWithPopup(currentUser, googleProvider);
      } catch (linkErr: any) {
        const code = String(linkErr?.code || linkErr?.message || '');
        if (
          code.includes('auth/credential-already-in-use') ||
          code.includes('auth/provider-already-linked') ||
          code.includes('auth/email-already-in-use')
        ) {
          result = await signInWithPopup(auth, googleProvider);
        } else {
          throw linkErr;
        }
      }
    } else {
      result = await signInWithPopup(auth, googleProvider);
    }

    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Não foi possível obter o token de acesso do Google.');
    }

    cachedAccessToken = credential.accessToken;

    let gmailAddress =
      result.user.email ||
      result.user.providerData.find((p) => p.providerId === 'google.com')?.email ||
      '';

    if (!gmailAddress) {
      try {
        const profileRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
          headers: { Authorization: `Bearer ${cachedAccessToken}` },
        });
        if (profileRes.ok) {
          const profileJson = await profileRes.json();
          if (profileJson?.emailAddress) {
            gmailAddress = profileJson.emailAddress;
          }
        }
      } catch {
        // Non-fatal fallback
      }
    }

    connectedGmailEmail = gmailAddress || 'Conta Google';
    return {
      user: result.user,
      accessToken: cachedAccessToken,
      gmailAddress: connectedGmailEmail,
    };
  } finally {
    isSigningIn = false;
  }
};

export const getGmailAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const getConnectedGmailEmail = (): string | null => {
  return connectedGmailEmail;
};

export const clearGmailAccessToken = (): void => {
  cachedAccessToken = null;
  connectedGmailEmail = null;
};

export function extractValidRecipients(attendees: TripAttendee[]): TripAttendee[] {
  const seen = new Set<string>();
  const valid: TripAttendee[] = [];
  for (const a of attendees || []) {
    const cleanEmail = (a.email || '').trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) continue;
    const key = cleanEmail.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push({
      ...a,
      email: cleanEmail,
    });
  }
  return valid;
}

export function canSendLateWarningForTrip(
  trip: TripEvent,
  delayMin: number,
  voiceDelayMin?: number
): { allowed: boolean; reason?: string } {
  const effectiveDelay = voiceDelayMin !== undefined ? voiceDelayMin : delayMin;

  if (effectiveDelay <= 0) {
    return {
      allowed: false,
      reason: 'A previsão de chegada (ETA) ainda não ultrapassou a hora da reunião.',
    };
  }

  if (trip.lastNotifiedDelayMin !== undefined) {
    const delta = effectiveDelay - trip.lastNotifiedDelayMin;
    if (delta < 10) {
      return {
        allowed: false,
        reason: `Aviso já enviado para +${trip.lastNotifiedDelayMin} min${
          trip.lastEmailSentAt ? ` às ${trip.lastEmailSentAt}` : ''
        }. Só é enviado novo email se o atraso aumentar 10 minutos ou mais.`,
      };
    }
  }

  return { allowed: true };
}

export function buildPortugueseLateEmail(params: {
  trip: TripEvent;
  etaStr: string;
  delayMin: number;
  senderName: string;
  isUpdate?: boolean;
  reason?: string;
  targetRecipients?: TripAttendee[];
}): { subject: string; body: string; recipients: TripAttendee[] } {
  const { trip, etaStr, delayMin, senderName, isUpdate, reason, targetRecipients } = params;
  const recipients = extractValidRecipients(
    targetRecipients && targetRecipients.length > 0 ? targetRecipients : trip.attendees
  );
  const safeSender =
    senderName && senderName !== 'Guest Account' ? senderName : 'Participante da reunião';

  let greeting = 'Exmo(a). Sr(a).';
  if (recipients.length === 1) {
    const label = recipients[0].nickname || recipients[0].name;
    greeting = label ? `Caro(a) ${label}` : 'Caro(a) participante';
  } else if (recipients.length > 1) {
    greeting = 'Caros participantes';
  }

  const subject = isUpdate
    ? `Atualização de atraso — ${trip.title} (${trip.scheduledTime})`
    : `Aviso de atraso — ${trip.title} (${trip.scheduledTime})`;

  const reasonSentence = reason?.trim()
    ? ` devido a ${reason.trim()}`
    : '';

  const body =
    `${greeting},\n\n` +
    `Peço desculpa pelo incómodo, mas devo chegar com atraso à reunião "${trip.title}", originalmente marcada para as ${trip.scheduledTime}${reasonSentence}.\n\n` +
    `A nova hora prevista de chegada (ETA) é às ${etaStr}, o que corresponde a um atraso de ${delayMin} minutos.\n\n` +
    `Obrigado pela compreensão.\n\n` +
    `Com os melhores cumprimentos,\n` +
    `${safeSender}`;

  return { subject, body, recipients };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function encodeBase64Url(text: string): string {
  return encodeUtf8Base64(text)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function encodeRfc2047Word(text: string): string {
  return `=?UTF-8?B?${encodeUtf8Base64(text)}?=`;
}

export async function sendGmailLateWarning(params: {
  trip: TripEvent;
  etaStr: string;
  delayMin: number;
  senderName: string;
  currentTime: Date;
  customSubject?: string;
  customBody?: string;
  voiceDelayMin?: number;
  reason?: string;
  targetRecipients?: TripAttendee[];
}): Promise<{
  sentAt: string;
  delayMin: number;
  recipientCount: number;
  subject: string;
  body: string;
}> {
  const token = getGmailAccessToken();
  if (!token) {
    throw new Error('Sessão Gmail não ligada. Inicie sessão com o Google para enviar emails.');
  }

  const {
    trip,
    etaStr,
    delayMin,
    senderName,
    currentTime,
    customSubject,
    customBody,
    voiceDelayMin,
    reason,
    targetRecipients,
  } = params;

  const effectiveDelay = voiceDelayMin !== undefined ? voiceDelayMin : delayMin;

  const check = canSendLateWarningForTrip(trip, delayMin, voiceDelayMin);
  if (!check.allowed) {
    throw new Error(check.reason || 'Envio ignorado pelas regras de atraso.');
  }

  const isUpdate = trip.lastNotifiedDelayMin !== undefined;
  const draft = buildPortugueseLateEmail({
    trip,
    etaStr,
    delayMin: effectiveDelay,
    senderName,
    isUpdate,
    reason,
    targetRecipients,
  });

  if (draft.recipients.length === 0) {
    throw new Error('Adicione pelo menos um endereço de email válido aos destinatários da reunião.');
  }

  const subject = customSubject?.trim() || draft.subject;
  const body = customBody?.trim() || draft.body;
  const toHeader = draft.recipients.map((r) => r.email).join(', ');
  const bodyBase64 = encodeUtf8Base64(body).match(/.{1,76}/g)?.join('\r\n') || '';

  const mimeMessage = [
    `To: ${toHeader}`,
    `Subject: ${encodeRfc2047Word(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    bodyBase64,
  ].join('\r\n');

  const raw = encodeBase64Url(mimeMessage);

  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (!response.ok) {
    let errorDetail = `Erro Gmail (${response.status})`;
    try {
      const errJson = await response.json();
      if (errJson?.error?.message) {
        errorDetail = errJson.error.message;
      }
    } catch {
      // ignore parse error
    }

    if (response.status === 401 || response.status === 403) {
      clearGmailAccessToken();
      throw new Error(
        `Sessão Gmail expirada ou sem permissão (${response.status}). Volte a iniciar sessão com o Google.`
      );
    }
    throw new Error(errorDetail);
  }

  const sentAt = `${String(currentTime.getHours()).padStart(2, '0')}:${String(
    currentTime.getMinutes()
  ).padStart(2, '0')}`;

  return {
    sentAt,
    delayMin: effectiveDelay,
    recipientCount: draft.recipients.length,
    subject,
    body,
  };
}
