/**
 * App-wide connection banner + per-conversation sync hint (parity with the
 * Flutter `CdConnectionBanner` / `CdSyncHint`). Thin full-width strips that
 * render nothing when there is nothing to show.
 */
import * as React from 'react';
import { Text, View } from 'react-native';

import { useConnection, useSync } from '../../hooks';
import { useStrings, useTheme } from '../context';

function StatusStrip({
  label,
  color,
  dot = true,
}: {
  label: string | null;
  color: string;
  dot?: boolean;
}): React.ReactElement | null {
  const theme = useTheme();
  if (label == null) return null;
  // Floating capsule (not a full-width strip) — parity with the Swift banner.
  return (
    <View accessibilityLiveRegion="polite" style={{ alignItems: 'center', paddingTop: 6 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: 999,
          backgroundColor: theme.componentBackground,
          borderWidth: theme.borderWidth,
          borderColor: theme.componentBorder,
        }}
      >
        {dot ? (
          <View
            style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, marginRight: 6 }}
          />
        ) : null}
        <Text style={{ color, fontSize: 12, fontWeight: '500', fontFamily: theme.fontFamily }}>
          {label}
        </Text>
      </View>
    </View>
  );
}

/** App-wide realtime connection banner. Silent while connecting/connected. */
export function ConnectionBanner(): React.ReactElement | null {
  const state = useConnection();
  const strings = useStrings();
  const theme = useTheme();

  let label: string | null = null;
  let isError = false;
  switch (state) {
    case 'reconnecting':
      label = strings.reconnectingStatus;
      break;
    case 'disconnected':
      label = strings.offlineStatus;
      break;
    case 'fatal':
      label = strings.sessionEndedStatus;
      isError = true;
      break;
    default:
      label = null; // connecting / connected — silent (loading UI covers it)
  }
  return (
    <StatusStrip label={label} color={isError ? theme.error : theme.secondaryText} />
  );
}

/** Per-conversation "Updating…" hint, shown while a thread reconciles. */
export function SyncHint({ ticketId }: { ticketId: string }): React.ReactElement | null {
  const state = useSync(ticketId);
  const strings = useStrings();
  const theme = useTheme();
  const label =
    state === 'recovering' || state === 'catchingUp' ? strings.updatingStatus : null;
  return <StatusStrip label={label} color={theme.secondaryText} />;
}
