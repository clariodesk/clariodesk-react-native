/**
 * Opt-in shake-to-report. `expo-sensors` is an
 * **optional peer**, probed via a guarded `require` (the `selectDeviceKey`
 * pattern). Enabled via `<ClarioDeskProvider shakeToReport>`.
 *
 * Behavior (shared with the Flutter/Swift shake): fire when the acceleration
 * magnitude crosses ~2.3g, with a 5s cooldown, suppressed while any ClarioDesk
 * screen is already presented (the provider owns that state). On trigger →
 * `openBugReport()` (which captures a screenshot, then presents).
 *
 * Note: shake does not fire on simulators (docs caveat). If the probe fails
 * (peer absent) the hook emits one `onDiagnostic` note and no-ops.
 */
import { useEffect, useRef } from 'react';

import { ClarioDeskCore } from '../core/clariodesk-core';
import { openBugReport } from './nav';

const SHAKE_THRESHOLD_G = 2.3;
const SHAKE_COOLDOWN_MS = 5000;
const UPDATE_INTERVAL_MS = 100;

interface AccelerometerData {
  x: number;
  y: number;
  z: number;
}
interface Accelerometer {
  setUpdateInterval(ms: number): void;
  addListener(cb: (data: AccelerometerData) => void): { remove(): void };
}

function tryLoadAccelerometer(): Accelerometer | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('expo-sensors') as { Accelerometer?: Accelerometer };
    return mod?.Accelerometer ?? null;
  } catch {
    return null;
  }
}

/**
 * Wire shake-to-report while `enabled`. `suppressed()` returns true when a
 * ClarioDesk screen is already up (so a shake inside our own UI is ignored).
 */
export function useShakeToReport(
  enabled: boolean,
  suppressed: () => boolean
): void {
  // Read the latest suppression predicate without re-subscribing the sensor.
  const suppressedRef = useRef(suppressed);
  suppressedRef.current = suppressed;

  useEffect(() => {
    if (!enabled) return;
    const accel = tryLoadAccelerometer();
    if (accel == null) {
      ClarioDeskCore.instance.reportUiDiagnostic(
        'shake_unavailable',
        'shakeToReport is enabled but the optional peer `expo-sensors` is not installed — shake detection is off.'
      );
      return;
    }

    let lastFired = 0;
    accel.setUpdateInterval(UPDATE_INTERVAL_MS);
    const sub = accel.addListener(({ x, y, z }) => {
      const magnitude = Math.sqrt(x * x + y * y + z * z);
      if (magnitude < SHAKE_THRESHOLD_G) return;
      if (suppressedRef.current()) return;
      const now = Date.now();
      if (now - lastFired < SHAKE_COOLDOWN_MS) return;
      lastFired = now;
      openBugReport();
    });
    return () => sub.remove();
  }, [enabled]);
}
