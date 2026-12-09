import type { Server } from 'node:http';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  cancelPendingAssistantAction,
  confirmPendingAssistantAction,
} from './server/bookingAssistantTools.ts';
import {
  authenticateStaffRequest,
  FIREBASE_PROJECT_ID,
  ServerHttpError,
} from './server/firebaseBridge.ts';
import {
  type ChatHistoryTurn,
  getAggregateUsageSummary,
  runBookingAssistantTurn,
  transcribeVoiceCommandDetailed,
} from './server/geminiBookingAssistant.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load local .env / .env.local if present without overwriting platform environment variables
const envPath = path.join(__dirname, '.env');
const envLocalPath = path.join(__dirname, '.env.local');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath, override: false, quiet: true });
}
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false, quiet: true });
}

function wantsEventStream(req: Request): boolean {
  const accept = req.headers.accept || '';
  return accept.includes('text/event-stream') || req.query.stream === '1';
}

function initSseResponse(res: Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

function sendSseEvent(res: Response, eventName: string, payload: unknown) {
  if (res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function createRequestAbortController(req: Request, res: Response): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onClose = () => {
    // Only abort if the response hasn't finished cleanly
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  req.on('aborted', onClose);
  res.on('close', onClose);
  return {
    controller,
    cleanup: () => {
      req.off('aborted', onClose);
      res.off('close', onClose);
    },
  };
}

export function createResortDeskApp(options: { attachErrorHandler?: boolean } = {}): Express {
  const { attachErrorHandler = true } = options;
  const app = express();
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/ai-assistant/health', (_req: Request, res: Response) => {
    const key = (process.env.GEMINI_API_KEY || '').trim();
    res.json({
      ok: true,
      geminiConfigured: Boolean(key && key !== 'MY_GEMINI_API_KEY'),
      firebaseProjectId: FIREBASE_PROJECT_ID,
      timezone: 'Asia/Kolkata',
      usageSummary: getAggregateUsageSummary(),
    });
  });

  app.post('/api/ai-assistant/message', async (req: Request, res: Response, next: NextFunction) => {
    const streamMode = wantsEventStream(req);
    const { controller, cleanup } = createRequestAbortController(req, res);

    try {
      const staff = await authenticateStaffRequest(req);
      const { message, history } = (req.body || {}) as {
        message?: unknown;
        history?: ChatHistoryTurn[];
      };
      if (typeof message !== 'string') {
        throw new ServerHttpError(400, 'invalid_request', 'Message text must be a string.');
      }

      if (streamMode) {
        initSseResponse(res);
        sendSseEvent(res, 'stage', { stage: 'Checking request...' });

        const result = await runBookingAssistantTurn(
          staff,
          message,
          Array.isArray(history) ? history : [],
          {
            signal: controller.signal,
            route: 'message',
            onStage: (stage) => sendSseEvent(res, 'stage', { stage }),
            onDelta: (delta) => sendSseEvent(res, 'delta', { delta }),
          }
        );

        sendSseEvent(res, 'done', result);
        res.end();
        return;
      }

      const result = await runBookingAssistantTurn(
        staff,
        message,
        Array.isArray(history) ? history : [],
        { signal: controller.signal, route: 'message' }
      );
      res.json(result);
    } catch (err) {
      if (streamMode && res.headersSent) {
        const httpErr =
          err instanceof ServerHttpError
            ? err
            : new ServerHttpError(
                500,
                'internal_error',
                err instanceof Error ? err.message : 'Unexpected server error.'
              );
        sendSseEvent(res, 'error', {
          status: httpErr.status,
          code: httpErr.code,
          error: httpErr.message,
          details: httpErr.details,
        });
        res.end();
        return;
      }
      next(err);
    } finally {
      cleanup();
    }
  });

  app.post('/api/ai-assistant/voice', async (req: Request, res: Response, next: NextFunction) => {
    const streamMode = wantsEventStream(req);
    const { controller, cleanup } = createRequestAbortController(req, res);

    try {
      const staff = await authenticateStaffRequest(req);
      const { audioBase64, mimeType, history } = (req.body || {}) as {
        audioBase64?: unknown;
        mimeType?: unknown;
        history?: ChatHistoryTurn[];
      };
      if (typeof audioBase64 !== 'string') {
        throw new ServerHttpError(400, 'invalid_audio', 'Audio payload must be base64 encoded.');
      }

      if (streamMode) {
        initSseResponse(res);
        sendSseEvent(res, 'stage', { stage: 'Transcribing voice command...' });
      }

      const transcribed = await transcribeVoiceCommandDetailed(
        audioBase64,
        typeof mimeType === 'string' ? mimeType : 'audio/webm',
        controller.signal
      );

      if (streamMode) {
        sendSseEvent(res, 'transcript', {
          transcript: transcribed.transcript,
          transcribeMs: transcribed.transcribeMs,
        });
        sendSseEvent(res, 'stage', { stage: 'Checking live Firestore availability...' });
      }

      const turn = await runBookingAssistantTurn(
        staff,
        transcribed.transcript,
        Array.isArray(history) ? history : [],
        {
          signal: controller.signal,
          route: 'voice',
          transcribeMs: transcribed.transcribeMs,
          transcribeTokens: {
            input: transcribed.inputTokens,
            output: transcribed.outputTokens,
          },
          ...(streamMode
            ? {
                onStage: (stage) => sendSseEvent(res, 'stage', { stage }),
                onDelta: (delta) => sendSseEvent(res, 'delta', { delta }),
              }
            : {}),
        }
      );

      const payload = {
        transcript: transcribed.transcript,
        ...turn,
      };

      if (streamMode) {
        sendSseEvent(res, 'done', payload);
        res.end();
        return;
      }
      res.json(payload);
    } catch (err) {
      if (streamMode && res.headersSent) {
        const httpErr =
          err instanceof ServerHttpError
            ? err
            : new ServerHttpError(
                500,
                'internal_error',
                err instanceof Error ? err.message : 'Unexpected server error.'
              );
        sendSseEvent(res, 'error', {
          status: httpErr.status,
          code: httpErr.code,
          error: httpErr.message,
          details: httpErr.details,
        });
        res.end();
        return;
      }
      next(err);
    } finally {
      cleanup();
    }
  });

  app.post(
    '/api/ai-assistant/confirm-action',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const staff = await authenticateStaffRequest(req);
        const { actionId } = (req.body || {}) as { actionId?: unknown };
        if (typeof actionId !== 'string' || !actionId.trim()) {
          throw new ServerHttpError(400, 'invalid_action_id', 'Confirmation actionId is required.');
        }
        const outcome = await confirmPendingAssistantAction(staff, actionId);
        res.json(outcome);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/ai-assistant/cancel-action',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const staff = await authenticateStaffRequest(req);
        const { actionId } = (req.body || {}) as { actionId?: unknown };
        if (typeof actionId !== 'string' || !actionId.trim()) {
          throw new ServerHttpError(400, 'invalid_action_id', 'ActionId is required.');
        }
        const discarded = cancelPendingAssistantAction(staff, actionId);
        res.json({ ok: true, discarded });
      } catch (err) {
        next(err);
      }
    }
  );

  app.use('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.', code: 'not_found' });
  });

  if (attachErrorHandler) {
    mountExpressErrorHandler(app);
  }

  return app;
}

function mountExpressErrorHandler(app: Express) {
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ServerHttpError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details !== undefined ? { details: err.details } : {}),
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    res.status(500).json({ error: message, code: 'internal_error' });
  });
}

function resolveListenPort(): number {
  const raw = Number(process.env.PORT);
  return Number.isFinite(raw) && raw > 0 ? raw : 3000;
}

function isProductionMode(distPath: string): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  const isExplicitDev =
    process.env.NODE_ENV === 'development' ||
    process.env.DISABLE_HMR === 'true' ||
    process.env.npm_lifecycle_event === 'dev';
  const hasBuiltDist = fs.existsSync(path.join(distPath, 'index.html'));
  return !isExplicitDev && hasBuiltDist;
}

let activeApp: Express | null = null;
let activeServer: Server | null = null;

export function startServer(): { app: Express; server: Server } {
  if (activeApp && activeServer) {
    return { app: activeApp, server: activeServer };
  }

  const app = createResortDeskApp({ attachErrorHandler: false });
  const PORT = resolveListenPort();
  const distPath = path.join(__dirname, 'dist');
  const isProd = isProductionMode(distPath);

  if (isProd) {
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response, next: NextFunction) => {
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).send('Frontend build not found. Run "npm run build" first.');
        return;
      }
      res.sendFile(indexHtmlPath, (err) => {
        if (err) next(err);
      });
    });
  } else {
    // Start Vite dev middleware asynchronously so app.listen() binds immediately
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true },
        appType: 'custom',
      })
    );

    app.use(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });

    app.get('*', async (req: Request, res: Response, next: NextFunction) => {
      try {
        const vite = await vitePromise;
        const htmlPath = path.join(__dirname, 'index.html');
        const template = fs.readFileSync(htmlPath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        next(e);
      }
    });
  }

  mountExpressErrorHandler(app);

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `ResortDesk AI server listening on port ${PORT} (${isProd ? 'production' : 'dev'})`
    );
  });

  activeApp = app;
  activeServer = server;
  return { app, server };
}

// Start listening immediately unless an isolated test runner explicitly opts out
if (process.env.RESORTDESK_DISABLE_AUTOSTART !== '1') {
  startServer();
}

export default activeApp;
