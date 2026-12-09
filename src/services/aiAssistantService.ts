import { auth, app } from '../firebase';
import type { Booking } from '../types';
import type {
  AssistantResultCard,
  PendingActionType,
  PendingConfirmationCardData,
} from '../../server/bookingAssistantTools';
import type { AssistantMetrics, ChatHistoryTurn } from '../../server/geminiBookingAssistant';

export type {
  AssistantMetrics,
  AssistantResultCard,
  ChatHistoryTurn,
  PendingActionType,
  PendingConfirmationCardData,
};

export interface AssistantMessageResponse {
  reply: string;
  cards: AssistantResultCard[];
  pendingAction: PendingConfirmationCardData | null;
  toolsUsed: string[];
  metrics?: AssistantMetrics;
}

export interface AssistantVoiceResponse extends AssistantMessageResponse {
  transcript: string;
}

export interface ConfirmActionResponse {
  ok: boolean;
  actionId: string;
  actionType: PendingActionType;
  booking?: Booking;
  message: string;
}

export interface AssistantStreamCallbacks {
  signal?: AbortSignal;
  onStage?: (stage: string) => void;
  onTranscript?: (transcript: string) => void;
  onDelta?: (delta: string) => void;
}

const CLIENT_STREAM_TIMEOUT_MS = 25_000;

export class AssistantApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let cachedAppCheckInit = false;
let cachedAppCheckInstance: unknown = null;

async function getOptionalAppCheckToken(): Promise<string | null> {
  const siteKey = (import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY || '').trim();
  if (!siteKey || !app) return null;

  try {
    const mod = await import('firebase/app-check');
    if (!cachedAppCheckInit) {
      cachedAppCheckInit = true;
      cachedAppCheckInstance = mod.initializeAppCheck(app, {
        provider: new mod.ReCaptchaV3Provider(siteKey),
        isTokenAutoRefreshEnabled: true,
      });
    }
    if (cachedAppCheckInstance) {
      const res = await mod.getToken(cachedAppCheckInstance as Parameters<typeof mod.getToken>[0], false);
      return res.token || null;
    }
  } catch {
    // Non-fatal when App Check site key is unavailable or blocked in preview iframe
  }
  return null;
}

async function getAuthHeaders(extraHeaders?: Record<string, string>): Promise<Record<string, string>> {
  const currentUser = auth?.currentUser;
  if (!currentUser) {
    throw new AssistantApiError(
      401,
      'unauthenticated',
      'Staff sign-in is required before using ResortDesk AI.'
    );
  }
  const idToken = await currentUser.getIdToken();
  const appCheckToken = await getOptionalAppCheckToken();

  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
    ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
    ...extraHeaders,
  };
}

async function postAssistantJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const headers = await getAuthHeaders();
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new AssistantApiError(499, 'request_cancelled', 'Assistant request was cancelled.');
    }
    throw new AssistantApiError(
      503,
      'network_error',
      'Unable to reach the ResortDesk AI backend server. Please verify your connection.',
      err instanceof Error ? err.message : undefined
    );
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Handle non-JSON server errors cleanly
  }

  if (!res.ok) {
    throw new AssistantApiError(
      res.status,
      typeof data.code === 'string' ? data.code : 'assistant_error',
      typeof data.error === 'string'
        ? data.error
        : `ResortDesk AI request failed (HTTP ${res.status}).`,
      data.details
    );
  }

  return data as unknown as T;
}

function parseSseEventBlock(block: string): { event: string; data: string } | null {
  const lines = block.split(/\r?\n/);
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  return { event: eventName, data: dataLines.join('\n') };
}

async function postAssistantSse<T>(
  url: string,
  body: unknown,
  callbacks?: AssistantStreamCallbacks
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  let userAborted = Boolean(callbacks?.signal?.aborted);

  const onExternalAbort = () => {
    userAborted = true;
    controller.abort();
  };

  if (callbacks?.signal) {
    if (callbacks.signal.aborted) {
      throw new AssistantApiError(499, 'request_cancelled', 'Assistant request was cancelled.');
    }
    callbacks.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timeoutHandle = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CLIENT_STREAM_TIMEOUT_MS);

  try {
    const headers = await getAuthHeaders({ Accept: 'text/event-stream' });
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (userAborted) {
        throw new AssistantApiError(499, 'request_cancelled', 'Assistant request was cancelled.');
      }
      if (timedOut) {
        throw new AssistantApiError(
          408,
          'client_timeout',
          'ResortDesk AI took too long to respond. Please try again.'
        );
      }
      throw new AssistantApiError(
        503,
        'network_error',
        'Unable to reach the ResortDesk AI backend server. Please verify your connection.',
        err instanceof Error ? err.message : undefined
      );
    }

    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('text/event-stream') || !res.body) {
      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        // Ignore parse error on non-JSON error responses
      }
      if (!res.ok) {
        throw new AssistantApiError(
          res.status,
          typeof data.code === 'string' ? data.code : 'assistant_error',
          typeof data.error === 'string'
            ? data.error
            : `ResortDesk AI request failed (HTTP ${res.status}).`,
          data.details
        );
      }
      return data as unknown as T;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalPayload: T | null = null;

    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (readErr) {
        if (userAborted) {
          throw new AssistantApiError(499, 'request_cancelled', 'Assistant request was cancelled.');
        }
        if (timedOut) {
          throw new AssistantApiError(
            408,
            'client_timeout',
            'ResortDesk AI took too long to respond. Please try again.'
          );
        }
        throw readErr;
      }

      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const parsed = parseSseEventBlock(block);
        if (!parsed) continue;

        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(parsed.data) as Record<string, unknown>;
        } catch {
          continue;
        }

        if (parsed.event === 'stage' && typeof payload.stage === 'string') {
          callbacks?.onStage?.(payload.stage);
        } else if (parsed.event === 'transcript' && typeof payload.transcript === 'string') {
          callbacks?.onTranscript?.(payload.transcript);
        } else if (parsed.event === 'delta' && typeof payload.delta === 'string') {
          callbacks?.onDelta?.(payload.delta);
        } else if (parsed.event === 'error') {
          throw new AssistantApiError(
            typeof payload.status === 'number' ? payload.status : 500,
            typeof payload.code === 'string' ? payload.code : 'assistant_error',
            typeof payload.error === 'string'
              ? payload.error
              : 'ResortDesk AI could not complete that request.',
            payload.details
          );
        } else if (parsed.event === 'done') {
          finalPayload = payload as unknown as T;
        }
      }
    }

    if (finalPayload) {
      return finalPayload;
    }

    throw new AssistantApiError(
      502,
      'incomplete_stream',
      'Assistant connection ended before completing the response.'
    );
  } finally {
    window.clearTimeout(timeoutHandle);
    callbacks?.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function streamAssistantTextMessage(
  message: string,
  history: ChatHistoryTurn[],
  callbacks?: AssistantStreamCallbacks
): Promise<AssistantMessageResponse> {
  return postAssistantSse<AssistantMessageResponse>(
    '/api/ai-assistant/message?stream=1',
    { message, history },
    callbacks
  );
}

export async function streamAssistantVoiceAudio(
  audioBase64: string,
  mimeType: string,
  history: ChatHistoryTurn[],
  callbacks?: AssistantStreamCallbacks
): Promise<AssistantVoiceResponse> {
  return postAssistantSse<AssistantVoiceResponse>(
    '/api/ai-assistant/voice?stream=1',
    { audioBase64, mimeType, history },
    callbacks
  );
}

export async function sendAssistantTextMessage(
  message: string,
  history: ChatHistoryTurn[]
): Promise<AssistantMessageResponse> {
  return postAssistantJson<AssistantMessageResponse>('/api/ai-assistant/message', {
    message,
    history,
  });
}

export async function sendAssistantVoiceAudio(
  audioBase64: string,
  mimeType: string,
  history: ChatHistoryTurn[]
): Promise<AssistantVoiceResponse> {
  return postAssistantJson<AssistantVoiceResponse>('/api/ai-assistant/voice', {
    audioBase64,
    mimeType,
    history,
  });
}

export async function confirmAssistantAction(actionId: string): Promise<ConfirmActionResponse> {
  return postAssistantJson<ConfirmActionResponse>('/api/ai-assistant/confirm-action', {
    actionId,
  });
}

export async function discardAssistantAction(actionId: string): Promise<void> {
  await postAssistantJson<{ ok: boolean }>('/api/ai-assistant/cancel-action', {
    actionId,
  });
}
