import React, { useEffect, useState } from 'react';
import { EyeOff, MessageSquare, Phone } from 'lucide-react';
import { bi } from '@/lib/i18n';
import { useRosterStore } from '@/stores/roster-store';
import { useSessionStore } from '@/stores/session-store';
import { getDesktopBridge, type DesktopCallBarState, type DesktopMountState } from '@/transport/desktop-bridge';
import { RokBotLivingAvatar } from '@/components/common/LivingAvatar';

/**
 * Frameless, non-activating, click-through desktop companion avatar ("Desktop Mount").
 * Displays the mounted Bot with an attached live voice capsule when a call is active.
 */
export const DesktopMountShell: React.FC = () => {
  const lang = useSessionStore((s) => s.lang);
  const hostSettings = useSessionStore((s) => s.hostSettings);
  const refreshHostContext = useSessionStore((s) => s.refreshHostContext);
  const agents = useRosterStore((s) => s.agents);
  const loadAgents = useRosterStore((s) => s.loadAgents);

  const [mountState, setMountState] = useState<DesktopMountState>({ visible: true });
  const [callState, setCallState] = useState<DesktopCallBarState>({ visible: false });
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    void Promise.all([refreshHostContext(), loadAgents()]);
    const bridge = getDesktopBridge();
    if (!bridge) return;
    void bridge.desktopMount?.getState().then(setMountState).catch(() => undefined);
    void bridge.callBar?.getState().then(setCallState).catch(() => undefined);
    const unsubMount = bridge.desktopMount?.onStateChanged(setMountState);
    const unsubCall = bridge.callBar?.onStateChanged(setCallState);
    return () => {
      unsubMount?.();
      unsubCall?.();
    };
  }, [refreshHostContext, loadAgents]);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.desktopMount) return;
    if (menuOpen) {
      void bridge.desktopMount.resize(220, 250);
      void bridge.desktopMount.setIgnoreMouse(false);
    } else if (callState.visible && callState.phase && callState.phase !== 'idle' && callState.phase !== 'ended') {
      void bridge.desktopMount.resize(220, 92);
    } else {
      void bridge.desktopMount.resize(92, 92);
    }
  }, [menuOpen, callState.visible, callState.phase]);

  const activeAgent =
    agents.find((a) => a.id === mountState.agentId) ??
    agents.find((a) => a.id === hostSettings.mainAgentId) ??
    agents.find((a) => !a.isGroup) ??
    null;

  const isCallActive =
    callState.visible &&
    (callState.phase === 'connecting' || callState.phase === 'live');

  const setInteractive = (interactive: boolean) => {
    const bridge = getDesktopBridge();
    if (!bridge?.desktopMount) return;
    void bridge.desktopMount.setIgnoreMouse(!interactive && !menuOpen);
  };

  const openMainChat = () => {
    const bridge = getDesktopBridge();
    if (activeAgent && bridge?.window?.openPopout) {
      void bridge.window.openPopout(activeAgent.id);
    } else {
      bridge?.window?.show?.();
      bridge?.window?.focus?.();
    }
    setMenuOpen(false);
  };

  const hideFromDesktop = () => {
    setMenuOpen(false);
    void getDesktopBridge()?.desktopMount?.hide();
  };

  const selectAgent = (agentId: string) => {
    setMenuOpen(false);
    void getDesktopBridge()?.desktopMount?.setAgent(agentId);
  };

  const avatarState = isCallActive
    ? callState.activity === 'agent-speaking'
      ? 'working'
      : 'idle'
    : 'idle';

  return (
    <div
      data-testid="desktop-mount-shell"
      className="h-screen w-screen bg-transparent select-none overflow-hidden flex items-center justify-center p-2"
    >
      <div
        className="relative flex flex-col items-center gap-2"
        onMouseEnter={() => setInteractive(true)}
        onMouseLeave={() => setInteractive(false)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuOpen((v) => !v);
        }}
      >
        <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="desktop-mount-avatar-btn"
          title={activeAgent?.name ?? 'RokBot'}
          onClick={() => {
            if (isCallActive) {
              void getDesktopBridge()?.callBar?.sendAction('focus-chat');
            } else {
              setMenuOpen((v) => !v);
            }
          }}
          className="relative rounded-full p-1 bg-[var(--rok-bg-card)]/90 border border-[var(--rok-border)] shadow-lg hover:scale-105 transition-transform cursor-pointer focus:outline-none"
        >
          <RokBotLivingAvatar
            id={activeAgent?.id ?? 'rokbot-mount'}
            name={activeAgent?.name ?? 'RokBot'}
            size={56}
            livingState={avatarState}
            idleAnimated={true}
          />
          {isCallActive && (
            <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-emerald-500 border-2 border-[var(--rok-bg-card)] flex items-center justify-center">
              <Phone className="w-2.5 h-2.5 text-white" />
            </span>
          )}
        </button>

        {isCallActive && !menuOpen && (
          <div className="px-2.5 py-1.5 rounded-full bg-[var(--rok-bg-card)]/95 border border-[var(--rok-border)] shadow-lg max-w-[130px]">
            <div className="text-[11px] font-medium text-[var(--rok-text-primary)] truncate">
              {callState.agentName || activeAgent?.name || 'RokBot'}
            </div>
            <div className="text-[10px] text-emerald-500 truncate">
              {callState.activity === 'caller-speaking'
                ? bi('正在聆听…', 'Listening…', lang)
                : callState.activity === 'agent-thinking'
                  ? bi('思考中…', 'Thinking…', lang)
                  : callState.activity === 'agent-speaking'
                    ? bi('正在回复…', 'Speaking…', lang)
                    : bi('通话中', 'In call', lang)}
            </div>
          </div>
        )}
        </div>

        {menuOpen && (
          <div
            data-testid="desktop-mount-menu"
            className="w-44 rounded-xl bg-[var(--rok-bg-card)]/95 border border-[var(--rok-border)] shadow-xl p-1.5 space-y-0.5 text-[12px]"
          >
            <button
              type="button"
              onClick={openMainChat}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-primary)] text-left"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>{bi('打开对话', 'Open chat', lang)}</span>
            </button>
            <div className="max-h-24 overflow-y-auto border-y border-[var(--rok-border-subtle)] my-1 py-1">
              {agents
                .filter((a) => !a.isGroup)
                .slice(0, 6)
                .map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => selectAgent(a.id)}
                    className={`w-full px-2 py-1 rounded-md text-left truncate hover:bg-[var(--rok-bg-surface-2)] ${
                      a.id === activeAgent?.id
                        ? 'font-semibold text-[var(--rok-accent)]'
                        : 'text-[var(--rok-text-secondary)]'
                    }`}
                  >
                    {a.name}
                  </button>
                ))}
            </div>
            <button
              type="button"
              onClick={hideFromDesktop}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--rok-bg-surface-2)] text-[var(--rok-text-secondary)] text-left"
            >
              <EyeOff className="w-3.5 h-3.5" />
              <span>{bi('从桌面隐藏', 'Hide from desktop', lang)}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
