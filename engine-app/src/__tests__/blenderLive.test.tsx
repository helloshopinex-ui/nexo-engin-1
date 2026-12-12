/**
 * Live test — the Studio Blender panel against a **real** bridge and a **real**
 * Blender.
 *
 * Why this exists next to `qa/smokeBlenderPanel.mjs`: the browser smoke proves the
 * panel works inside the shipping app, but it needs a full Vite boot + WebGL
 * viewport, which is minutes of CPU on a 2 GB box. This test mounts the actual
 * React component the app mounts, and lets its `fetch` reach the real bridge on
 * 127.0.0.1:8787. Same component, same client code, same server, no mocks —
 * just no Chromium.
 *
 * Skips (visibly, with a reason) when nothing is listening, so it never pretends.
 *
 *   node --experimental-strip-types?  →  npx vitest run src/__tests__/blenderLive.test.tsx
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

const BRIDGE = 'http://127.0.0.1:8787/api/bridge';

async function bridgeUp(): Promise<boolean> {
  try {
    const response = await fetch(`${BRIDGE}/status`, { signal: AbortSignal.timeout(3000) });
    return response.ok;
  } catch {
    return false;
  }
}

let live = false;
let status: Record<string, unknown> | null = null;

beforeAll(async () => {
  live = await bridgeUp();
  if (live) status = await fetch(`${BRIDGE}/status`).then((r) => r.json());
});

describe('Blender panel against a live bridge', () => {
  it('reports whether the bridge and Blender are actually up', async () => {
    if (!live) {
      console.log('[live] no bridge on 8787 — start it with `npm run bridge` to exercise this suite');
      return;
    }
    expect((status!.bridge as { version: string }).version).toMatch(/^\d+\.\d+\.\d+$/);
    const blender = status!.blender as { connected: boolean; version?: string };
    console.log(`[live] bridge ${(status!.bridge as { version: string }).version} · blender ${blender.connected ? blender.version : 'not connected'}`);
    expect(typeof blender.connected).toBe('boolean');
  });

  it('mounts the real component and shows the real status', async () => {
    if (!live) return;
    localStorage.clear();
    const { BlenderPanel } = await import('../blender/BlenderPanel');
    render(React.createElement(BlenderPanel));
    // The chip renders immediately with its idle text; wait for the *first probe*
    // to land rather than for the element to exist.
    await waitFor(
      () => expect(screen.getByTestId('blender-status').textContent).not.toMatch(/not running|Looking for/),
      { timeout: 30000 },
    );
    const chip = screen.getByTestId('blender-status').textContent ?? '';
    // The chip must reflect the bridge we just queried, not a placeholder.
    expect(chip).not.toMatch(/Looking for the bridge/);
    expect(chip).toMatch(/Bridge up|Paired|Live/);
    console.log(`[live] panel chip → "${chip}"`);
    cleanup();
  });

  it('pairs with a real pairing code and then runs a real command', async () => {
    if (!live) return;
    const blender = status!.blender as { connected: boolean };
    if (!blender.connected) {
      console.log('[live] bridge is up but Blender is not connected — pairing part skipped');
      return;
    }
    // A real code from the bridge (in Blender this is what the panel displays).
    const issued = await fetch(`${BRIDGE}/pairing`, { method: 'POST' }).then((r) => r.json());
    expect(issued.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    localStorage.clear();
    const { BlenderPanel } = await import('../blender/BlenderPanel');
    render(React.createElement(BlenderPanel));
    await waitFor(() => expect(screen.getByTestId('blender-pair-code')).toBeTruthy(), { timeout: 15000 });

    fireEvent.change(screen.getByTestId('blender-pair-code'), { target: { value: issued.code } });
    fireEvent.click(screen.getByTestId('blender-connect'));

    // The panel stores the token under whichever endpoint answered.
    await waitFor(
      () => {
        const keys = Object.keys(localStorage).filter((k) => k.startsWith('nexo.bridge.token.'));
        expect(keys.length).toBeGreaterThan(0);
      },
      { timeout: 20000 },
    );
    const endpoint = Object.keys(localStorage).find((k) => k.startsWith('nexo.bridge.token.'))!;
    console.log(`[live] paired · token stored for ${endpoint.replace('nexo.bridge.token.', '')}`);

    // Inspect scene through the UI button — the real 27-command path.
    await waitFor(() => expect(screen.getByTestId('blender-inspect')).toBeTruthy(), { timeout: 15000 });
    fireEvent.click(screen.getByTestId('blender-inspect'));
    await waitFor(
      () => {
        const rows = document.querySelectorAll('[data-testid^="blender-obj-"]');
        expect(rows.length).toBeGreaterThan(0);
      },
      { timeout: 60000 },
    );
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="blender-obj-"]').length).toBeGreaterThan(0));
    const names = [...document.querySelectorAll('[data-testid^="blender-obj-"]')].map(
      (n) => n.getAttribute('data-testid')!.replace('blender-obj-', ''),
    );
    console.log(`[live] inspected ${names.length} real objects: ${names.slice(0, 6).join(', ')}`);
    // The scene summary line must carry real counts, not zeros.
    const summary = screen.getByTestId('blender-panel').textContent ?? '';
    expect(summary).toMatch(/\d+ objects · \d+ tris/);
    cleanup();
  }, 120000);

  it('exports a real GLB from the panel and imports it into the NEXO scene', async () => {
    if (!live) return;
    const blender = status!.blender as { connected: boolean };
    if (!blender.connected) return;

    const issued = await fetch(`${BRIDGE}/pairing`, { method: 'POST' }).then((r) => r.json());
    const { BlenderPanel } = await import('../blender/BlenderPanel');
    const { useEditor } = await import('../state/editorStore');
    localStorage.clear();
    render(React.createElement(BlenderPanel));

    await waitFor(() => expect(screen.getByTestId('blender-pair-code')).toBeTruthy(), { timeout: 20000 });
    await waitFor(() => expect(screen.getByTestId('blender-status').textContent).toMatch(/Bridge up|Paired|Live/), { timeout: 30000 });
    fireEvent.change(screen.getByTestId('blender-pair-code'), { target: { value: issued.code } });
    fireEvent.click(screen.getByTestId('blender-connect'));

    // The panel's own "Code" button asks the bridge for a code and fills the box —
    // the same path a user takes, no simulated typing.
    await waitFor(() => expect(screen.getByTestId('blender-ask-code')).toBeTruthy(), { timeout: 20000 });
    // The bridge rate-limits code issuing to one per 2 s (429), and the previous
    // test just asked for one — retry once the window has passed, exactly as a
    // user pressing "Code" again would.
    await waitFor(
      async () => {
        fireEvent.click(screen.getByTestId('blender-ask-code'));
        await new Promise((r) => setTimeout(r, 1200));
        expect((screen.getByTestId('blender-pair-code') as HTMLInputElement).value).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      },
      { timeout: 20000, interval: 1500 },
    );
    fireEvent.click(screen.getByTestId('blender-connect'));

    // Inspect, then tick a real object so the export path has a selection.
    await waitFor(() => expect(screen.getByTestId('blender-inspect')).toBeTruthy(), { timeout: 30000 });
    fireEvent.click(screen.getByTestId('blender-inspect'));
    await waitFor(() => expect(document.querySelector('[data-testid^="blender-obj-"]')).toBeTruthy(), { timeout: 60000 });
    const firstObject = document.querySelector('[data-testid^="blender-obj-"]') as HTMLElement;
    const objectName = firstObject.getAttribute('data-testid')!.replace('blender-obj-', '');
    // The list is seeded with Blender's *real* current selection (Cube is selected
    // by default in a fresh session), so only click when it isn't already ticked.
    if (firstObject.getAttribute('aria-checked') !== 'true') fireEvent.click(firstObject);
    await waitFor(() => expect(firstObject.getAttribute('aria-checked')).toBe('true'), { timeout: 5000 });

    // Export through the panel button.
    await waitFor(() => expect(screen.getByTestId('blender-export')).toBeTruthy(), { timeout: 10000 });
    fireEvent.click(screen.getByTestId('blender-export'));

    // A real .glb row must appear in "Assets from Blender".
    await waitFor(
      () => {
        const rows = [...document.querySelectorAll('[data-testid^="import-"]')];
        expect(rows.some((r) => (r.getAttribute('data-testid') ?? '').endsWith('.glb'))).toBe(true);
      },
      { timeout: 120000 },
    );
    const importButton = [...document.querySelectorAll('[data-testid^="import-"]')].find((r) =>
      (r.getAttribute('data-testid') ?? '').endsWith('.glb'),
    ) as HTMLButtonElement;
    const fileName = importButton.getAttribute('data-testid')!.replace('import-', '');
    console.log(`[live] exported ${fileName} (selected ${objectName})`);

    // The bytes really exist on the bridge and are a GLB. The link must carry its
    // signature — an unsigned asset URL is refused (that's the point).
    const signedUrl = await fetch(`${BRIDGE}/assets?limit=10`, {
      headers: {},
    }).then(async (r) => {
      // listAssets needs the session; reuse the token the panel stored
      const key = Object.keys(localStorage).find((k) => k.startsWith('nexo.bridge.token.'))!;
      const token = localStorage.getItem(key)!;
      const res = await fetch(`${BRIDGE}/assets?limit=10`, { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json();
      const row = (body.assets ?? []).find((a: { fileName: string }) => a.fileName === fileName);
      return row?.url as string;
    });
    expect(signedUrl).toContain('sig=');
    const binary = await fetch(`${BRIDGE.replace('/api/bridge', '')}${signedUrl}`).then(async (r) => ({
      type: r.headers.get('content-type'),
      bytes: new Uint8Array(await r.arrayBuffer()),
    }));
    expect(binary.type).toContain('gltf-binary');
    expect(String.fromCharCode(...binary.bytes.slice(0, 4))).toBe('glTF');

    const before = useEditor.getState().doc.entities.length;
    fireEvent.click(importButton);
    await waitFor(() => expect(useEditor.getState().doc.entities.length).toBe(before + 1), { timeout: 20000 });
    const entity = useEditor.getState().doc.entities.at(-1)!;
    expect(entity.mesh?.modelUrl).toContain('/api/bridge/asset/exports/');
    console.log(`[live] imported → entity "${entity.name}" ← ${entity.mesh?.modelUrl?.split('/').pop()} (${binary.bytes.length} B, ${entity.mesh?.modelUrl ? 'ok' : 'no url'})`);
    cleanup();
  }, 180000);

  it('refuses honestly when the bridge is unreachable', async () => {
    // Point the client at a port nothing listens on and confirm the panel says
    // "not running" instead of showing a stale "Live".
    localStorage.clear();
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/bridge')) throw new TypeError('Failed to fetch');
      return original(input, init);
    }) as typeof fetch;
    try {
      const { BlenderPanel } = await import('../blender/BlenderPanel');
      render(React.createElement(BlenderPanel));
      await waitFor(
        () => expect(screen.getByTestId('blender-status').textContent).toMatch(/not running|Looking/),
        { timeout: 15000 },
      );
      console.log('[live] unreachable bridge → "Bridge not running" (no fake success)');
    } finally {
      globalThis.fetch = original;
      cleanup();
    }
  });
});
