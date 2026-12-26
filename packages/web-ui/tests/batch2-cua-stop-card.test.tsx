import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CuaLiveStopCard } from '../src/components/chat/CuaLiveStopCard';
import { useUiStore } from '../src/stores/ui-store';
import { DESKTOP_BRIDGE_VERSION } from '../src/transport/desktop-bridge';

afterEach(() => {
  cleanup();
  useUiStore.setState({ cuaStatus: null });
  delete (window as unknown as { rokbotDesktop?: unknown }).rokbotDesktop;
});

describe('Batch 2: CuaLiveStopCard', () => {
  it('renders nothing when CUA driver is idle', () => {
    useUiStore.setState({ cuaStatus: null });
    const { container } = render(<CuaLiveStopCard />);
    expect(container.firstChild).toBeNull();
  });

  it('shows active task progress and calls emergencyStop on click', async () => {
    const stoppedSnapshot = {
      enabled: true,
      ready: true,
      running: false,
      activeTask: null,
      capabilities: [],
      displays: [],
      permissions: { screenRecording: true, accessibility: true },
    };
    const emergencyStop = vi.fn(async () => stoppedSnapshot);
    (window as unknown as { rokbotDesktop?: unknown }).rokbotDesktop = {
      version: DESKTOP_BRIDGE_VERSION,
      cua: { emergencyStop },
    };

    useUiStore.setState({
      cuaStatus: {
        enabled: true,
        ready: true,
        running: true,
        capabilities: [],
        displays: [],
        permissions: { screenRecording: true, accessibility: true },
        activeTask: {
          summary: 'Clicking submit button',
          stepIndex: 2,
          totalSteps: 4,
          startedAtMs: Date.now(),
        },
      } as never,
    });

    render(<CuaLiveStopCard />);
    expect(screen.getByTestId('cua-live-stop-card')).toBeTruthy();
    expect(screen.getByText('Clicking submit button')).toBeTruthy();
    expect(screen.getByText('2/4')).toBeTruthy();

    fireEvent.click(screen.getByTestId('cua-live-stop-btn'));
    await waitFor(() => {
      expect(emergencyStop).toHaveBeenCalledWith('user-stop-card');
    });
    expect(useUiStore.getState().cuaStatus?.running).toBe(false);
  });
});
