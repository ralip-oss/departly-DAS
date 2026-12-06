import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

type VoiceInterpretIntent = 'notify_delay' | 'cancel' | 'unknown';

interface VoiceInterpretRecipientContext {
  name: string;
  nickname?: string;
}

interface VoiceInterpretTripContext {
  title: string;
  scheduledTime: string;
  liveEtaStr: string;
  liveDelayMin: number;
  recipients: VoiceInterpretRecipientContext[];
  senderName: string;
  voiceTone: 'Empathetic & Professional' | 'Direct & Concise' | 'Executive Formal';
}

interface VoiceInterpretRequest {
  transcript?: string;
  audioBase64?: string;
  mimeType?: string;
  apiKey?: string;
  language: 'pt' | 'en';
  trip: VoiceInterpretTripContext;
}

interface VoiceInterpretResponse {
  transcript: string;
  intent: VoiceInterpretIntent;
  delayMin: number | null;
  reason: string | null;
  targetNicknames: string[];
  confidence: number;
  subject: string;
  body: string;
  clarification: string | null;
}

interface ApiRequest {
  method?: string;
  body?: unknown;
  on?: unknown;
  [Symbol.asyncIterator]?: () => AsyncIterator<Buffer | string>;
}

interface ApiResponse {
  status(code: number): ApiResponse;
  json(body: unknown): unknown;
}

const ALLOWED_AUDIO_MIME_PREFIXES = [
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/aac',
];

const TEXT_MODEL_TIMEOUT_MS = 7500;
const FALLBACK_MODEL_TIMEOUT_MS = 9500;

function sanitizeErrorMessage(raw: string, secretKey?: string): string {
  let out = raw
    .replace(/AIza[0-9A-Za-z_-]+/g, '[REDACTED]')
    .replace(/key=[^&\s]+/gi, 'key=[REDACTED]');
  if (secretKey && secretKey.length >= 6) {
    out = out.split(secretKey).join('[REDACTED]');
  }
  return out.slice(0, 240);
}

function isTransientOrTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return (
    msg === 'MODEL_TIMEOUT' ||
    msg === 'EMPTY_MODEL_RESPONSE' ||
    lower.includes('abort') ||
    lower.includes('timeout') ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('500') ||
    lower.includes('internal') ||
    lower.includes('deadline_exceeded')
  );
}

function extractJsonObjectText(rawText: string): string {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    return cleaned;
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

function sanitizeBaseMimeType(rawMime?: string): string {
  if (!rawMime || typeof rawMime !== 'string') return 'audio/webm';
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (ALLOWED_AUDIO_MIME_PREFIXES.includes(base)) {
    return base;
  }
  return 'audio/webm';
}

function stripDataUrlPrefix(rawBase64: string): string {
  const idx = rawBase64.indexOf(',');
  if (rawBase64.startsWith('data:') && idx !== -1) {
    return rawBase64.slice(idx + 1).trim();
  }
  return rawBase64.trim();
}

function computeEtaFromDelay(scheduledTime: string, delayMin: number | null, fallbackEta: string): string {
  if (delayMin === null || delayMin <= 0) return fallbackEta;
  const [h, m] = (scheduledTime || '').split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return fallbackEta;
  const totalMins = (h * 60 + m + delayMin) % 1440;
  const etaH = String(Math.floor(totalMins / 60)).padStart(2, '0');
  const etaM = String(totalMins % 60).padStart(2, '0');
  return `${etaH}:${etaM}`;
}

async function readJsonBody(req: ApiRequest): Promise<Partial<VoiceInterpretRequest>> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body);
        return parsed && typeof parsed === 'object' ? (parsed as Partial<VoiceInterpretRequest>) : {};
      } catch {
        return {};
      }
    }
    if (Buffer.isBuffer(req.body)) {
      try {
        const parsed = JSON.parse(req.body.toString('utf8'));
        return parsed && typeof parsed === 'object' ? (parsed as Partial<VoiceInterpretRequest>) : {};
      } catch {
        return {};
      }
    }
    if (typeof req.body === 'object') {
      return req.body as Partial<VoiceInterpretRequest>;
    }
  }

  if (typeof req[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req as AsyncIterable<Buffer | string>) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > 10 * 1024 * 1024) {
        throw new Error('PAYLOAD_TOO_LARGE');
      }
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Partial<VoiceInterpretRequest>) : {};
    } catch {
      return {};
    }
  }

  return {};
}

export default async function voiceInterpretHandler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  let body: Partial<VoiceInterpretRequest> = {};
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PAYLOAD_TOO_LARGE') {
      res.status(413).json({ error: 'Audio payload exceeds 10 MB limit.' });
      return;
    }
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }

  const language = body.language === 'en' ? 'en' : 'pt';
  const isEn = language === 'en';

  const rawTranscript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
  const rawAudio = typeof body.audioBase64 === 'string' ? stripDataUrlPrefix(body.audioBase64) : '';
  const hasTranscript = rawTranscript.length > 0;
  const hasAudio = rawAudio.length > 0;

  if (!hasTranscript && !hasAudio) {
    res.status(400).json({
      error: isEn
        ? 'Empty voice input. Speak or type an instruction.'
        : 'Entrada de voz vazia. Fale ou escreva uma instrução.',
    });
    return;
  }

  if (hasAudio && !/^[A-Za-z0-9+/=\s]+$/.test(rawAudio)) {
    res.status(400).json({
      error: isEn ? 'Invalid audio encoding.' : 'Formato de áudio inválido.',
    });
    return;
  }

  if (hasAudio && !hasTranscript && rawAudio.length < 512) {
    res.status(400).json({
      error: isEn
        ? 'Audio recording is empty or too short.'
        : 'A gravação de áudio está vazia ou demasiado curta.',
    });
    return;
  }

  const serverApiKey =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.API_KEY?.trim() ||
    process.env.VITE_GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    '';

  let requestApiKey = '';
  if (!serverApiKey && typeof body.apiKey === 'string') {
    const candidateKey = body.apiKey.trim();
    if (candidateKey.length > 0) {
      if (candidateKey.length < 10 || candidateKey.length > 256 || /\s/.test(candidateKey)) {
        res.status(400).json({
          code: 'INVALID_API_KEY',
          error: isEn
            ? 'Invalid fallback Gemini API key format.'
            : 'Formato inválido para a chave de API Gemini alternativa.',
        });
        return;
      }
      requestApiKey = candidateKey;
    }
  }

  const apiKey = serverApiKey || requestApiKey;
  if (!apiKey) {
    res.status(502).json({
      code: 'MISSING_GEMINI_API_KEY',
      error: isEn
        ? 'Gemini API key is not configured. Set GEMINI_API_KEY (or API_KEY / VITE_GEMINI_API_KEY / GOOGLE_API_KEY) on the server.'
        : 'A chave de API Gemini não está configurada. Defina GEMINI_API_KEY (ou API_KEY / VITE_GEMINI_API_KEY / GOOGLE_API_KEY) no servidor.',
    });
    return;
  }

  const trip = body.trip;
  if (!trip || typeof trip !== 'object') {
    res.status(400).json({
      error: isEn ? 'Missing trip context.' : 'Contexto da viagem em falta.',
    });
    return;
  }

  const safeTitle = String(trip.title || 'Reunião').slice(0, 120);
  const safeScheduledTime = String(trip.scheduledTime || '00:00').slice(0, 16);
  const safeLiveEtaStr = String(trip.liveEtaStr || safeScheduledTime).slice(0, 16);
  const safeLiveDelayMin =
    typeof trip.liveDelayMin === 'number' && Number.isFinite(trip.liveDelayMin)
      ? Math.round(trip.liveDelayMin)
      : 0;
  const safeSenderName = String(trip.senderName || 'Utilizador Departly').slice(0, 80);
  const safeVoiceTone =
    trip.voiceTone === 'Direct & Concise' || trip.voiceTone === 'Executive Formal'
      ? trip.voiceTone
      : 'Empathetic & Professional';

  const safeRecipients = Array.isArray(trip.recipients)
    ? trip.recipients
        .slice(0, 20)
        .map((r) => ({
          name: typeof r?.name === 'string' ? r.name.slice(0, 80) : '',
          nickname: typeof r?.nickname === 'string' ? r.nickname.slice(0, 80) : '',
        }))
        .filter((r) => r.name || r.nickname)
    : [];

  const recipientsContext =
    safeRecipients.length > 0
      ? safeRecipients
          .map((r) =>
            r.nickname ? `- ${r.name} (alcunha: "${r.nickname}")` : `- ${r.name}`
          )
          .join('\n')
      : '(Nenhum destinatário listado)';

  const systemInstruction = `És o intérprete de comandos de voz do assistente Departly para um condutor profissional.
Regras obrigatórias:
1. O locutor é um condutor. Extrai APENAS factos explicitamente falados. NUNCA inventes um atraso, um motivo nem um nome.
2. Se houver áudio em anexo, transcreve primeiro com rigor o que foi dito para o campo "transcript" antes de interpretar. ATENÇÃO CRÍTICA: se o áudio for silêncio, ruído de fundo, cliques ou não tiver palavras humanas claramente audíveis, NUNCA inventes nem adivinhes uma frase — devolve OBRIGATORIAMENTE "transcript": "", "intent": "unknown", "delayMin": null e "clarification" em ${
    isEn ? 'EN-UK' : 'PT-PT'
  }.
3. Converte durações faladas para minutos inteiros (ex.: "meia hora" -> 30, "uma hora" -> 60, "um quarto de hora" -> 15, "vinte minutos" -> 20).
4. Classifica "intent":
   - "notify_delay": quando o condutor pede para avisar sobre atraso / trânsito / chegada tardia.
   - "cancel": quando o condutor pede para cancelar ou adiar a reunião.
   - "unknown": quando a fala não tem relação com um aviso de atraso ou cancelamento, ou quando não há fala suficiente.
5. "reason": extrai apenas a causa dita (ex.: "acidente", "trânsito intenso", "obras"). Caso não seja dita nenhuma causa, devolve null.
6. "targetNicknames": lista de alcunhas ou nomes da lista fornecida que foram mencionados pelo condutor. Devolve um array vazio [] se o pedido for genérico (para todos os destinatários) ou nenhum nome específico for mencionado. Nunca inventes nomes fora da lista.
7. Se não for dito nenhum atraso em minutos e liveDelayMin for 0 ou inferior, define "delayMin": null e preenche "clarification" (no idioma do utilizador: ${
    isEn ? 'inglês britânico' : 'português europeu'
  }) a perguntar com quantos minutos de atraso o utilizador vai chegar.
8. Escreve "subject" e "body" SEMPRE em Português Europeu (PT-PT), no tom "${safeVoiceTone}", de forma educada e concisa, incluindo o nome da reunião, a hora original (${safeScheduledTime}), a nova hora prevista de chegada (hora original + delayMin, ou ${safeLiveEtaStr} quando aplicável) e os minutos de atraso.
9. "confidence": número decimal entre 0 e 1 refletindo a certeza da interpretação.`;

  const promptText = `Contexto da reunião:
- Título: ${safeTitle}
- Hora marcada: ${safeScheduledTime}
- ETA atual em tempo real: ${safeLiveEtaStr}
- Atraso atual de trânsito (liveDelayMin): ${safeLiveDelayMin} min
- Remetente: ${safeSenderName}
- Tom pedido: ${safeVoiceTone}
- Idioma de esclarecimento para a UI: ${isEn ? 'en-GB' : 'pt-PT'}
- Destinatários possíveis:
${recipientsContext}

${hasTranscript ? `Transcrição captada pelo navegador:\n"${rawTranscript}"` : 'Analisa o áudio anexado, transcreve primeiro e interpreta de seguida.'}`;

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const baseMime = sanitizeBaseMimeType(body.mimeType);
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (hasAudio) {
    parts.push({
      inlineData: {
        mimeType: baseMime,
        data: rawAudio,
      },
    });
  }
  parts.push({ text: promptText });

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      transcript: {
        type: Type.STRING,
        description: 'Verbatim speech transcript.',
      },
      intent: {
        type: Type.STRING,
        enum: ['notify_delay', 'cancel', 'unknown'],
        description: 'Driver command intent.',
      },
      delayMin: {
        type: Type.INTEGER,
        nullable: true,
        description: 'Delay in integer minutes or null if unknown/not stated.',
      },
      reason: {
        type: Type.STRING,
        nullable: true,
        description: 'Spoken reason for delay or null.',
      },
      targetNicknames: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Mentioned recipient nicknames/names, empty array means all.',
      },
      confidence: {
        type: Type.NUMBER,
        description: 'Confidence score between 0 and 1.',
      },
      subject: {
        type: Type.STRING,
        description: 'Polite email subject in European Portuguese.',
      },
      body: {
        type: Type.STRING,
        description: 'Polite short email body in European Portuguese.',
      },
      clarification: {
        type: Type.STRING,
        nullable: true,
        description: 'Clarification prompt for the user when details are missing or unrelated.',
      },
    },
    required: [
      'transcript',
      'intent',
      'delayMin',
      'reason',
      'targetNicknames',
      'confidence',
      'subject',
      'body',
      'clarification',
    ],
  };

  async function callModel(
    model: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite',
    thinkingLevel: ThinkingLevel,
    timeoutMs: number
  ): Promise<Partial<VoiceInterpretResponse>> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const generatePromise = ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema,
          thinkingConfig: { thinkingLevel },
          abortSignal: controller.signal,
        },
      });

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('MODEL_TIMEOUT'));
        }, timeoutMs);
      });

      const aiResponse = await Promise.race([generatePromise, timeoutPromise]);
      const rawJsonText = extractJsonObjectText(aiResponse.text ?? '');
      if (!rawJsonText) {
        const finishReason = aiResponse.candidates?.[0]?.finishReason;
        throw new Error(
          finishReason ? `EMPTY_MODEL_RESPONSE (${finishReason})` : 'EMPTY_MODEL_RESPONSE'
        );
      }

      return JSON.parse(rawJsonText) as Partial<VoiceInterpretResponse>;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  try {
    let parsed: Partial<VoiceInterpretResponse>;
    try {
      parsed = await callModel('gemini-4-hydrogen', ThinkingLevel.LOW, TEXT_MODEL_TIMEOUT_MS);
    } catch (primaryErr) {
      const primaryMsg = sanitizeErrorMessage(
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        apiKey
      );
      if (!isTransientOrTimeoutError(primaryErr)) {
        throw primaryErr;
      }
      console.warn(
        `[api/voice-interpret] Primary model failed (${primaryMsg}); falling back to gemini-3.1-flash-lite`
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      parsed = await callModel(
        'gemini-3.1-flash-lite',
        ThinkingLevel.MINIMAL,
        FALLBACK_MODEL_TIMEOUT_MS
      );
    }

    const finalTranscript =
      typeof parsed.transcript === 'string' && parsed.transcript.trim()
        ? parsed.transcript.trim()
        : rawTranscript;

    const intent: VoiceInterpretIntent =
      parsed.intent === 'notify_delay' || parsed.intent === 'cancel'
        ? parsed.intent
        : 'unknown';

    let delayMin: number | null =
      typeof parsed.delayMin === 'number' && Number.isFinite(parsed.delayMin)
        ? Math.round(parsed.delayMin)
        : null;
    if (delayMin !== null && delayMin <= 0) {
      delayMin = null;
    }

    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : null;

    const targetNicknames = Array.isArray(parsed.targetNicknames)
      ? parsed.targetNicknames
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [];

    const confidence =
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.min(1, Math.max(0, parsed.confidence))
        : 0.5;

    let clarification =
      typeof parsed.clarification === 'string' && parsed.clarification.trim()
        ? parsed.clarification.trim()
        : null;

    if (intent === 'notify_delay' && delayMin === null && safeLiveDelayMin <= 0 && !clarification) {
      clarification = isEn
        ? 'How many minutes late will you arrive?'
        : 'Com quantos minutos de atraso prevê chegar?';
    }

    if (intent === 'unknown' && !clarification) {
      clarification = isEn
        ? 'That does not appear to be a delay notice. Please try again and state the delay in minutes.'
        : 'A instrução não parece ser um aviso de atraso. Tente novamente e indique os minutos de atraso.';
    }

    const computedEta = computeEtaFromDelay(safeScheduledTime, delayMin, safeLiveEtaStr);
    const subject =
      typeof parsed.subject === 'string' && parsed.subject.trim()
        ? parsed.subject.trim()
        : `Aviso de atraso — ${safeTitle} (${safeScheduledTime})`;

    const bodyText =
      typeof parsed.body === 'string' && parsed.body.trim()
        ? parsed.body.trim()
        : `Caro(a) participante,\n\nPeço desculpa pelo incómodo, mas devo chegar com atraso à reunião "${safeTitle}", marcada para as ${safeScheduledTime}.\n\nA nova hora prevista de chegada é às ${computedEta}${
            delayMin ? ` (atraso de ${delayMin} minutos)` : ''
          }.\n\nCom os melhores cumprimentos,\n${safeSenderName}`;

    const result: VoiceInterpretResponse = {
      transcript: finalTranscript,
      intent,
      delayMin,
      reason,
      targetNicknames,
      confidence,
      subject,
      body: bodyText,
      clarification,
    };

    res.status(200).json(result);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = sanitizeErrorMessage(rawMsg, apiKey);
    console.error('[api/voice-interpret] Gemini interpretation error:', safeMsg);
    if (rawMsg === 'MODEL_TIMEOUT' || rawMsg.toLowerCase().includes('abort')) {
      res.status(502).json({
        code: 'MODEL_TIMEOUT',
        error: isEn
          ? 'Voice interpretation timed out. Please try again.'
          : 'A interpretação de voz excedeu o tempo limite. Tente novamente.',
      });
      return;
    }
    if (rawMsg.startsWith('EMPTY_MODEL_RESPONSE')) {
      res.status(502).json({
        code: 'EMPTY_MODEL_RESPONSE',
        detail: safeMsg,
        error: isEn
          ? 'Empty response from voice AI model.'
          : 'Resposta vazia do modelo de IA de voz.',
      });
      return;
    }
    res.status(502).json({
      code: 'GEMINI_ERROR',
      detail: safeMsg,
      error: isEn
        ? `Failed to interpret voice instruction with Gemini: ${safeMsg}`
        : `Falha ao interpretar o comando de voz com o Gemini: ${safeMsg}`,
    });
  }
}
