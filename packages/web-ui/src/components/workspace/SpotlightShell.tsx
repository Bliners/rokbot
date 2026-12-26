import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  Crosshair,
  ExternalLink,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';
import { bi } from '@/lib/i18n';
import { generateNonce, useChatStore } from '@/stores/chat-store';
import { useRosterStore } from '@/stores/roster-store';
import { useSessionStore } from '@/stores/session-store';
import { api } from '@/transport';
import {
  getDesktopBridge,
  type ScreenPickBotMeta,
  type ScreenPickItem,
} from '@/transport/desktop-bridge';
import { RokBotLivingAvatar } from '@/components/common/LivingAvatar';
import { MarkdownContent } from '@/components/chat/MarkdownContent';

const DRAG_THRESHOLD_PX = 4;
const SPOTLIGHT_WIDTH = 640;
const SPOTLIGHT_COMPACT_HEIGHT = 172;
const SPOTLIGHT_WITH_PICKS_HEIGHT = 248;
const SPOTLIGHT_PICKER_HEIGHT = 408;
const SPOTLIGHT_CHAT_HEIGHT = 500;
const SEND_TIMEOUT_MS = 18_000;
const BOT_USAGE_STORAGE_KEY = 'rokbot.desktopMount.usage.v1';
const EMPTY_ENTRIES: never[] = [];

function readUsageCounts(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(BOT_USAGE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function recordBotUsage(agentId: string): void {
  try {
    const counts = readUsageCounts();
    counts[agentId] = (counts[agentId] ?? 0) + 1;
    window.localStorage.setItem(BOT_USAGE_STORAGE_KEY, JSON.stringify(counts));
  } catch {
    // ignore storage errors
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function formatPicksContextHeader(picks: readonly ScreenPickItem[]): string {
  if (picks.length === 0) return '';
  return picks
    .map((p, idx) => {
      const bits: string[] = [];
      if (p.target?.appName) bits.push(p.target.appName);
      if (p.target?.windowTitle) bits.push(p.target.windowTitle);
      const label = p.target?.element?.label || p.target?.element?.roleDescription || p.target?.element?.role;
      if (label) bits.push(`element: ${label}`);
      if (p.target?.element?.url) bits.push(`url: ${p.target.element.url}`);
      const size = `${Math.round(p.rect.width)}x${Math.round(p.rect.height)}`;
      const title = bits.length > 0 ? bits.join(' — ') : 'Screen region';
      const val = p.target?.element?.value?.trim();
      const extra = val ? ` | text: ${JSON.stringify(val.slice(0, 180))}` : '';
      return `[Screen Context #${idx + 1}: ${title} (${size})${extra}]`;
    })
    .join('\n');
}

function extractEntryText(entry: unknown): string {
  if (!entry || typeof entry !== 'object') return '';
  const rec = entry as Record<string, unknown>;
  if (typeof rec.content === 'string' && rec.content.trim()) return rec.content.trim();
  if (typeof rec.text === 'string' && rec.text.trim()) return rec.text.trim();
  if (typeof rec.body === 'string' && rec.body.trim()) return rec.body.trim();
  if (rec.message && typeof rec.message === 'object') {
    const msg = rec.message as Record<string, unknown>;
    if (typeof msg.content === 'string' && msg.content.trim()) return msg.content.trim();
    if (typeof msg.text === 'string' && msg.text.trim()) return msg.text.trim();
    if (typeof msg.caption === 'string' && msg.caption.trim()) return msg.caption.trim();
  }
  if (Array.isArray(rec.content)) {
    return rec.content
      .map((part) => (typeof part === 'string' ? part : typeof (part as { text?: unknown })?.text === 'string' ? String((part as { text: string }).text) : ''))
      .join('')
      .trim();
  }
  return '';
}

/**
 * Grok Bot 1.15.1-aligned Point & Chat floating composer (Spotlight).
 * - Works alongside the transparent full-screen `ScreenPickOverlayShell`.
 * - Press Tab / Shift+Tab to cycle Bots instantaneously, updating the overlay's color & avatar.
 * - Selected screen elements/areas appear as removable PNG thumbnail cards above the input.
 * - Sending keeps the card open and expands an inline conversation transcript for follow-ups.
 */
export const SpotlightShell: React.FC = () => {
  const lang = useSessionStore((s) => s.lang);
  const hostSettings = useSessionStore((s) => s.hostSettings);
  const refreshHostContext = useSessionStore((s) => s.refreshHostContext);
  const loadModelSummary = useSessionStore((s) => s.loadModelSummary);
  const agents = useRosterStore((s) => s.agents);
  const loadAgents = useRosterStore((s) => s.loadAgents);

  const [prompt, setPrompt] = useState('');
  const [targetAgentId, setTargetAgentId] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickModeActive, setPickModeActive] = useState(false);
  const [picks, setPicks] = useState<ScreenPickItem[]>([]);
  const [chatExpanded, setChatExpanded] = useState(false);
  const [sessionStartSeq, setSessionStartSeq] = useState<number>(0);
  const [sending, setSending] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [switchedFlash, setSwitchedFlash] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{
    tone: 'sending' | 'sent' | 'error';
    text: string;
  } | null>(null);

  const entries = useChatStore((s) => (targetAgentId ? s.entriesByAgent[targetAgentId] ?? EMPTY_ENTRIES : EMPTY_ENTRIES));
  const openChat = useChatStore((s) => s.openChat);
  const refreshTail = useChatStore((s) => s.refreshTail);

  const inputRef = useRef<HTMLInputElement>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const didDragRef = useRef(false);
  const dragOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.add('rok-transparent-shell');
    }
    void Promise.all([refreshHostContext(), loadAgents(), loadModelSummary()]);

    const onWindowFocus = () => {
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
    };
  }, [refreshHostContext, loadAgents, loadModelSummary]);

  const sortedAgents = useMemo(() => {
    const usage = readUsageCounts();
    const pinnedIds = hostSettings.pinnedAgentIds ?? [];
    const pinOrder = new Map<string, number>();
    pinnedIds.forEach((id, idx) => pinOrder.set(id, idx));

    return agents
      .filter((a) => !a.isHiddenFromSidebar)
      .sort((a, b) => {
        const aPin = pinOrder.get(a.id);
        const bPin = pinOrder.get(b.id);
        if (aPin !== undefined && bPin !== undefined) return aPin - bPin;
        if (aPin !== undefined) return -1;
        if (bPin !== undefined) return 1;

        const aUse = usage[a.id] ?? 0;
        const bUse = usage[b.id] ?? 0;
        if (bUse !== aUse) return bUse - aUse;

        const aTs = a.lastMessageAt ?? a.lastActivityAt ?? a.updatedAtMs ?? a.updatedAt ?? 0;
        const bTs = b.lastMessageAt ?? b.lastActivityAt ?? b.updatedAtMs ?? b.updatedAt ?? 0;
        if (bTs !== aTs) return bTs - aTs;

        if (hostSettings.mainAgentId) {
          if (a.id === hostSettings.mainAgentId) return -1;
          if (b.id === hostSettings.mainAgentId) return 1;
        }
        return a.name.localeCompare(b.name);
      });
  }, [agents, hostSettings.pinnedAgentIds, hostSettings.mainAgentId]);

  const selectedAgent =
    agents.find((a) => a.id === targetAgentId) ??
    sortedAgents.find((a) => a.id === hostSettings.mainAgentId) ??
    sortedAgents[0] ??
    null;

  useEffect(() => {
    if (targetAgentId) return;
    const main = hostSettings.mainAgentId || sortedAgents.find((a) => !a.isGroup)?.id || sortedAgents[0]?.id || '';
    if (main) setTargetAgentId(main);
  }, [sortedAgents, hostSettings.mainAgentId, targetAgentId]);

  const buildBotMeta = useCallback((agent: typeof selectedAgent): ScreenPickBotMeta | null => {
    if (!agent) return null;
    return {
      agentId: agent.id,
      name: agent.name,
      color: agent.avatarColor || undefined,
      avatarUrl: agent.avatarUrl || undefined,
    };
  }, []);

  // Sync active Bot color/avatar to screen pick overlay immediately
  useEffect(() => {
    const sp = getDesktopBridge()?.screenPick;
    if (!sp || !selectedAgent) return;
    void sp.setBot(buildBotMeta(selectedAgent)).catch(() => undefined);
  }, [selectedAgent, buildBotMeta]);

  const cycleBot = useCallback(
    (delta: 1 | -1) => {
      if (sortedAgents.length <= 1) return;
      const idx = sortedAgents.findIndex((a) => a.id === targetAgentId);
      const nextIdx =
        idx < 0
          ? delta === 1
            ? 0
            : sortedAgents.length - 1
          : (idx + delta + sortedAgents.length) % sortedAgents.length;
      const next = sortedAgents[nextIdx];
      if (!next) return;
      setTargetAgentId(next.id);
      setSwitchedFlash(next.name);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => setSwitchedFlash(null), 900);
      void getDesktopBridge()?.screenPick?.setBot?.(buildBotMeta(next)).catch(() => undefined);
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    [sortedAgents, targetAgentId, buildBotMeta],
  );

  // Subscribe to screen-pick overlay & focus-agent events
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    const unsubState = bridge.screenPick?.onStateChanged?.((st) => {
      setPickModeActive(Boolean(st.active));
    });
    const unsubPicked = bridge.screenPick?.onPicked?.(({ item, mode, replaces }) => {
      setPicks((prev) => {
        if (mode === 'add') return [...prev.filter((p) => p.pickId !== item.pickId), item];
        const drop = new Set(replaces);
        return [...prev.filter((p) => !drop.has(p.pickId) && p.pickId !== item.pickId), item];
      });
      requestAnimationFrame(() => inputRef.current?.focus());
    });
    const unsubUnpicked = bridge.screenPick?.onUnpicked?.((pickId) => {
      setPicks((prev) => prev.filter((p) => p.pickId !== pickId));
    });
    const unsubTab = bridge.screenPick?.onTabSwitch?.((delta) => {
      cycleBot(delta);
    });
    const unsubFocusAgent = bridge.spotlight?.onFocusAgent?.((agentId) => {
      if (agentId) {
        setTargetAgentId(agentId);
        setChatExpanded(false);
        setPicks([]);
        setStatusMsg(null);
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    });
    void bridge.screenPick?.getState?.().then((st) => setPickModeActive(Boolean(st?.active))).catch(() => undefined);
    return () => {
      unsubState?.();
      unsubPicked?.();
      unsubUnpicked?.();
      unsubTab?.();
      unsubFocusAgent?.();
    };
  }, [cycleBot]);

  // Dynamic height resizing
  useEffect(() => {
    const nextH = chatExpanded
      ? SPOTLIGHT_CHAT_HEIGHT
      : pickerOpen
        ? SPOTLIGHT_PICKER_HEIGHT
        : picks.length > 0
          ? SPOTLIGHT_WITH_PICKS_HEIGHT
          : SPOTLIGHT_COMPACT_HEIGHT;
    void getDesktopBridge()?.spotlight?.resize?.(SPOTLIGHT_WIDTH, nextH);
  }, [pickerOpen, picks.length, chatExpanded]);

  // Poll tail lightly while inline chat is expanded & waiting for reply
  useEffect(() => {
    if (!chatExpanded || !targetAgentId) return;
    const timer = setInterval(() => {
      void refreshTail(targetAgentId);
    }, 1400);
    return () => clearInterval(timer);
  }, [chatExpanded, targetAgentId, refreshTail]);

  const inlineEntries = useMemo(() => {
    if (!chatExpanded) return [];
    const filtered = entries.filter((e) => {
      const rec = e as { role?: string; kind?: string; seq?: number };
      const kind = rec.kind;
      const role = rec.role;
      const isDisplayable =
        (kind === 'message' && (role === 'user' || role === 'assistant')) ||
        kind === 'send-message' ||
        kind === 'agent-message' ||
        role === 'user' ||
        role === 'assistant';
      if (!isDisplayable) return false;
      const seq = Number(rec.seq ?? 0);
      if (sessionStartSeq > 0 && seq > 0 && seq <= sessionStartSeq) return false;
      return Boolean(extractEntryText(e));
    });
    return filtered.slice(-8);
  }, [chatExpanded, entries, sessionStartSeq]);

  useEffect(() => {
    if (!chatExpanded) return;
    transcriptEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [chatExpanded, inlineEntries.length]);

  const dismissSpotlight = () => {
    setPickerOpen(false);
    setStatusMsg(null);
    setPicks([]);
    setChatExpanded(false);
    const bridge = getDesktopBridge();
    void bridge?.screenPick?.stop?.().catch(() => undefined);
    if (bridge?.window?.hideSpotlight) {
      void bridge.window.hideSpotlight();
    } else if (bridge?.hideSpotlight) {
      void bridge.hideSpotlight();
    } else if (typeof window !== 'undefined' && window.opener && typeof window.close === 'function') {
      window.close();
    }
  };

  const toggleScreenPick = () => {
    const sp = getDesktopBridge()?.screenPick;
    if (!sp) return;
    if (pickModeActive) {
      void sp.stop().catch(() => undefined);
    } else {
      void sp.start({ bot: buildBotMeta(selectedAgent) }).catch(() => undefined);
    }
  };

  const openInMainWindow = () => {
    const bridge = getDesktopBridge();
    if (targetAgentId && bridge?.window?.openPopout) {
      void bridge.window.openPopout(targetAgentId);
    } else {
      bridge?.window?.show?.();
      bridge?.window?.focus?.();
    }
    dismissSpotlight();
  };

  const removePick = (pickId: string) => {
    setPicks((prev) => prev.filter((p) => p.pickId !== pickId));
    void getDesktopBridge()?.screenPick?.unselect?.(pickId).catch(() => undefined);
  };

  const handleCardPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, a, [role="listbox"], [data-no-drag="true"]')) {
      return;
    }
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    isDraggingRef.current = true;
    didDragRef.current = false;
    dragOriginRef.current = { x: e.screenX, y: e.screenY };
    void getDesktopBridge()?.spotlight?.dragStart?.();
  };

  const handleCardPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!isDraggingRef.current) return;
    const dist = Math.hypot(
      e.screenX - dragOriginRef.current.x,
      e.screenY - dragOriginRef.current.y,
    );
    if (!didDragRef.current && dist >= DRAG_THRESHOLD_PX) {
      didDragRef.current = true;
      setIsDragging(true);
    }
    if (didDragRef.current && rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        void getDesktopBridge()?.spotlight?.dragMove?.();
      });
    }
  };

  const finishCardDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!isDraggingRef.current) return;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    isDraggingRef.current = false;
    didDragRef.current = false;
    setIsDragging(false);
    void getDesktopBridge()?.spotlight?.dragEnd?.();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if ((!text && picks.length === 0) || !targetAgentId || sending) return;
    setSending(true);
    setPickerOpen(false);

    const picksSnapshot = [...picks];
    void getDesktopBridge()?.screenPick?.stop?.().catch(() => undefined);
    setStatusMsg({
      tone: 'sending',
      text: bi(
        picksSnapshot.length > 0
          ? `正在上传屏幕选区并发送给 ${selectedAgent?.name || 'Bot'}…`
          : `正在发送给 ${selectedAgent?.name || 'Bot'}…`,
        picksSnapshot.length > 0
          ? `Uploading screen pick & sending to ${selectedAgent?.name || 'Bot'}…`
          : `Sending to ${selectedAgent?.name || 'Bot'}…`,
        lang,
      ),
    });

    try {
      const attachmentPaths: string[] = [];
      const attachmentNames: string[] = [];
      for (const p of picksSnapshot) {
        if (p.screenshot?.base64) {
          const uploaded = await api.uploadAttachment({
            agentId: targetAgentId,
            filename: p.screenshot.filename || `screen-pick-${Date.now()}.png`,
            bytesBase64: p.screenshot.base64,
          });
          if (uploaded?.path) {
            attachmentPaths.push(uploaded.path);
            attachmentNames.push(p.screenshot.filename || 'screen-pick.png');
          }
        }
      }

      const contextNote = formatPicksContextHeader(picksSnapshot);
      const finalPrompt = [contextNote, text].filter(Boolean).join('\n\n') || bi('请帮我看看这块屏幕内容', 'Please help me with this screen content', lang);

      const currentMaxSeq = entries.reduce((m, en) => Math.max(m, Number((en as { seq?: number }).seq ?? 0)), 0);
      if (!chatExpanded) {
        setSessionStartSeq(currentMaxSeq);
      }

      await withTimeout(
        api.sendPrompt({
          agentId: targetAgentId,
          prompt: finalPrompt,
          ...(attachmentPaths.length > 0 ? { attachmentPaths, attachmentNames } : {}),
          clientNonce: generateNonce(),
        }),
        SEND_TIMEOUT_MS,
        bi('发送超时，请检查网络或 Host 连接后重试', 'Send timed out. Please check Host connection and retry.', lang),
      );

      recordBotUsage(targetAgentId);
      setPrompt('');
      setPicks([]);
      setStatusMsg(null);
      setChatExpanded(true);
      void openChat(targetAgentId);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : bi('发送失败，请重试', 'Send failed, please retry', lang);
      setStatusMsg({ tone: 'error', text: msg });
    } finally {
      setSending(false);
    }
  };

  const canSubmit = Boolean((prompt.trim() || picks.length > 0) && targetAgentId && !sending);

  return (
    <div
      data-testid="spotlight-shell"
      className={`h-screen w-screen flex flex-col items-center justify-start p-3 bg-transparent select-none overflow-hidden ${
        isDragging ? 'cursor-grabbing' : ''
      }`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (pickerOpen) {
            setPickerOpen(false);
            requestAnimationFrame(() => inputRef.current?.focus());
          } else {
            dismissSpotlight();
          }
          return;
        }
        if (
          e.key === 'Tab' &&
          !e.nativeEvent.isComposing &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !pickerOpen &&
          sortedAgents.length > 1
        ) {
          e.preventDefault();
          cycleBot(e.shiftKey ? -1 : 1);
        }
      }}
    >
      <form
        data-testid="spotlight-drag-handle"
        onSubmit={handleSubmit}
        onPointerDown={handleCardPointerDown}
        onPointerMove={handleCardPointerMove}
        onPointerUp={finishCardDrag}
        onPointerCancel={finishCardDrag}
        className={`w-full max-w-[616px] rounded-[22px] bg-[#FFFFFF] dark:bg-[#1C1C1F] text-[var(--rok-text-primary)] shadow-[0_14px_38px_rgba(0,0,0,0.22),0_2px_6px_rgba(0,0,0,0.08)] border border-black/[0.08] dark:border-white/[0.12] px-4 pt-3 pb-2.5 flex flex-col gap-2 ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        } ${chatExpanded ? 'max-h-[476px]' : ''}`}
      >
        {/* Inline Expandable Transcript Header & Messages */}
        {chatExpanded && (
          <div data-testid="spotlight-transcript" className="flex flex-col gap-2 pb-2 border-b border-[var(--rok-border-subtle)] min-h-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[12.5px] font-semibold truncate">{selectedAgent?.name || 'Bot'}</span>
                <span className="text-[10.5px] px-1.5 py-0.5 rounded-full bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-muted)]">
                  {bi('指点快问', 'Quick Ask', lang)}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0" data-no-drag="true">
                <button
                  type="button"
                  data-testid="spotlight-reset-chat-btn"
                  title={bi('收起并重新提问', 'Reset view', lang)}
                  onClick={() => {
                    setChatExpanded(false);
                    setSessionStartSeq(0);
                    requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                  className="h-6 px-2 rounded-full hover:bg-[var(--rok-bg-surface-2)] text-[11px] text-[var(--rok-text-secondary)] flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{bi('收起', 'Collapse', lang)}</span>
                </button>
                <button
                  type="button"
                  data-testid="spotlight-open-main-btn"
                  onClick={openInMainWindow}
                  className="h-6 px-2 rounded-full bg-[var(--rok-bg-surface-2)] hover:bg-[var(--rok-bg-surface-3)] text-[11px] font-medium text-[var(--rok-text-primary)] flex items-center gap-1 cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>{bi('在主窗口打开', 'Open in Main', lang)}</span>
                </button>
              </div>
            </div>

            <div className="max-h-[280px] overflow-y-auto space-y-2 pr-1 select-text cursor-auto" data-no-drag="true">
              {inlineEntries.length === 0 ? (
                <div className="flex items-center gap-2 text-[12px] text-[var(--rok-text-muted)] py-3 px-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{bi('正在等待回复…', 'Waiting for reply…', lang)}</span>
                </div>
              ) : (
                <>
                  {inlineEntries.map((entry, idx) => {
                    const role = (entry as { role?: string }).role === 'user' ? 'user' : 'assistant';
                    const content = extractEntryText(entry);
                    return (
                      <div
                        key={(entry as { id?: string }).id ?? idx}
                        className={`flex ${role === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[88%] rounded-[14px] px-3 py-1.5 text-[12.5px] leading-relaxed ${
                            role === 'user'
                              ? 'bg-[var(--rok-accent)] text-[var(--rok-accent-text)] whitespace-pre-wrap'
                              : 'bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-primary)]'
                          }`}
                        >
                          {role === 'user' ? content : <MarkdownContent content={content} />}
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
              <div ref={transcriptEndRef} />
            </div>
          </div>
        )}

        {/* Selected Screen Picks Thumbnail Strip */}
        {picks.length > 0 && (
          <div data-testid="spotlight-picks-strip" data-no-drag="true" className="flex items-center gap-2 overflow-x-auto pb-1">
            {picks.map((p) => (
              <div
                key={p.pickId}
                data-testid={`spotlight-pick-chip-${p.pickId}`}
                className="relative group shrink-0 flex items-center gap-2 pr-2 pl-1 py-1 rounded-[12px] bg-[var(--rok-bg-surface-2)] border border-[var(--rok-border-subtle)] max-w-[220px]"
              >
                <img
                  src={`data:image/png;base64,${p.screenshot.base64}`}
                  alt=""
                  className="w-10 h-10 rounded-[8px] object-cover border border-black/10 shrink-0 bg-black/10"
                />
                <div className="min-w-0 flex flex-col">
                  <span className="text-[11px] font-semibold text-[var(--rok-text-primary)] truncate">
                    {p.target?.appName || bi('屏幕选区', 'Screen pick', lang)}
                  </span>
                  <span className="text-[10px] text-[var(--rok-text-muted)] truncate">
                    {p.target?.label || `${Math.round(p.rect.width)}×${Math.round(p.rect.height)}`}
                  </span>
                </div>
                <button
                  type="button"
                  data-testid={`spotlight-pick-remove-${p.pickId}`}
                  aria-label={bi('移除选区', 'Remove pick', lang)}
                  onClick={() => removePick(p.pickId)}
                  className="w-5 h-5 rounded-full bg-black/60 hover:bg-black text-white flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Main Composer Row */}
        <div className="flex items-center gap-3">
          <div className="shrink-0 flex items-center justify-center pointer-events-none">
            <RokBotLivingAvatar
              id={selectedAgent?.id ?? 'spotlight-bot'}
              name={selectedAgent?.name ?? 'RokBot'}
              avatarColor={selectedAgent?.avatarColor}
              avatarShape={selectedAgent?.avatarShape}
              avatarStyle={selectedAgent?.avatarStyle}
              avatarUrl={selectedAgent?.avatarUrl}
              size={34}
              livingState={sending ? 'thinking' : 'idle'}
              idleAnimated={true}
            />
          </div>

          <input
            ref={inputRef}
            type="text"
            autoFocus
            data-testid="spotlight-prompt-input"
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (statusMsg?.tone === 'error') {
                setStatusMsg(null);
              }
            }}
            placeholder={
              picks.length > 0
                ? bi(`针对已选屏幕向 ${selectedAgent?.name || 'Bot'} 提问…`, `Ask ${selectedAgent?.name || 'Bot'} about this…`, lang)
                : bi(`悬停/框选屏幕，或直接问 ${selectedAgent?.name || 'Bot'}…`, `Point on screen or ask ${selectedAgent?.name || 'Bot'}…`, lang)
            }
            className="flex-1 min-w-0 h-10 bg-transparent text-[15px] text-[var(--rok-text-primary)] placeholder:text-[var(--rok-text-muted)] outline-none cursor-text select-text"
          />

          <button
            type="submit"
            data-testid="spotlight-send-btn"
            disabled={!canSubmit}
            aria-label={bi('发送', 'Send', lang)}
            className="w-9 h-9 rounded-full bg-[var(--rok-accent)] text-[var(--rok-accent-text)] flex items-center justify-center disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-transform active:scale-95"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUp className="w-4 h-4" />}
          </button>
        </div>

        {/* Inline Status / Feedback Row */}
        {statusMsg && (
          <div
            data-testid={statusMsg.tone === 'error' ? 'spotlight-error' : 'spotlight-status'}
            className={`px-2.5 py-1.5 rounded-[10px] text-[12px] flex items-center gap-1.5 ${
              statusMsg.tone === 'error'
                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                : statusMsg.tone === 'sent'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-secondary)]'
            }`}
          >
            {statusMsg.tone === 'error' && <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
            {statusMsg.tone === 'sending' && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
            {statusMsg.tone === 'sent' && <Check className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">{statusMsg.text}</span>
          </div>
        )}

        {/* Bottom Toolbar */}
        <div className="pt-2 border-t border-[var(--rok-border-subtle)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0" data-no-drag="true">
            <button
              type="button"
              data-testid="spotlight-agent-select"
              onClick={() => setPickerOpen((v) => !v)}
              className="h-7 px-2.5 rounded-full bg-[var(--rok-bg-surface-2)] hover:bg-[var(--rok-bg-surface-3)] text-[12px] font-medium text-[var(--rok-text-primary)] flex items-center gap-1.5 cursor-pointer max-w-[180px]"
            >
              <span className="truncate">{selectedAgent?.name || bi('选择 Bot', 'Select Bot', lang)}</span>
              <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-[var(--rok-text-muted)] transition-transform ${pickerOpen ? 'rotate-180' : ''}`} />
            </button>

            {getDesktopBridge()?.screenPick && (
              <button
                type="button"
                data-testid="spotlight-pick-toggle-btn"
                onClick={toggleScreenPick}
                title={bi('指点/框选屏幕区域', 'Pick screen element or region', lang)}
                className={`h-7 px-2.5 rounded-full text-[11.5px] font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                  pickModeActive
                    ? 'bg-[var(--rok-accent)] text-[var(--rok-accent-text)]'
                    : 'bg-[var(--rok-bg-surface-2)] hover:bg-[var(--rok-bg-surface-3)] text-[var(--rok-text-secondary)]'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5 shrink-0" />
                <span>{pickModeActive ? bi('选屏中', 'Picking', lang) : bi('指点屏幕', 'Point', lang)}</span>
              </button>
            )}

            {switchedFlash && (
              <span
                data-testid="spotlight-bot-switch-flash"
                className="text-[11px] font-medium text-[var(--rok-accent)] px-1.5 truncate"
              >
                → {switchedFlash}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[var(--rok-text-muted)] shrink-0">
            <span className="hidden sm:inline pointer-events-none">
              {bi('Tab 切 Bot · ↵ 发送 · Esc 关闭', 'Tab Bot · ↵ Send · Esc Close', lang)}
            </span>
            <button
              type="button"
              data-testid="spotlight-close-btn"
              data-no-drag="true"
              title={bi('关闭', 'Close', lang)}
              onClick={dismissSpotlight}
              className="w-6 h-6 rounded-full hover:bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-secondary)] flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </form>

      {/* Expandable Inline Bot Picker */}
      {pickerOpen && (
        <div
          data-testid="spotlight-agent-picker"
          role="listbox"
          className="mt-2 w-full max-w-[616px] rounded-[18px] bg-[#FFFFFF] dark:bg-[#1C1C1F] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_12px_32px_rgba(0,0,0,0.16)] p-2 max-h-[208px] overflow-y-auto grid grid-cols-2 gap-1"
        >
          {sortedAgents.map((a) => {
            const selected = a.id === targetAgentId;
            return (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  setTargetAgentId(a.id);
                  setPickerOpen(false);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
                className={`flex items-center gap-2 px-2.5 py-2 rounded-[12px] text-left text-[12.5px] cursor-pointer transition-colors ${
                  selected
                    ? 'bg-[var(--rok-bg-surface-2)] font-semibold text-[var(--rok-text-primary)]'
                    : 'text-[var(--rok-text-secondary)] hover:bg-[var(--rok-bg-surface-2)]/75 hover:text-[var(--rok-text-primary)]'
                }`}
              >
                <span className="shrink-0 flex items-center justify-center">
                  <RokBotLivingAvatar
                    id={a.id}
                    name={a.name}
                    avatarColor={a.avatarColor}
                    avatarShape={a.avatarShape}
                    avatarStyle={a.avatarStyle}
                    avatarUrl={a.avatarUrl}
                    size={22}
                    livingState="idle"
                    idleAnimated={false}
                  />
                </span>
                <span className="flex-1 min-w-0 truncate">{a.name}</span>
                {selected && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--rok-accent)]" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
