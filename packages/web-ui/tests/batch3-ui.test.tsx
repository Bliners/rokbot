import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_SPOTLIGHT_SHORTCUT, ShortcutRecorder } from '../src/components/settings/ShortcutRecorder';
import { CanvasViewerModal } from '../src/components/canvas/CanvasViewerModal';
import { PopoutWorkbenchShell } from '../src/components/workspace/PopoutWorkbenchShell';
import { api } from '../src/transport';
import { DESKTOP_BRIDGE_VERSION } from '../src/transport/desktop-bridge';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Batch 3: ShortcutRecorder', () => {
  it('records modifier+key combinations, cancels on Esc, and resets to default', () => {
    const onChange = vi.fn();
    render(
      <ShortcutRecorder
        testId="rec"
        value="CmdOrCtrl+Shift+Space"
        defaultValue={DEFAULT_SPOTLIGHT_SHORTCUT}
        lang="en"
        onChange={onChange}
      />,
    );

    // Enter recording mode & press Escape -> cancels without calling onChange
    fireEvent.click(screen.getByTestId('rec'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onChange).not.toHaveBeenCalled();

    // Record Meta+Shift+K -> CmdOrCtrl+Shift+K
    fireEvent.click(screen.getByTestId('rec'));
    fireEvent.keyDown(window, { key: 'k', metaKey: true, shiftKey: true });
    expect(onChange).toHaveBeenCalledWith('CmdOrCtrl+Shift+K');
  });

  it('resets custom shortcut back to default', () => {
    const onChange = vi.fn();
    render(
      <ShortcutRecorder
        testId="rec-reset"
        value="CmdOrCtrl+Alt+P"
        defaultValue={DEFAULT_SPOTLIGHT_SHORTCUT}
        lang="en"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('rec-reset-reset'));
    expect(onChange).toHaveBeenCalledWith(DEFAULT_SPOTLIGHT_SHORTCUT);
  });
});

describe('Batch 3: CanvasViewerModal missing connector banner & annotations', () => {
  it('shows missing connector banner and sends pin feedback to Bot', async () => {
    vi.spyOn(api, 'getCanvas').mockResolvedValue({
      canvas: {
        id: 'cnv-12345678',
        title: 'Team Ops',
        html: '<div>Hello Canvas</div>',
        visibility: 'private',
        version: 1,
        requiredConnectors: ['slack'],
      },
    } as never);
    vi.spyOn(api, 'listConnectors').mockResolvedValue([] as never);
    vi.spyOn(api, 'listCanvasAnnotations').mockResolvedValue([] as never);
    const createAnn = vi.spyOn(api, 'createCanvasAnnotation').mockResolvedValue({
      ok: true,
      sentToBot: true,
      annotation: {
        id: 'cann-1',
        canvasId: 'cnv-12345678',
        userId: 'u1',
        xPct: 50,
        yPct: 50,
        selector: '',
        comment: 'Adjust header color',
        status: 'open',
        createdAtMs: Date.now(),
      },
    } as never);

    render(
      <CanvasViewerModal
        open
        canvasId="cnv-12345678"
        initialTitle="Team Ops"
        initialHtml="<div>Hello Canvas</div>"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('canvas-missing-connector-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('canvas-missing-connector-banner').textContent).toContain('slack');

    fireEvent.click(screen.getByTestId('canvas-annotate-toggle-btn'));
    const overlay = screen.getByTestId('canvas-annotation-overlay');
    fireEvent.click(overlay, { clientX: 100, clientY: 100 });

    const input = screen.getByTestId('canvas-annotation-input');
    fireEvent.change(input, { target: { value: 'Adjust header color' } });
    fireEvent.click(screen.getByTestId('canvas-annotation-send-btn'));

    await waitFor(() => {
      expect(createAnn).toHaveBeenCalledWith(
        'cnv-12345678',
        expect.objectContaining({
          comment: 'Adjust header color',
          sendToBot: true,
        }),
      );
    });
  });
});

describe('Floating workbench shell (PopoutWorkbenchShell)', () => {
  it('toggles always-on-top pin state and switches between coding-workbench and agy-remote', async () => {
    const setAlwaysOnTop = vi.fn(async (v: boolean) => v);
    const getAlwaysOnTop = vi.fn(async () => true);
    const show = vi.fn(async () => {});
    (window as unknown as { rokbotDesktop?: unknown }).rokbotDesktop = {
      version: DESKTOP_BRIDGE_VERSION,
      window: { setAlwaysOnTop, getAlwaysOnTop, show },
    };

    render(<PopoutWorkbenchShell tabId="coding-workbench" />);
    expect(screen.getByTestId('workbench-popout-shell')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-popout-pin-btn'));
    await waitFor(() => {
      expect(setAlwaysOnTop).toHaveBeenCalledWith(false);
    });

    fireEvent.click(screen.getByTestId('workbench-popout-switch-agy'));
    expect(screen.getByTestId('workbench-popout-shell').textContent).toContain('Antigravity');

    fireEvent.click(screen.getByTestId('workbench-popout-main-btn'));
    expect(show).toHaveBeenCalledTimes(1);

    delete (window as unknown as { rokbotDesktop?: unknown }).rokbotDesktop;
  });
});
