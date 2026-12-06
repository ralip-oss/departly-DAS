import type { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  VoiceInterpretIntent,
  VoiceInterpretRequest,
  VoiceInterpretResponse,
} from '../src/types.ts';

const ALLOWED_AUDIO_MIME_PREFIXES = [
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/aac',
];

const MODEL_TIMEOUT_MS = 20000;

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

export default async function voiceInterpretHandler(req: Request, res: Response) {
  if (req.method && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const body = (req.body || {}) as Partial<VoiceInterpretRequest>;
  const language = body.language === 'en' ? 'en' : 'pt';
  const isEn = language === 'en';

  const rawTranscript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
  const rawAudio = typeof body.audioBase64 === 'string' ? stripDataUrlPrefix(body.audioBase64) : '';
  const hasTranscript = rawTranscript.length > 0;
  const hasAudio = rawAudio.length > 0;

  if (!hasTranscript && !hasAudio) {
    return res.status(400).json({
      error: isEn
        ? 'Empty voice input. Speak or type an instruction.'
        : 'Entrada de voz vazia. Fale ou escreva uma instrução.',
    });
  }

  if (hasAudio && !/^[A-Za-z0-9+/=\s]+$/.test(rawAudio)) {
    return res.status(400).json({
      error: isEn ? 'Invalid audio encoding.' : 'Formato de áudio inválido.',
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(502).json({
      error: isEn
        ? 'AI voice service is not configured on the server.'
        : 'Serviço de IA de voz não configurado no servidor.',
    });
  }

  const trip = body.trip;
  if (!trip || typeof trip !== 'object') {
    return res.status(400).json({
      error: isEn ? 'Missing trip context.' : 'Contexto da viagem em falta.',
    });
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
2. Se houver áudio em anexo, transcreve primeiro com rigor o que foi dito para o campo "transcript" antes de interpretar. Se o áudio não contiver fala inteligível, devolve "transcript": "", "intent": "unknown", "delayMin": null e "clarification" em ${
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

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort();
  }, MODEL_TIMEOUT_MS);

  try {
    const parts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    > = [];

    if (hasAudio) {
      parts.push({
        inlineData: {
          mimeType: sanitizeBaseMimeType(body.mimeType),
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

    const generatePromise = ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: { parts },
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: controller.signal,
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error('MODEL_TIMEOUT'));
      }, MODEL_TIMEOUT_MS);
    });

    const aiResponse = await Promise.race([generatePromise, timeoutPromise]);
    const rawJsonText = (aiResponse.text ?? '').trim();
    if (!rawJsonText) {
      return res.status(502).json({
        error: isEn
          ? 'Empty response from voice AI model.'
          : 'Resposta vazia do modelo de IA de voz.',
      });
    }

    const parsed = JSON.parse(rawJsonText) as Partial<VoiceInterpretResponse>;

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

    return res.status(200).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'MODEL_TIMEOUT' || msg.toLowerCase().includes('abort')) {
      return res.status(502).json({
        error: isEn
          ? 'Voice interpretation timed out. Please try again.'
          : 'A interpretação de voz excedeu o tempo limite. Tente novamente.',
      });
    }
    return res.status(502).json({
      error: isEn
        ? 'Failed to interpret voice instruction with Gemini.'
        : 'Falha ao interpretar o comando de voz com o Gemini.',
    });
  } finally {
    clearTimeout(timeoutHandle);
  }
}
