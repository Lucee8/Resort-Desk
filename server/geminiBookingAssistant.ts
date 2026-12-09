import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
} from '@google/genai';
import {
  type AssistantResultCard,
  createRequestSnapshotCache,
  executeControlledTool,
  getKolkataClockContext,
  loadLiveResortSnapshot,
  type PendingConfirmationCardData,
} from './bookingAssistantTools.ts';
import {
  type AuthenticatedStaffContext,
  ServerHttpError,
} from './firebaseBridge.ts';
import { tryResolveDeterministicFastPath } from './intentFastPath.ts';

export const CHAT_MODEL = 'gemini-4-hydrogen';
export const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

const GEMINI_CALL_TIMEOUT_MS = 20_000;
const TRANSCRIBE_TIMEOUT_MS = 15_000;
const MAX_TOOL_ITERATIONS = 3;

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new ServerHttpError(
      503,
      'gemini_api_key_missing',
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets to use ResortDesk AI.'
    );
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

export interface AssistantMetrics {
  route: 'message' | 'voice';
  model: string;
  fastPathUsed: boolean;
  fastPathIntent?: string;
  streamed: boolean;
  authMs: number;
  snapshotMs: number;
  transcribeMs: number;
  geminiMs: number;
  toolExecMs: number;
  totalMs: number;
  firestoreCalls: number;
  firestoreCacheHits: number;
  geminiRequests: number;
  functionCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  rateLimited: boolean;
  errorCode?: string;
}

export interface AggregateUsageSummary {
  totalTurns: number;
  fastPathTurns: number;
  geminiTurns: number;
  voiceTranscriptions: number;
  geminiRequests: number;
  functionCalls: number;
  inputTokens: number;
  outputTokens: number;
  rateLimitErrors: number;
  apiErrors: number;
  avgLatencyMs: number;
}

const aggregateStats = {
  totalTurns: 0,
  fastPathTurns: 0,
  geminiTurns: 0,
  voiceTranscriptions: 0,
  geminiRequests: 0,
  functionCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  rateLimitErrors: 0,
  apiErrors: 0,
  totalLatencyMs: 0,
};

export function getAggregateUsageSummary(): AggregateUsageSummary {
  return {
    totalTurns: aggregateStats.totalTurns,
    fastPathTurns: aggregateStats.fastPathTurns,
    geminiTurns: aggregateStats.geminiTurns,
    voiceTranscriptions: aggregateStats.voiceTranscriptions,
    geminiRequests: aggregateStats.geminiRequests,
    functionCalls: aggregateStats.functionCalls,
    inputTokens: aggregateStats.inputTokens,
    outputTokens: aggregateStats.outputTokens,
    rateLimitErrors: aggregateStats.rateLimitErrors,
    apiErrors: aggregateStats.apiErrors,
    avgLatencyMs:
      aggregateStats.totalTurns > 0
        ? Math.round(aggregateStats.totalLatencyMs / aggregateStats.totalTurns)
        : 0,
  };
}

export function recordAndLogAssistantMetrics(metrics: AssistantMetrics) {
  aggregateStats.totalTurns += 1;
  if (metrics.fastPathUsed) aggregateStats.fastPathTurns += 1;
  if (metrics.geminiRequests > 0) aggregateStats.geminiTurns += 1;
  aggregateStats.geminiRequests += metrics.geminiRequests;
  aggregateStats.functionCalls += metrics.functionCalls;
  aggregateStats.inputTokens += metrics.inputTokens;
  aggregateStats.outputTokens += metrics.outputTokens;
  aggregateStats.totalLatencyMs += metrics.totalMs;
  if (metrics.rateLimited) aggregateStats.rateLimitErrors += 1;
  if (metrics.errorCode) aggregateStats.apiErrors += 1;

  // Safe operational metrics log: never logs API keys, ID tokens, or guest PII
  console.log('[ResortDesk AI Metrics]', JSON.stringify(metrics));
}

function mapGeminiSdkError(err: unknown): ServerHttpError {
  if (err instanceof ServerHttpError) return err;
  if (err instanceof Error && err.name === 'AbortError') {
    return new ServerHttpError(499, 'request_cancelled', 'Assistant request was cancelled.');
  }
  const raw = err instanceof Error ? err.message : String(err || 'Unknown Gemini error');
  const statusMatch = raw.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  const statusNum = statusMatch ? Number(statusMatch[1]) : 502;

  if (/API_KEY_INVALID|PERMISSION_DENIED|invalid api key/i.test(raw)) {
    return new ServerHttpError(
      502,
      'gemini_api_key_invalid',
      'The configured Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  if (/RESOURCE_EXHAUSTED|quota|429/i.test(raw)) {
    return new ServerHttpError(
      429,
      'gemini_rate_limited',
      'Gemini API rate limit or quota reached. Please wait a moment and try again.'
    );
  }
  if (/timed out/i.test(raw)) {
    return new ServerHttpError(
      504,
      'gemini_timeout',
      'ResortDesk AI timed out waiting for Gemini. Please try again.'
    );
  }
  return new ServerHttpError(
    statusNum >= 400 && statusNum < 600 ? statusNum : 502,
    'gemini_upstream_error',
    `ResortDesk AI could not complete the Gemini request: ${raw.slice(0, 220)}`
  );
}

function isRetryableTransientError(err: unknown): boolean {
  if (err instanceof ServerHttpError) {
    return err.status === 502 || err.status === 503;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/API_KEY_INVALID|PERMISSION_DENIED|RESOURCE_EXHAUSTED|429|400|401|403|404/i.test(msg)) {
    return false;
  }
  return /ECONNRESET|ETIMEDOUT|ENOTFOUND|503|500|fetch failed/i.test(msg);
}

async function withTimeoutAndAbort<T>(
  promiseFactory: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    throw new ServerHttpError(499, 'request_cancelled', 'Assistant request was cancelled.');
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ServerHttpError(499, 'request_cancelled', 'Assistant request was cancelled.'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new ServerHttpError(
          504,
          'gemini_timeout',
          'ResortDesk AI timed out waiting for Gemini. Please try a shorter request.'
        )
      );
    }, timeoutMs);

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    promiseFactory()
      .then((val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });
  });
}

async function runWithSingleTransientRetry<T>(
  fn: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  try {
    return await withTimeoutAndAbort(fn, timeoutMs, signal);
  } catch (err) {
    if (signal?.aborted || !isRetryableTransientError(err)) {
      throw err;
    }
    await new Promise((r) => setTimeout(r, 250));
    return withTimeoutAndAbort(fn, timeoutMs, signal);
  }
}

// ------------------------------------------------------------------
// Function Declarations for Controlled Operations
// ------------------------------------------------------------------
const ASSISTANT_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'checkRoomAvailability',
    description:
      'Check live physical room availability in Firestore for checkInISO..checkOutISO (check-out exclusive), optional categoryName, roomCount, or roomNames.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        checkInISO: { type: Type.STRING, description: 'YYYY-MM-DD' },
        checkOutISO: { type: Type.STRING, description: 'YYYY-MM-DD' },
        categoryName: { type: Type.STRING },
        roomCount: { type: Type.INTEGER },
        roomNames: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['checkInISO', 'checkOutISO'],
    },
  },
  {
    name: 'getAvailableRoomsByCategory',
    description: 'List physical rooms grouped by category available for checkInISO..checkOutISO.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        checkInISO: { type: Type.STRING, description: 'YYYY-MM-DD' },
        checkOutISO: { type: Type.STRING, description: 'YYYY-MM-DD' },
        categoryName: { type: Type.STRING },
      },
      required: ['checkInISO', 'checkOutISO'],
    },
  },
  {
    name: 'getTodayArrivals',
    description: "Retrieve active guests checking in today (Asia/Kolkata).",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'getTodayDepartures',
    description: "Retrieve active bookings checking out today (Asia/Kolkata).",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'getCurrentOccupancy',
    description: 'Retrieve live occupancy counts, vacant units, and occupancy percentage.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'getPendingReservations',
    description: 'Retrieve all active Pending reservations and Quick Holds.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'getMaintenanceRooms',
    description: 'Retrieve rooms under Maintenance and open maintenance tickets.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'getReservationDetails',
    description: 'Look up a reservation by bookingCodeOrId (e.g. RD-2401) or guestName.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bookingCodeOrId: { type: Type.STRING },
        guestName: { type: Type.STRING },
      },
    },
  },
  {
    name: 'createQuickBookingHold',
    description:
      'Prepare a Quick Hold preview (single or multi-room across categories). Never saves until staff clicks Confirm.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        guestOrNote: { type: Type.STRING },
        checkInISO: { type: Type.STRING, description: 'YYYY-MM-DD' },
        checkOutISO: { type: Type.STRING, description: 'YYYY-MM-DD' },
        categoryRequests: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              categoryName: { type: Type.STRING },
              count: { type: Type.INTEGER },
            },
            required: ['categoryName', 'count'],
          },
        },
        roomIds: { type: Type.ARRAY, items: { type: Type.STRING } },
        roomNames: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['guestOrNote', 'checkInISO', 'checkOutISO'],
    },
  },
  {
    name: 'updateReservation',
    description:
      'Prepare a reservation edit preview (dates, rooms, phone/email, or completeQuickHold). Never saves until confirmed.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bookingCodeOrId: { type: Type.STRING },
        guestName: { type: Type.STRING },
        newCheckInISO: { type: Type.STRING },
        newCheckOutISO: { type: Type.STRING },
        categoryRequests: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              categoryName: { type: Type.STRING },
              count: { type: Type.INTEGER },
            },
            required: ['categoryName', 'count'],
          },
        },
        roomIds: { type: Type.ARRAY, items: { type: Type.STRING } },
        roomNames: { type: Type.ARRAY, items: { type: Type.STRING } },
        newGuestName: { type: Type.STRING },
        guestPhone: { type: Type.STRING },
        guestEmail: { type: Type.STRING },
        completeQuickHold: { type: Type.BOOLEAN },
      },
    },
  },
  {
    name: 'cancelReservation',
    description: 'Prepare a reservation cancellation preview. Never cancels until confirmed.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        bookingCodeOrId: { type: Type.STRING },
        guestName: { type: Type.STRING },
        reason: { type: Type.STRING },
      },
    },
  },
];

const DECLARATION_BY_NAME = new Map<string, FunctionDeclaration>(
  ASSISTANT_FUNCTION_DECLARATIONS.map((d) => [d.name!, d])
);

const READ_ONLY_TOOL_NAMES = [
  'checkRoomAvailability',
  'getAvailableRoomsByCategory',
  'getTodayArrivals',
  'getTodayDepartures',
  'getCurrentOccupancy',
  'getPendingReservations',
  'getMaintenanceRooms',
  'getReservationDetails',
];

function selectToolsForPrompt(message: string, history: ChatHistoryTurn[]): FunctionDeclaration[] {
  const recentContext = `${history
    .slice(-4)
    .map((h) => h.text)
    .join(' ')} ${message}`;

  const wantsCreate = /\b(book|hold|reserve|create|add|make|new)\b/i.test(recentContext);
  const wantsEditOrCancel = /\b(cancel|modify|edit|update|change|extend|shorten|move|switch|complete|confirm|remove)\b/i.test(
    recentContext
  );

  if (wantsCreate && !wantsEditOrCancel) {
    return ['createQuickBookingHold', 'checkRoomAvailability', 'getAvailableRoomsByCategory']
      .map((n) => DECLARATION_BY_NAME.get(n)!)
      .filter(Boolean);
  }
  if (wantsEditOrCancel && !wantsCreate) {
    return [
      'getReservationDetails',
      'updateReservation',
      'cancelReservation',
      'checkRoomAvailability',
      'getPendingReservations',
    ]
      .map((n) => DECLARATION_BY_NAME.get(n)!)
      .filter(Boolean);
  }
  if (!wantsCreate && !wantsEditOrCancel) {
    return READ_ONLY_TOOL_NAMES.map((n) => DECLARATION_BY_NAME.get(n)!).filter(Boolean);
  }
  return ASSISTANT_FUNCTION_DECLARATIONS;
}

// ------------------------------------------------------------------
// Audio Transcription (Gemini 3.5 Transcribe — Single Stage)
// ------------------------------------------------------------------
function normalizeAudioMimeType(rawMime: string): string {
  const base = (rawMime || '').split(';')[0].trim().toLowerCase();
  const allowed = new Set([
    'audio/webm',
    'audio/mp4',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/ogg',
    'audio/aac',
    'audio/flac',
  ]);
  if (allowed.has(base)) return base;
  if (base.startsWith('audio/')) return 'audio/webm';
  throw new ServerHttpError(400, 'invalid_audio_mime', 'Unsupported audio recording format.');
}

export interface TranscribeResult {
  transcript: string;
  transcribeMs: number;
  inputTokens: number;
  outputTokens: number;
}

export async function transcribeVoiceCommandDetailed(
  audioBase64: string,
  mimeType: string,
  signal?: AbortSignal
): Promise<TranscribeResult> {
  const cleanedB64 = (audioBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanedB64 || cleanedB64.length < 100) {
    throw new ServerHttpError(
      400,
      'empty_audio',
      'No speech audio was captured. Please hold the microphone button and speak clearly.'
    );
  }
  if (cleanedB64.length > 16 * 1024 * 1024) {
    throw new ServerHttpError(
      413,
      'audio_too_large',
      'Audio clip is too long. Please keep voice commands under 60 seconds.'
    );
  }

  const normalizedMime = normalizeAudioMimeType(mimeType);
  const ai = getGeminiClient();
  const t0 = performance.now();

  try {
    const response = await runWithSingleTransientRetry(
      () =>
        ai.models.generateContent({
          model: TRANSCRIBE_MODEL,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: normalizedMime,
                  data: cleanedB64,
                },
              },
              {
                text:
                  'Transcribe this Mykonos Cottage Tarkarli front-desk voice command into clean English text. ' +
                  'Vocabulary: Woodpecker, Mykonos Cottage, Alpine Aura Swimming Pool, Alpine Aura Jacuzzi, ' +
                  'Ace Of Woods, Standard AC, Family Rooms, AC Deluxe, Quick Hold, RD codes, Indian names. ' +
                  'Return only the transcript.',
              },
            ],
          },
        }),
      TRANSCRIBE_TIMEOUT_MS,
      signal
    );

    const transcribeMs = Math.round(performance.now() - t0);
    const transcript = (response.text || '').trim();
    if (!transcript) {
      throw new ServerHttpError(
        422,
        'empty_transcript',
        'Could not understand speech from the recording. Please try speaking again or type your request.'
      );
    }

    aggregateStats.voiceTranscriptions += 1;
    const usage = response.usageMetadata;
    return {
      transcript,
      transcribeMs,
      inputTokens: usage?.promptTokenCount || 0,
      outputTokens: usage?.candidatesTokenCount || 0,
    };
  } catch (err) {
    throw mapGeminiSdkError(err);
  }
}

export async function transcribeVoiceCommand(
  audioBase64: string,
  mimeType: string
): Promise<string> {
  const res = await transcribeVoiceCommandDetailed(audioBase64, mimeType);
  return res.transcript;
}

// ------------------------------------------------------------------
// Multi-Turn Gemini Runner with Fast-Path & Optional SSE Streaming
// ------------------------------------------------------------------
export interface ChatHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

export interface AssistantTurnResponse {
  reply: string;
  cards: AssistantResultCard[];
  pendingAction: PendingConfirmationCardData | null;
  toolsUsed: string[];
  metrics?: AssistantMetrics;
}

export interface AssistantTurnStreamCallbacks {
  signal?: AbortSignal;
  route?: 'message' | 'voice';
  transcribeMs?: number;
  transcribeTokens?: { input: number; output: number };
  onStage?: (stage: string) => void;
  onDelta?: (textChunk: string) => void;
}

export async function runBookingAssistantTurn(
  staff: AuthenticatedStaffContext,
  userMessage: string,
  history: ChatHistoryTurn[] = [],
  callbacks?: AssistantTurnStreamCallbacks
): Promise<AssistantTurnResponse> {
  const turnStartMs = performance.now();
  const route = callbacks?.route || 'message';
  const authMs = staff.authMetrics?.authTotalMs || 0;
  const transcribeMs = callbacks?.transcribeMs || 0;
  let geminiMs = 0;
  let toolExecMs = 0;
  let geminiRequests = 0;
  let functionCallsCount = 0;
  let inputTokens = callbacks?.transcribeTokens?.input || 0;
  let outputTokens = callbacks?.transcribeTokens?.output || 0;
  let totalTokens = inputTokens + outputTokens;

  const cleanMsg = (userMessage || '').trim();
  if (!cleanMsg) {
    throw new ServerHttpError(400, 'empty_message', 'Please enter or speak a booking command.');
  }
  if (cleanMsg.length > 2000) {
    throw new ServerHttpError(400, 'message_too_long', 'Message exceeds 2,000 character limit.');
  }

  const snapshotCache = createRequestSnapshotCache();

  try {
    // 1. Deterministic Zero-Gemini Fast Path for clear operational/availability queries
    callbacks?.onStage?.('Checking live Firestore availability...');
    const fast = await tryResolveDeterministicFastPath(staff, cleanMsg, snapshotCache);
    if (fast) {
      if (callbacks?.onDelta) {
        callbacks.onDelta(fast.reply);
      }
      const totalMs = Math.round(performance.now() - turnStartMs) + authMs + transcribeMs;
      const metrics: AssistantMetrics = {
        route,
        model:
          route === 'voice'
            ? `${TRANSCRIBE_MODEL} + deterministic-fast-path`
            : 'deterministic-fast-path',
        fastPathUsed: true,
        fastPathIntent: fast.intent,
        streamed: Boolean(callbacks?.onDelta),
        authMs,
        snapshotMs: snapshotCache.firestoreMs,
        transcribeMs,
        geminiMs: 0,
        toolExecMs: snapshotCache.firestoreMs,
        totalMs,
        firestoreCalls: snapshotCache.firestoreCalls,
        firestoreCacheHits: snapshotCache.cacheHits,
        geminiRequests: 0,
        functionCalls: fast.toolsUsed.length,
        inputTokens,
        outputTokens,
        totalTokens,
        rateLimited: false,
      };
      recordAndLogAssistantMetrics(metrics);

      return {
        reply: fast.reply,
        cards: fast.cards,
        pendingAction: null,
        toolsUsed: fast.toolsUsed,
        metrics,
      };
    }

    // 2. Gemini Function-Calling Path (Low Thinking Latency + Pruned Tools + Trimmed History)
    const ai = getGeminiClient();
    const clock = getKolkataClockContext();

    // Reuse any already-cached metadata, or fetch rooms+categories once into snapshotCache
    const liveSnapshot = await loadLiveResortSnapshot(staff, {
      includeBookings: false,
      includeTickets: false,
      cache: snapshotCache,
    });
    const liveCategoriesList = Array.from(
      new Set([
        ...liveSnapshot.categories.map((c) => c.name),
        ...liveSnapshot.rooms.map((r) => r.categoryName),
      ])
    ).filter(Boolean);

    const safeHistory = Array.isArray(history) ? history.slice(-6) : [];
    const selectedTools = selectToolsForPrompt(cleanMsg, safeHistory);

    const systemInstruction = `You are ResortDesk AI, the booking assistant for Mykonos Cottage, Tarkarli.
Clock (Asia/Kolkata): Today=${clock.todayISO} (${clock.weekday}), ${clock.dateTimeReadable}.
Staff: ${staff.fullName} (${staff.role}).
Categories (${liveSnapshot.rooms.length} physical rooms): ${liveCategoriesList.join(', ') || 'None'}.
Rules:
1. Never guess availability/bookings; call tools first.
2. Relative dates use ${clock.todayISO} (check-out exclusive). Missing year = ${clock.todayISO.slice(0, 4)} unless past.
3. If booking lacks dates, guest name, or rooms, ask a concise question without calling createQuickBookingHold.
4. Multi-room Quick Holds support multiple categoryRequests in one hold; only guest name/note, dates, and rooms are mandatory.
5. Never claim a booking is saved before staff clicks Confirm on the confirmation card. Summarize conflicts and alternatives clearly.
6. Be crisp and concise; list exact physical room names and dates.`;

    const contents: Content[] = [];
    for (const turn of safeHistory) {
      if (!turn || typeof turn.text !== 'string' || !turn.text.trim()) continue;
      contents.push({
        role: turn.role === 'model' ? 'model' : 'user',
        parts: [{ text: turn.text.trim().slice(0, 600) }],
      });
    }
    contents.push({
      role: 'user',
      parts: [{ text: cleanMsg }],
    });

    const collectedCards: AssistantResultCard[] = [];
    let pendingAction: PendingConfirmationCardData | null = null;
    const toolsUsed: string[] = [];

    for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter += 1) {
      if (callbacks?.signal?.aborted) {
        throw new ServerHttpError(499, 'request_cancelled', 'Assistant request was cancelled.');
      }

      const useStreamingThisStep = Boolean(callbacks?.onDelta) && (iter > 0 || toolsUsed.length > 0);
      callbacks?.onStage?.(
        iter === 0 ? 'Understanding booking request...' : 'Preparing response...'
      );

      const gemStart = performance.now();
      let responseText = '';
      let functionCalls: FunctionCall[] | undefined;
      let modelContent: Content | undefined;

      if (useStreamingThisStep) {
        // Streaming final synthesis directly to the client
        const streamResp = await runWithSingleTransientRetry(
          () =>
            ai.models.generateContentStream({
              model: CHAT_MODEL,
              contents,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                ...(iter < MAX_TOOL_ITERATIONS - 1
                  ? { tools: [{ functionDeclarations: selectedTools }] }
                  : {}),
              },
            }),
          GEMINI_CALL_TIMEOUT_MS,
          callbacks?.signal
        );
        geminiRequests += 1;

        const streamedCalls: FunctionCall[] = [];
        let streamInputTokens = 0;
        let streamOutputTokens = 0;
        let streamTotalTokens = 0;

        for await (const chunk of streamResp) {
          if (callbacks?.signal?.aborted) {
            throw new ServerHttpError(499, 'request_cancelled', 'Assistant request was cancelled.');
          }
          if (chunk.functionCalls && chunk.functionCalls.length > 0) {
            streamedCalls.push(...chunk.functionCalls);
          }
          if (chunk.candidates?.[0]?.content && streamedCalls.length > 0) {
            modelContent = chunk.candidates[0].content;
          }
          if (chunk.text) {
            responseText += chunk.text;
            if (streamedCalls.length === 0) {
              callbacks?.onDelta?.(chunk.text);
            }
          }
          if (chunk.usageMetadata) {
            streamInputTokens = chunk.usageMetadata.promptTokenCount || streamInputTokens;
            streamOutputTokens = chunk.usageMetadata.candidatesTokenCount || streamOutputTokens;
            streamTotalTokens =
              chunk.usageMetadata.totalTokenCount || streamInputTokens + streamOutputTokens;
          }
        }
        inputTokens += streamInputTokens;
        outputTokens += streamOutputTokens;
        totalTokens += streamTotalTokens || streamInputTokens + streamOutputTokens;
        geminiMs += Math.round(performance.now() - gemStart);
        functionCalls = streamedCalls.length > 0 ? streamedCalls : undefined;
      } else {
        const response = await runWithSingleTransientRetry(
          () =>
            ai.models.generateContent({
              model: CHAT_MODEL,
              contents,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                tools: [{ functionDeclarations: selectedTools }],
              },
            }),
          GEMINI_CALL_TIMEOUT_MS,
          callbacks?.signal
        );
        geminiRequests += 1;
        geminiMs += Math.round(performance.now() - gemStart);

        if (response.usageMetadata) {
          inputTokens += response.usageMetadata.promptTokenCount || 0;
          outputTokens += response.usageMetadata.candidatesTokenCount || 0;
          totalTokens += response.usageMetadata.totalTokenCount || 0;
        }
        functionCalls = response.functionCalls;
        modelContent = response.candidates?.[0]?.content;
        responseText = (response.text || '').trim();
        if ((!functionCalls || functionCalls.length === 0) && responseText && callbacks?.onDelta) {
          callbacks.onDelta(responseText);
        }
      }

      if (!functionCalls || functionCalls.length === 0) {
        const finalReply =
          responseText.trim() ||
          'I could not generate a response. Please try rephrasing your request.';
        const totalMs = Math.round(performance.now() - turnStartMs) + authMs + transcribeMs;
        const metrics: AssistantMetrics = {
          route,
          model: route === 'voice' ? `${TRANSCRIBE_MODEL} + ${CHAT_MODEL}` : CHAT_MODEL,
          fastPathUsed: false,
          streamed: Boolean(callbacks?.onDelta),
          authMs,
          snapshotMs: snapshotCache.firestoreMs,
          transcribeMs,
          geminiMs,
          toolExecMs,
          totalMs,
          firestoreCalls: snapshotCache.firestoreCalls,
          firestoreCacheHits: snapshotCache.cacheHits,
          geminiRequests,
          functionCalls: functionCallsCount,
          inputTokens,
          outputTokens,
          totalTokens,
          rateLimited: false,
        };
        recordAndLogAssistantMetrics(metrics);

        return {
          reply: finalReply,
          cards: collectedCards,
          pendingAction,
          toolsUsed,
          metrics,
        };
      }

      if (modelContent) {
        contents.push(modelContent);
      }

      callbacks?.onStage?.('Checking live Firestore records...');
      const toolStart = performance.now();

      // Execute all requested tool calls for this step (usually 1, or parallel if Gemini batches them)
      const toolOutcomes = await Promise.all(
        functionCalls.map(async (call) => {
          const fnName = call.name || '';
          toolsUsed.push(fnName);
          functionCallsCount += 1;
          let outcomeResult: Record<string, unknown>;
          try {
            const outcome = await executeControlledTool(
              staff,
              fnName,
              (call.args || {}) as Record<string, unknown>,
              snapshotCache
            );
            if (outcome.cards) collectedCards.push(...outcome.cards);
            if (outcome.pendingAction) pendingAction = outcome.pendingAction;
            outcomeResult = outcome.result;
          } catch (toolErr) {
            if (toolErr instanceof ServerHttpError && toolErr.status === 503) {
              throw toolErr;
            }
            outcomeResult = {
              ok: false,
              error: toolErr instanceof Error ? toolErr.message : 'Tool execution failed.',
            };
          }
          return {
            functionResponse: {
              ...(call.id ? { id: call.id } : {}),
              name: fnName,
              response: outcomeResult,
            },
          };
        })
      );

      toolExecMs += Math.round(performance.now() - toolStart);
      contents.push({
        role: 'user',
        parts: toolOutcomes,
      });
    }

    const fallbackText =
      'I gathered the live property information, though the request needed too many steps. Please try a more specific booking question.';
    if (callbacks?.onDelta) callbacks.onDelta(fallbackText);

    const totalMs = Math.round(performance.now() - turnStartMs) + authMs + transcribeMs;
    const metrics: AssistantMetrics = {
      route,
      model: route === 'voice' ? `${TRANSCRIBE_MODEL} + ${CHAT_MODEL}` : CHAT_MODEL,
      fastPathUsed: false,
      streamed: Boolean(callbacks?.onDelta),
      authMs,
      snapshotMs: snapshotCache.firestoreMs,
      transcribeMs,
      geminiMs,
      toolExecMs,
      totalMs,
      firestoreCalls: snapshotCache.firestoreCalls,
      firestoreCacheHits: snapshotCache.cacheHits,
      geminiRequests,
      functionCalls: functionCallsCount,
      inputTokens,
      outputTokens,
      totalTokens,
      rateLimited: false,
    };
    recordAndLogAssistantMetrics(metrics);

    return {
      reply: fallbackText,
      cards: collectedCards,
      pendingAction,
      toolsUsed,
      metrics,
    };
  } catch (err) {
    const mapped = mapGeminiSdkError(err);
    const totalMs = Math.round(performance.now() - turnStartMs) + authMs + transcribeMs;
    recordAndLogAssistantMetrics({
      route,
      model: route === 'voice' ? `${TRANSCRIBE_MODEL} + ${CHAT_MODEL}` : CHAT_MODEL,
      fastPathUsed: false,
      streamed: Boolean(callbacks?.onDelta),
      authMs,
      snapshotMs: snapshotCache.firestoreMs,
      transcribeMs,
      geminiMs,
      toolExecMs,
      totalMs,
      firestoreCalls: snapshotCache.firestoreCalls,
      firestoreCacheHits: snapshotCache.cacheHits,
      geminiRequests,
      functionCalls: functionCallsCount,
      inputTokens,
      outputTokens,
      totalTokens,
      rateLimited: mapped.status === 429,
      errorCode: mapped.code,
    });
    throw mapped;
  }
}
