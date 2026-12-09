import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BedDouble,
  Calendar,
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  Minus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import {
  AssistantApiError,
  type AssistantResultCard,
  type ChatHistoryTurn,
  confirmAssistantAction,
  type ConfirmActionResponse,
  discardAssistantAction,
  type PendingConfirmationCardData,
  streamAssistantTextMessage,
  streamAssistantVoiceAudio,
} from '../../services/aiAssistantService';
import { formatFullDate, formatINR } from '../../utils/bookingUtils';

interface ChatMessageItem {
  id: string;
  role: 'user' | 'model';
  text: string;
  viaVoice?: boolean;
  timestampLabel: string;
  cards?: AssistantResultCard[];
  pendingAction?: PendingConfirmationCardData | null;
  errorMsg?: string;
}

interface AIBookingAssistantPanelProps {
  staffName: string;
  staffRole: string | null;
  onSelectBooking?: (bookingId: string) => void;
  onActionConfirmed?: (outcome: ConfirmActionResponse) => void;
}

const SUGGESTED_COMMANDS = [
  'Which rooms are vacant today?',
  'Who is checking in today?',
  'Show all pending bookings',
  'Is Woodpecker available tomorrow?',
  'Show today’s maintenance rooms',
];

function formatClockTime(): string {
  return new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return 'audio/webm';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

export default function AIBookingAssistantPanel({
  staffName,
  staffRole,
  onSelectBooking,
  onActionConfirmed,
}: AIBookingAssistantPanelProps) {
  const [panelMode, setPanelMode] = useState<'closed' | 'open' | 'minimized'>('closed');
  const [messages, setMessages] = useState<ChatMessageItem[]>(() => [
    {
      id: 'welcome-msg',
      role: 'model',
      text: `Hello ${staffName || 'Team'}. Ask me to check live room availability, inspect arrivals or departures, look up bookings, or prepare a single or multi-room Quick Hold by text or voice.`,
      timestampLabel: formatClockTime(),
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [processingStage, setProcessingStage] = useState<string | null>(null);
  const [streamingReply, setStreamingReply] = useState<string>('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionErrorById, setActionErrorById] = useState<Record<string, string>>({});

  // Voice recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [micBannerError, setMicBannerError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cancelRecordingRef = useRef(false);
  const requestAbortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (panelMode === 'open') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, processingStage, streamingReply, panelMode]);

  useEffect(() => {
    if (!isRecording) return undefined;
    const timer = window.setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    return () => {
      requestAbortRef.current?.abort();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const chatHistory: ChatHistoryTurn[] = useMemo(
    () =>
      messages
        .filter((m) => m.id !== 'welcome-msg' && !m.errorMsg)
        .map((m) => ({
          role: m.role,
          text: m.text,
        })),
    [messages]
  );

  const handleCancelActiveRequest = () => {
    if (requestAbortRef.current) {
      requestAbortRef.current.abort();
      requestAbortRef.current = null;
    }
    setProcessingStage(null);
    setStreamingReply('');
  };

  const handleResetChat = () => {
    handleCancelActiveRequest();
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        role: 'model',
        text: `Conversation cleared. Ready for live availability checks, occupancy queries, or Quick Booking holds for Mykonos Cottage.`,
        timestampLabel: formatClockTime(),
      },
    ]);
    setMicBannerError(null);
    setActionErrorById({});
  };

  const handleSendText = async (overrideText?: string) => {
    const text = (overrideText ?? inputText).trim();
    if (!text || processingStage) return;

    if (!overrideText) setInputText('');
    setMicBannerError(null);

    const userMsg: ChatMessageItem = {
      id: `usr-${Date.now()}`,
      role: 'user',
      text,
      timestampLabel: formatClockTime(),
    };
    const nextHistory = [...chatHistory];
    setMessages((prev) => [...prev, userMsg]);
    setStreamingReply('');
    setProcessingStage('Checking request...');

    const controller = new AbortController();
    requestAbortRef.current = controller;

    try {
      const res = await streamAssistantTextMessage(text, nextHistory, {
        signal: controller.signal,
        onStage: (stage) => {
          if (!controller.signal.aborted) setProcessingStage(stage);
        },
        onDelta: (delta) => {
          if (!controller.signal.aborted) {
            setStreamingReply((prev) => prev + delta);
          }
        },
      });
      if (controller.signal.aborted) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `ai-${Date.now()}`,
          role: 'model',
          text: res.reply,
          timestampLabel: formatClockTime(),
          cards: res.cards,
          pendingAction: res.pendingAction,
        },
      ]);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof AssistantApiError && err.code === 'request_cancelled')
      ) {
        return;
      }
      const msg =
        err instanceof Error ? err.message : 'Unable to reach ResortDesk AI right now.';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'model',
          text: msg,
          timestampLabel: formatClockTime(),
          errorMsg: msg,
        },
      ]);
    } finally {
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
      }
      setProcessingStage(null);
      setStreamingReply('');
    }
  };

  const stopMediaTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const startVoiceRecording = async () => {
    if (processingStage || isRecording) return;
    setMicBannerError(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setMicBannerError(
        'Microphone recording is not supported in this browser. You can type your booking command below.'
      );
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            channelCount: 1,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      streamRef.current = stream;
      const mimeType = pickSupportedAudioMime();
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType,
          audioBitsPerSecond: 32_000,
        });
      } catch {
        recorder = new MediaRecorder(stream, { mimeType });
      }
      chunksRef.current = [];
      cancelRecordingRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const wasCancelled = cancelRecordingRef.current;
        const collected = [...chunksRef.current];
        const recordedMime = recorder.mimeType || mimeType;
        chunksRef.current = [];
        stopMediaTracks();
        setIsRecording(false);
        setRecordingSeconds(0);

        if (wasCancelled || collected.length === 0) return;

        const blob = new Blob(collected, { type: recordedMime });
        if (blob.size < 400) {
          setMicBannerError(
            'Recording was too short. Hold and speak clearly, or type your command below.'
          );
          return;
        }

        setStreamingReply('');
        setProcessingStage('Transcribing voice command...');
        const controller = new AbortController();
        requestAbortRef.current = controller;
        const voiceUserMsgId = `usr-v-${Date.now()}`;
        let transcriptAdded = false;

        try {
          const base64 = await blobToBase64(blob);
          const historySnapshot = [...chatHistory];
          const res = await streamAssistantVoiceAudio(base64, recordedMime, historySnapshot, {
            signal: controller.signal,
            onStage: (stage) => {
              if (!controller.signal.aborted) setProcessingStage(stage);
            },
            onTranscript: (transcript) => {
              if (controller.signal.aborted || transcriptAdded) return;
              transcriptAdded = true;
              setMessages((prev) => [
                ...prev,
                {
                  id: voiceUserMsgId,
                  role: 'user',
                  text: transcript,
                  viaVoice: true,
                  timestampLabel: formatClockTime(),
                },
              ]);
            },
            onDelta: (delta) => {
              if (!controller.signal.aborted) {
                setStreamingReply((prev) => prev + delta);
              }
            },
          });

          if (controller.signal.aborted) return;

          setMessages((prev) => {
            const next = [...prev];
            if (!transcriptAdded) {
              next.push({
                id: voiceUserMsgId,
                role: 'user',
                text: res.transcript,
                viaVoice: true,
                timestampLabel: formatClockTime(),
              });
            }
            next.push({
              id: `ai-v-${Date.now() + 1}`,
              role: 'model',
              text: res.reply,
              timestampLabel: formatClockTime(),
              cards: res.cards,
              pendingAction: res.pendingAction,
            });
            return next;
          });
        } catch (err) {
          if (
            controller.signal.aborted ||
            (err instanceof AssistantApiError && err.code === 'request_cancelled')
          ) {
            return;
          }
          const msg =
            err instanceof Error
              ? err.message
              : 'Voice command could not be processed. Please type your command instead.';
          setMessages((prev) => [
            ...prev,
            {
              id: `err-v-${Date.now()}`,
              role: 'model',
              text: msg,
              timestampLabel: formatClockTime(),
              errorMsg: msg,
            },
          ]);
        } finally {
          if (requestAbortRef.current === controller) {
            requestAbortRef.current = null;
          }
          setProcessingStage(null);
          setStreamingReply('');
        }
      };

      recorderRef.current = recorder;
      recorder.start(250);
      setRecordingSeconds(0);
      setIsRecording(true);
    } catch (err) {
      stopMediaTracks();
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setMicBannerError(
          'Microphone permission was denied. Allow mic access in your browser settings or type your booking command below.'
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setMicBannerError(
          'No microphone device found. Use text input below to command ResortDesk AI.'
        );
      } else {
        setMicBannerError(
          'Unable to start voice recording. Please use text input below.'
        );
      }
    }
  };

  const stopVoiceRecording = (cancel = false) => {
    cancelRecordingRef.current = cancel;
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    } else {
      stopMediaTracks();
      setIsRecording(false);
      setRecordingSeconds(0);
    }
  };

  const handleConfirmPendingAction = async (
    messageId: string,
    pending: PendingConfirmationCardData
  ) => {
    if (actionBusyId || pending.status !== 'pending_confirmation') return;
    setActionBusyId(pending.actionId);
    setActionErrorById((prev) => {
      const next = { ...prev };
      delete next[pending.actionId];
      return next;
    });

    try {
      const outcome = await confirmAssistantAction(pending.actionId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.pendingAction
            ? {
                ...m,
                pendingAction: {
                  ...m.pendingAction,
                  status: pending.actionType === 'cancel_reservation' ? 'cancelled' : 'confirmed',
                  bookingCode: outcome.booking?.bookingCode || m.pendingAction.bookingCode,
                  bookingId: outcome.booking?.id || m.pendingAction.bookingId,
                },
              }
            : m
        )
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `conf-${Date.now()}`,
          role: 'model',
          text: outcome.message,
          timestampLabel: formatClockTime(),
        },
      ]);
      onActionConfirmed?.(outcome);
    } catch (err) {
      const msg =
        err instanceof AssistantApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Confirmation failed.';
      setActionErrorById((prev) => ({
        ...prev,
        [pending.actionId]: msg,
      }));
      if (err instanceof AssistantApiError && (err.status === 409 || err.status === 410)) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId && m.pendingAction
              ? {
                  ...m,
                  pendingAction: {
                    ...m.pendingAction,
                    status: err.code === 'duplicate_submission' ? 'confirmed' : 'conflict',
                  },
                }
              : m
          )
        );
      }
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDiscardPendingAction = async (
    messageId: string,
    pending: PendingConfirmationCardData
  ) => {
    if (actionBusyId) return;
    try {
      await discardAssistantAction(pending.actionId);
    } catch {
      // Ignore if already expired
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.pendingAction
          ? {
              ...m,
              pendingAction: { ...m.pendingAction, status: 'cancelled' },
            }
          : m
      )
    );
  };

  // Floating button when closed or minimized
  if (panelMode !== 'open') {
    return (
      <div className="fixed bottom-5 right-5 z-40 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setPanelMode('open')}
          className="h-12 px-4 rounded-2xl bg-[#004B38] hover:bg-[#003D2E] text-white shadow-xl border border-[#B7F2DC]/25 flex items-center gap-2.5 text-xs font-bold transition-transform hover:-translate-y-0.5 cursor-pointer"
        >
          <Sparkles className="w-4 h-4 text-[#B7F2DC] shrink-0" />
          <span className="whitespace-nowrap">
            {panelMode === 'minimized' ? 'Resume ResortDesk AI' : 'ResortDesk AI'}
          </span>
          <span className="text-[11px] text-[#B7F2DC]/85 font-medium hidden sm:inline">
            · Voice &amp; Text
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="ResortDesk AI Booking Assistant"
      className="fixed inset-y-0 right-0 z-40 w-full sm:w-[440px] lg:w-[475px] bg-white border-l border-[#E9ECE9] shadow-2xl flex flex-col"
    >
      {/* Header */}
      <div className="bg-[#004B38] text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-[#B7F2DC]" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold tracking-tight truncate">
              ResortDesk AI
            </h2>
            <p className="text-[11px] text-[#B7F2DC]/90 font-medium truncate">
              Powered by Gemini · {staffRole || 'Staff'} · Live Firestore
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleResetChat}
            title="New Conversation"
            className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-[#B7F2DC] hover:text-white cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setPanelMode('minimized')}
            title="Minimize Assistant"
            className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-[#B7F2DC] hover:text-white cursor-pointer"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setPanelMode('closed')}
            title="Close Assistant"
            className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-[#B7F2DC] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Suggested Commands */}
      <div className="px-4 py-2.5 bg-[#F7F6F3] border-b border-[#E9ECE9] flex items-center gap-1.5 overflow-x-auto shrink-0">
        {SUGGESTED_COMMANDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            disabled={Boolean(processingStage)}
            onClick={() => handleSendText(cmd)}
            className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#B7F2DC]/35 border border-[#E9ECE9] text-[11px] font-semibold text-[#17221F] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {cmd}
          </button>
        ))}
      </div>

      {/* Messages Timeline */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3.5 bg-white">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex flex-col gap-2 ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                  isUser
                    ? 'bg-[#004B38] text-white'
                    : msg.errorMsg
                      ? 'bg-rose-50 border border-rose-200 text-rose-900'
                      : 'bg-[#F7F6F3] border border-[#E9ECE9] text-[#17221F]'
                }`}
              >
                {msg.viaVoice && (
                  <p className="text-[10px] font-semibold text-[#B7F2DC] mb-1 flex items-center gap-1">
                    <Mic className="w-3 h-3" />
                    <span>Voice transcript</span>
                  </p>
                )}
                {msg.errorMsg ? (
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span className="whitespace-pre-wrap">{msg.text}</span>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                )}
                <p
                  className={`text-[10px] mt-1 tabular-nums ${
                    isUser ? 'text-[#B7F2DC]/80 text-right' : 'text-[#777F7B]'
                  }`}
                >
                  {msg.timestampLabel}
                </p>
              </div>

              {/* Structured Result Cards */}
              {msg.cards?.map((card, idx) => {
                if (card.type === 'availability') {
                  return (
                    <div
                      key={`${msg.id}-card-${idx}`}
                      className="w-full rounded-2xl border border-[#E9ECE9] bg-white p-3.5 shadow-2xs flex flex-col gap-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E9ECE9]">
                        <div className="flex items-center gap-1.5 font-extrabold text-[#17221F]">
                          <Calendar className="w-3.5 h-3.5 text-[#004B38]" />
                          <span className="tabular-nums">
                            {formatFullDate(card.checkInISO)} – {formatFullDate(card.checkOutISO)}
                          </span>
                        </div>
                        <span className="text-[11px] font-bold text-[#777F7B] tabular-nums">
                          {card.nights} {card.nights === 1 ? 'Night' : 'Nights'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-[#17221F]">
                          {card.requestedCategory || 'All Categories'}
                        </span>
                        <span
                          className={`font-extrabold tabular-nums ${
                            card.isEnoughAvailable ? 'text-[#004B38]' : 'text-amber-800'
                          }`}
                        >
                          {card.availableRooms.length} Available
                          {card.requestedCount ? ` / ${card.requestedCount} Requested` : ''}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        {card.categoriesSummary.map((cat) => (
                          <div
                            key={cat.categoryName}
                            className="p-2.5 rounded-xl bg-[#F7F6F3] border border-[#E9ECE9] flex flex-col gap-1"
                          >
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-bold text-[#17221F]">{cat.categoryName}</span>
                              <span className="font-bold text-[#004B38] tabular-nums">
                                {cat.availableCount} / {cat.totalUnits} free
                                {cat.maintenanceCount > 0 ? ` · ${cat.maintenanceCount} Maint.` : ''}
                              </span>
                            </div>
                            {cat.availableRoomNames.length > 0 ? (
                              <p className="text-[11px] text-[#777F7B]">
                                Units: {cat.availableRoomNames.join(', ')}
                              </p>
                            ) : (
                              <p className="text-[11px] text-amber-800 font-medium">
                                No units free for these dates
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }

                if (card.type === 'occupancy') {
                  return (
                    <div
                      key={`${msg.id}-occ-${idx}`}
                      className="w-full rounded-2xl border border-[#E9ECE9] bg-white p-3.5 shadow-2xs flex flex-col gap-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between pb-2 border-b border-[#E9ECE9]">
                        <span className="font-extrabold text-[#17221F] flex items-center gap-1.5">
                          <BedDouble className="w-3.5 h-3.5 text-[#004B38]" />
                          <span>Live Property Occupancy</span>
                        </span>
                        <span className="font-extrabold text-[#004B38] tabular-nums">
                          {card.occupancyPct}% ({card.occupiedRooms}/{card.totalRooms})
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="p-2 rounded-xl bg-[#F7F6F3] border border-[#E9ECE9]">
                          <p className="text-[10px] text-[#777F7B]">Occupied</p>
                          <p className="font-extrabold text-[#17221F] tabular-nums">{card.occupiedRooms}</p>
                        </div>
                        <div className="p-2 rounded-xl bg-[#F7F6F3] border border-[#E9ECE9]">
                          <p className="text-[10px] text-[#777F7B]">Vacant</p>
                          <p className="font-extrabold text-[#004B38] tabular-nums">{card.availableRooms}</p>
                        </div>
                        <div className="p-2 rounded-xl bg-[#F7F6F3] border border-[#E9ECE9]">
                          <p className="text-[10px] text-[#777F7B]">Maint.</p>
                          <p className="font-extrabold text-amber-800 tabular-nums">{card.maintenanceRooms}</p>
                        </div>
                      </div>
                      {card.vacantRoomList.length > 0 && (
                        <p className="text-[11px] text-[#777F7B]">
                          Vacant today: {card.vacantRoomList.map((r) => r.roomName).join(', ')}
                        </p>
                      )}
                    </div>
                  );
                }

                if (card.type === 'reservation_list') {
                  return (
                    <div
                      key={`${msg.id}-list-${idx}`}
                      className="w-full rounded-2xl border border-[#E9ECE9] bg-white p-3.5 shadow-2xs flex flex-col gap-2 text-xs"
                    >
                      <div className="pb-2 border-b border-[#E9ECE9]">
                        <p className="font-extrabold text-[#17221F]">{card.title}</p>
                        <p className="text-[11px] text-[#777F7B]">{card.subtitle}</p>
                      </div>
                      {card.items.length === 0 ? (
                        <p className="text-[11px] text-[#777F7B] py-1">No matching records.</p>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {card.items.map((item) => (
                            <div
                              key={item.id}
                              className="p-2.5 rounded-xl bg-[#F7F6F3] border border-[#E9ECE9] flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-[#17221F] truncate">
                                  {item.guestName}{' '}
                                  <span className="font-semibold text-[#777F7B] tabular-nums">
                                    · #{item.bookingCode.replace(/^#/, '')}
                                  </span>
                                </p>
                                <p className="text-[11px] text-[#777F7B] truncate tabular-nums">
                                  {item.roomSummary} · {item.checkInISO} → {item.checkOutISO} ·{' '}
                                  {item.isQuickHold ? 'Quick Hold' : item.bookingStatus}
                                </p>
                              </div>
                              {onSelectBooking && (
                                <button
                                  type="button"
                                  onClick={() => onSelectBooking(item.id)}
                                  className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E9ECE9] hover:border-[#004B38] text-[11px] font-bold text-[#004B38] shrink-0 cursor-pointer"
                                >
                                  Open
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }

                if (card.type === 'maintenance_list') {
                  return (
                    <div
                      key={`${msg.id}-maint-${idx}`}
                      className="w-full rounded-2xl border border-[#E9ECE9] bg-white p-3.5 shadow-2xs flex flex-col gap-2 text-xs"
                    >
                      <div className="pb-2 border-b border-[#E9ECE9] flex items-center gap-1.5 font-extrabold text-[#17221F]">
                        <Wrench className="w-3.5 h-3.5 text-amber-700" />
                        <span>{card.title}</span>
                      </div>
                      {card.rooms.length === 0 ? (
                        <p className="text-[11px] text-[#004B38] font-medium">
                          No rooms are currently blocked under Maintenance.
                        </p>
                      ) : (
                        card.rooms.map((r) => (
                          <div
                            key={r.id}
                            className="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200/70 text-[11px]"
                          >
                            <p className="font-bold text-[#17221F]">
                              {r.roomName} · {r.categoryName}
                            </p>
                            <p className="text-[#777F7B] mt-0.5">{r.note}</p>
                          </div>
                        ))
                      )}
                      {card.openTickets.length > 0 && (
                        <div className="pt-1 border-t border-[#E9ECE9] flex flex-col gap-1">
                          <p className="text-[10px] font-bold text-[#777F7B]">
                            Open Tickets ({card.openTickets.length})
                          </p>
                          {card.openTickets.slice(0, 5).map((t) => (
                            <p key={t.id} className="text-[11px] text-[#17221F]">
                              {t.ticketNumber} · {t.roomNumber} · {t.title} ({t.priority})
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }

                return null;
              })}

              {/* Mandatory Booking Confirmation Card */}
              {msg.pendingAction && (
                <div className="w-full rounded-2xl border border-[#004B38]/30 bg-white p-4 shadow-sm flex flex-col gap-3 text-xs">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E9ECE9]">
                    <div className="flex items-center gap-1.5 font-extrabold text-[#004B38]">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>{msg.pendingAction.title}</span>
                    </div>
                    <span className="text-[11px] font-bold text-[#777F7B]">
                      {msg.pendingAction.status === 'confirmed'
                        ? 'Confirmed'
                        : msg.pendingAction.status === 'cancelled'
                          ? 'Discarded'
                          : msg.pendingAction.status === 'conflict'
                            ? 'Conflict'
                            : 'Awaiting Confirmation'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-[11px]">
                    <div>
                      <p className="text-[#777F7B]">Guest Name</p>
                      <p className="font-extrabold text-[#17221F]">{msg.pendingAction.guestName}</p>
                    </div>
                    <div>
                      <p className="text-[#777F7B]">Booking Type</p>
                      <p className="font-bold text-[#17221F]">{msg.pendingAction.bookingType}</p>
                    </div>
                    <div>
                      <p className="text-[#777F7B]">Check-In</p>
                      <p className="font-bold text-[#17221F] tabular-nums">
                        {formatFullDate(msg.pendingAction.checkInISO)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[#777F7B]">Check-Out</p>
                      <p className="font-bold text-[#17221F] tabular-nums">
                        {formatFullDate(msg.pendingAction.checkOutISO)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[#777F7B]">Nights</p>
                      <p className="font-bold text-[#17221F] tabular-nums">
                        {msg.pendingAction.nights} {msg.pendingAction.nights === 1 ? 'Night' : 'Nights'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[#777F7B]">Status</p>
                      <p className="font-bold text-[#17221F]">
                        {msg.pendingAction.bookingStatus} · {msg.pendingAction.paymentStatus}
                      </p>
                    </div>
                  </div>

                  {/* Allocated Physical Rooms */}
                  <div className="p-2.5 rounded-xl bg-[#F7F6F3] border border-[#E9ECE9] flex flex-col gap-1">
                    <p className="text-[10px] font-bold text-[#777F7B]">
                      Selected Physical Rooms ({msg.pendingAction.rooms.length})
                    </p>
                    {msg.pendingAction.rooms.map((rm) => (
                      <div
                        key={rm.roomId || rm.roomName}
                        className="flex items-center justify-between text-[11px]"
                      >
                        <span className="font-bold text-[#17221F]">
                          {rm.roomName} · {rm.categoryName}
                        </span>
                        <span className="text-[#004B38] font-bold tabular-nums">
                          {formatINR(rm.ratePerNight)}/N
                        </span>
                      </div>
                    ))}
                  </div>

                  {msg.pendingAction.changeSummary && (
                    <p className="text-[11px] text-[#777F7B]">
                      {msg.pendingAction.changeSummary}
                    </p>
                  )}

                  {actionErrorById[msg.pendingAction.actionId] && (
                    <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{actionErrorById[msg.pendingAction.actionId]}</span>
                    </div>
                  )}

                  {msg.pendingAction.status === 'pending_confirmation' && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={Boolean(actionBusyId)}
                        onClick={() => handleDiscardPendingAction(msg.id, msg.pendingAction!)}
                        className="px-3.5 min-h-[40px] rounded-xl border border-[#E9ECE9] hover:bg-[#F7F6F3] text-xs font-bold text-[#777F7B] cursor-pointer disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(actionBusyId)}
                        onClick={() => handleConfirmPendingAction(msg.id, msg.pendingAction!)}
                        className={`flex-1 min-h-[40px] px-4 rounded-xl text-xs font-extrabold text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                          msg.pendingAction.actionType === 'cancel_reservation'
                            ? 'bg-rose-700 hover:bg-rose-800'
                            : 'bg-[#004B38] hover:bg-[#003D2E]'
                        }`}
                      >
                        {actionBusyId === msg.pendingAction.actionId ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Saving to Firestore...</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#B7F2DC]" />
                            <span>
                              {msg.pendingAction.actionType === 'cancel_reservation'
                                ? 'Confirm Cancellation'
                                : msg.pendingAction.actionType === 'update_reservation'
                                  ? 'Confirm Changes'
                                  : 'Confirm Booking'}
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {msg.pendingAction.status === 'confirmed' && (
                    <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-bold flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-[#004B38]" />
                        <span>
                          Saved · #{(msg.pendingAction.bookingCode || '').replace(/^#/, '')}
                        </span>
                      </span>
                      {msg.pendingAction.bookingId && onSelectBooking && (
                        <button
                          type="button"
                          onClick={() => onSelectBooking(msg.pendingAction!.bookingId!)}
                          className="underline font-extrabold text-[#004B38] cursor-pointer"
                        >
                          Inspect on Calendar
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {streamingReply && (
          <div className="flex flex-col gap-2 items-start">
            <div className="max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed bg-[#F7F6F3] border border-[#E9ECE9] text-[#17221F]">
              <p className="whitespace-pre-wrap">{streamingReply}</p>
            </div>
          </div>
        )}

        {processingStage && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl bg-[#F7F6F3] border border-[#E9ECE9] text-xs font-semibold text-[#004B38] self-start">
            <div className="flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>{processingStage}</span>
            </div>
            <button
              type="button"
              onClick={handleCancelActiveRequest}
              className="px-2 py-1 rounded-lg bg-white border border-[#E9ECE9] hover:border-rose-300 hover:text-rose-700 text-[11px] font-bold text-[#777F7B] flex items-center gap-1 cursor-pointer"
              aria-label="Stop active request"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              <span>Stop</span>
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Composer & Voice Controls */}
      <div className="p-3.5 border-t border-[#E9ECE9] bg-[#F7F6F3] flex flex-col gap-2 shrink-0">
        {micBannerError && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] flex items-start justify-between gap-2">
            <div className="flex items-start gap-1.5">
              <MicOff className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
              <span>{micBannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setMicBannerError(null)}
              className="text-amber-800 hover:text-amber-950 font-bold"
              aria-label="Dismiss microphone warning"
            >
              ×
            </button>
          </div>
        )}

        {isRecording ? (
          <div className="p-3 rounded-2xl bg-[#004B38] text-white flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Mic className="w-4 h-4 text-[#B7F2DC] shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-extrabold truncate">Listening for voice command...</p>
                <p className="text-[11px] text-[#B7F2DC] tabular-nums">
                  {String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:
                  {String(recordingSeconds % 60).padStart(2, '0')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => stopVoiceRecording(true)}
                className="px-2.5 min-h-[36px] rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => stopVoiceRecording(false)}
                className="px-3 min-h-[36px] rounded-xl bg-white text-[#004B38] hover:bg-[#B7F2DC] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Send Voice</span>
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendText();
            }}
            className="flex items-end gap-2"
          >
            <textarea
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendText();
                }
              }}
              placeholder="Ask availability, arrivals, or say/type a booking command..."
              className="flex-1 resize-none px-3.5 py-2.5 rounded-xl border border-[#E9ECE9] bg-white text-xs font-medium text-[#17221F] placeholder-[#777F7B] focus:outline-none focus:border-[#004B38]"
            />
            <button
              type="button"
              disabled={Boolean(processingStage)}
              onClick={startVoiceRecording}
              title="Speak Voice Command"
              aria-label="Speak Voice Command"
              className="w-10 h-10 rounded-xl bg-white border border-[#E9ECE9] hover:border-[#004B38] text-[#004B38] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Mic className="w-4 h-4" />
            </button>
            <button
              type="submit"
              disabled={!inputText.trim() || Boolean(processingStage)}
              title="Send Command"
              aria-label="Send Command"
              className="w-10 h-10 rounded-xl bg-[#004B38] hover:bg-[#003D2E] text-white flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        )}
      </div>
    </aside>
  );
}
