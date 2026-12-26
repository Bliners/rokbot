import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, MessageSquare, Mic, MicOff, PhoneOff } from 'lucide-react';
import { bi } from '@/lib/i18n';
import { useSessionStore } from '@/stores/session-store';
import { getDesktopBridge, type DesktopCallBarState } from '@/transport/desktop-bridge';
import { RokBotLivingAvatar } from '@/components/common/LivingAvatar';

/**
 * Compact top-center floating call pill with live captions and click-through behavior.
 */
export const CallBarShell: React.FC = () => {
  const lang = useSessionStore((s) => s.lang);
  const [state, setState] = useState<DesktopCallBarState>({ visible: false });

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.callBar) return;
    void bridge.callBar.getState().then(setState).catch(() => undefined);
    const unsub = bridge.callBar.onStateChanged(setState);
    return () => unsub();
  }, []);

  if (!state.visible && state.phase !== 'live' && state.phase !== 'connecting') {
    return null;
  }

  const setInteractive = (interactive: boolean) => {
    void getDesktopBridge()?.callBar?.setInteractive(interactive);
  };

  const sendAction = (action: 'hangup' | 'toggle-mute' | 'focus-chat' | 'toggle-vision') => {
    void getDesktopBridge()?.callBar?.sendAction(action);
  };

  const statusText =
    state.phase === 'connecting'
      ? bi('正在连接…', 'Connecting…', lang)
      : state.activity === 'caller-speaking'
        ? bi('正在聆听…', 'Listening…', lang)
        : state.activity === 'agent-thinking'
          ? bi('思考中…', 'Thinking…', lang)
          : state.activity === 'agent-speaking'
            ? bi('正在回复…', 'Speaking…', lang)
            : bi('通话中', 'Live', lang);

  return (
    <div
      data-testid="call-bar-shell"
      className="h-screen w-screen bg-transparent flex flex-col items-center justify-start pt-2 px-3 select-none overflow-hidden"
    >
      <div
        onMouseEnter={() => setInteractive(true)}
        onMouseLeave={() => setInteractive(false)}
        className="flex items-center gap-2.5 px-3 py-1.5 rounded-full bg-[var(--rok-bg-card)]/95 border border-[var(--rok-border)] shadow-xl backdrop-blur-md"
      >
        <RokBotLivingAvatar
          id={state.agentId ?? 'rokbot-call'}
          name={state.agentName ?? 'RokBot'}
          size={28}
          livingState={state.activity === 'agent-speaking' ? 'working' : 'idle'}
          idleAnimated={true}
        />
        <div className="min-w-0 max-w-[130px]">
          <div className="text-[12px] font-semibold text-[var(--rok-text-primary)] truncate">
            {state.agentName || 'RokBot'}
          </div>
          <div className="text-[10px] text-emerald-500 truncate">{statusText}</div>
        </div>
        <div className="flex items-center gap-1 ml-1">
          <button
            type="button"
            title={state.muted ? bi('取消静音', 'Unmute', lang) : bi('静音', 'Mute', lang)}
            onClick={() => sendAction('toggle-mute')}
            className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              state.muted
                ? 'bg-amber-500/20 text-amber-500'
                : 'bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-primary)] hover:bg-[var(--rok-bg-surface-3)]'
            }`}
          >
            {state.muted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            title={
              state.screenVisionEnabled
                ? bi('关闭实时看屏幕', 'Disable screen vision', lang)
                : bi('开启实时看屏幕', 'Enable screen vision', lang)
            }
            onClick={() => sendAction('toggle-vision')}
            className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              state.screenVisionEnabled
                ? 'bg-[var(--rok-accent)]/20 text-[var(--rok-accent)]'
                : 'bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-secondary)] hover:bg-[var(--rok-bg-surface-3)]'
            }`}
          >
            {state.screenVisionEnabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            title={bi('回到对话', 'Open chat', lang)}
            onClick={() => sendAction('focus-chat')}
            className="w-7 h-7 rounded-full bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-primary)] hover:bg-[var(--rok-bg-surface-3)] flex items-center justify-center cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={bi('挂断', 'Hang up', lang)}
            onClick={() => sendAction('hangup')}
            className="w-7 h-7 rounded-full bg-rose-500 text-white hover:bg-rose-600 flex items-center justify-center cursor-pointer"
          >
            <PhoneOff className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {state.caption && (
        <div
          data-testid="call-bar-caption"
          className="mt-1.5 px-3 py-1 rounded-full bg-black/75 text-white text-[11px] max-w-[380px] truncate shadow-md pointer-events-none"
        >
          {state.caption}
        </div>
      )}
    </div>
  );
};
