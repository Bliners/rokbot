import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  Loader2,
  X,
} from 'lucide-react';
import { bi } from '@/lib/i18n';
import { generateNonce } from '@/stores/chat-store';
import { useRosterStore } from '@/stores/roster-store';
import { useSessionStore } from '@/stores/session-store';
import { api } from '@/transport';
import { getDesktopBridge } from '@/transport/desktop-bridge';
import { RokBotLivingAvatar } from '@/components/common/LivingAvatar';

const DRAG_THRESHOLD_PX = 4;
const SPOTLIGHT_WIDTH = 640;
const SPOTLIGHT_COMPACT_HEIGHT = 172;
const SPOTLIGHT_PICKER_HEIGHT = 396;
const SEND_TIMEOUT_MS = 12_000;
const BOT_USAGE_STORAGE_KEY = 'rokbot.desktopMount.usage.v1';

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

/**
 * Sleek Raycast/ChatGPT-style floating Quick Ask composer (Spotlight).
 * - Crisp solid surface (no muddy backdrop-blur rectangle on transparent Electron windows).
 * - Never vanishes when clicking outside into another app; closes via Esc, ×, shortcut, or after send.
 * - Whole card surface acts as a smooth drag handle (excluding interactive controls).
 * - Inline sending / sent / error feedback with timeout protection and non-blocking popout handoff.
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
  const [sending, setSending] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{
    tone: 'sending' | 'sent' | 'error';
    text: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const isDraggingRef = useRef(false);
  const didDragRef = useRef(false);
  const dragOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (dismissTimerRef.current !== null) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
    };
  }, [refreshHostContext, loadAgents, loadModelSummary]);

  useEffect(() => {
    void getDesktopBridge()?.spotlight?.resize?.(
      SPOTLIGHT_WIDTH,
      pickerOpen ? SPOTLIGHT_PICKER_HEIGHT : SPOTLIGHT_COMPACT_HEIGHT,
    );
  }, [pickerOpen]);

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

  const dismissSpotlight = () => {
    setPickerOpen(false);
    setStatusMsg(null);
    const bridge = getDesktopBridge();
    if (bridge?.window?.hideSpotlight) {
      void bridge.window.hideSpotlight();
    } else if (bridge?.hideSpotlight) {
      void bridge.hideSpotlight();
    } else if (typeof window !== 'undefined' && window.opener && typeof window.close === 'function') {
      window.close();
    }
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
      // ignore in synthetic environments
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
    if (!text || !targetAgentId || sending) return;
    setSending(true);
    setPickerOpen(false);
    setStatusMsg({
      tone: 'sending',
      text: bi(
        `正在发送给 ${selectedAgent?.name || 'Bot'}…`,
        `Sending to ${selectedAgent?.name || 'Bot'}…`,
        lang,
      ),
    });

    try {
      await withTimeout(
        api.sendPrompt({
          agentId: targetAgentId,
          prompt: text,
          clientNonce: generateNonce(),
        }),
        SEND_TIMEOUT_MS,
        bi('发送超时，请检查网络或 Host 连接后重试', 'Send timed out. Please check Host connection and retry.', lang),
      );

      recordBotUsage(targetAgentId);
      setPrompt('');
      setStatusMsg({
        tone: 'sent',
        text: bi('已发送 ✓ 正在打开会话…', 'Sent ✓ Opening chat…', lang),
      });

      const bridge = getDesktopBridge();
      if (bridge?.window?.openPopout) {
        void bridge.window.openPopout(targetAgentId);
      } else if (bridge?.openPopout) {
        void bridge.openPopout(targetAgentId);
      }

      if (dismissTimerRef.current !== null) {
        clearTimeout(dismissTimerRef.current);
      }
      dismissTimerRef.current = setTimeout(() => {
        dismissSpotlight();
      }, 180);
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

  return (
    <div
      data-testid="spotlight-shell"
      className={`h-screen w-screen flex flex-col items-center justify-start p-4 bg-transparent select-none overflow-hidden ${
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
        className={`w-full max-w-[608px] rounded-[22px] bg-[#FFFFFF] dark:bg-[#1C1C1F] text-[var(--rok-text-primary)] shadow-[0_14px_38px_rgba(0,0,0,0.18),0_2px_6px_rgba(0,0,0,0.06)] border border-black/[0.08] dark:border-white/[0.12] px-4 pt-3.5 pb-2.5 flex flex-col gap-2.5 ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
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
            placeholder={bi(
              `快速向 ${selectedAgent?.name || 'Bot'} 提问或下达指令…`,
              `Ask ${selectedAgent?.name || 'Bot'} anything…`,
              lang,
            )}
            className="flex-1 min-w-0 h-10 bg-transparent text-[15px] text-[var(--rok-text-primary)] placeholder:text-[var(--rok-text-muted)] outline-none cursor-text select-text"
          />

          <button
            type="submit"
            data-testid="spotlight-send-btn"
            disabled={!prompt.trim() || !targetAgentId || sending}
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
          <button
            type="button"
            data-testid="spotlight-agent-select"
            data-no-drag="true"
            onClick={() => setPickerOpen((v) => !v)}
            className="h-7 px-2.5 rounded-full bg-[var(--rok-bg-surface-2)] hover:bg-[var(--rok-bg-surface-3)] text-[12px] font-medium text-[var(--rok-text-primary)] flex items-center gap-1.5 cursor-pointer max-w-[200px]"
          >
            <span className="truncate">{selectedAgent?.name || bi('选择 Bot', 'Select Bot', lang)}</span>
            <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-[var(--rok-text-muted)] transition-transform ${pickerOpen ? 'rotate-180' : ''}`} />
          </button>

          <div className="flex items-center gap-2.5 text-[11px] text-[var(--rok-text-muted)]">
            <span className="hidden sm:inline pointer-events-none">
              {bi('↵ 发送 · Esc 关闭', '↵ Send · Esc Close', lang)}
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
          className="mt-2 w-full max-w-[608px] rounded-[18px] bg-[#FFFFFF] dark:bg-[#1C1C1F] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_12px_32px_rgba(0,0,0,0.16)] p-2 max-h-[208px] overflow-y-auto grid grid-cols-2 gap-1"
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
