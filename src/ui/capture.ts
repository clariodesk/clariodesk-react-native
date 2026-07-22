/**
 * Screenshot capture for the bug-report flow.
 *
 * `react-native-view-shot` is an **optional peer** — probed via a guarded
 * `require` (the same fallback pattern as `device-key/index.ts` for the native
 * key module). Present (bare app w/ the dep linked, or Expo Go, which bundles
 * it) → capture a JPEG of the current screen. Absent → return null; the bug
 * screen simply shows no preview tile. Never throws.
 *
 * Captured at invoke time (before the SDK presents its own UI) so the launcher /
 * modal is never in frame. Platform views (WebView / maps / native video) render
 * black — a known industry-wide limit, documented not fixed (§9).
 *
 * The returned attachment is a plain image; JPEG normalization (≤2048px, q0.85)
 * happens downstream in the core's `uploadOne` when an `imageNormalizer` is
 * configured — no need to normalize here.
 */
import type { OutgoingAttachment } from '../core/models';

interface ViewShotModule {
  captureScreen?: (opts: {
    format: 'jpg' | 'png';
    quality: number;
    result: 'tmpfile' | 'base64' | 'data-uri';
  }) => Promise<string>;
}

function tryLoadViewShot(): ViewShotModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('react-native-view-shot') as
      | ViewShotModule
      | { default?: ViewShotModule };
    // Some bundlers wrap the CJS export under `default`.
    const resolved =
      typeof (mod as ViewShotModule).captureScreen === 'function'
        ? (mod as ViewShotModule)
        : ((mod as { default?: ViewShotModule }).default ?? null);
    return resolved ?? null;
  } catch {
    return null;
  }
}

/**
 * Capture the current screen as an `OutgoingAttachment`, or null when the
 * optional `react-native-view-shot` peer isn't installed or the capture fails.
 */
export async function tryCaptureScreen(): Promise<OutgoingAttachment | null> {
  const mod = tryLoadViewShot();
  if (mod?.captureScreen == null) return null;
  try {
    const uri = await mod.captureScreen({
      format: 'jpg',
      quality: 0.85,
      result: 'tmpfile',
    });
    if (!uri) return null;
    return {
      uri,
      mime: 'image/jpeg',
      kind: 'image',
      filename: 'screenshot.jpg',
    };
  } catch {
    return null;
  }
}
