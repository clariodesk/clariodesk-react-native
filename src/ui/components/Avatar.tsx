/**
 * Support avatar — an accent circle with a drawn chat-bubble glyph, or the
 * agent's initials when a display name is known (so replies feel human), plus
 * an optional presence dot and a muted variant for settled rows.
 *
 * Zero-dep: no icon library and no gradient package — the "gradient" is a
 * translucent top-half highlight overlay, and the glyph is drawn with Views
 * (same approach as the composer's `AttachGlyph`).
 */
import * as React from 'react';
import { Text, View } from 'react-native';

import { useTheme } from '../context';

const ONLINE_GREEN = '#34C759';

function initialsOf(name: string): string | null {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase());
  return parts.length > 0 ? parts.join('') : null;
}

export function Avatar({
  size = 34,
  isBug = false,
  name,
  online = false,
  muted = false,
}: {
  size?: number;
  isBug?: boolean;
  /** Agent display name — when present the avatar shows initials ("DP"). */
  name?: string | null;
  /** Renders a presence dot pinned to the bottom-right edge when true. */
  online?: boolean;
  /** Dims the avatar to the neutral surface (resolved inbox rows). */
  muted?: boolean;
}): React.ReactElement {
  const theme = useTheme();
  const tint = isBug ? theme.error : theme.primary;
  const bg = muted ? theme.componentBackground : tint;
  const fg = muted
    ? theme.secondaryText
    : theme.onColorFor(tint, theme.onPrimary);
  const initials = name != null ? initialsOf(name) : null;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bg,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        {/* Flat accent fill — RN has no zero-dep gradient, and faked highlight
            bands leave a visible seam, so flat is the premium choice here. */}
        {initials != null ? (
          <Text
            style={{
              fontSize: size * 0.38,
              fontWeight: '600',
              color: fg,
              fontFamily: theme.fontFamily,
            }}
          >
            {initials}
          </Text>
        ) : isBug ? (
          <BugGlyph size={size} color={fg} />
        ) : (
          <ChatGlyph size={size} color={fg} />
        )}
      </View>
      {online ? (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: size * 0.3,
            height: size * 0.3,
            borderRadius: size * 0.15,
            backgroundColor: ONLINE_GREEN,
            borderWidth: 2,
            borderColor: theme.background,
          }}
        />
      ) : null}
    </View>
  );
}

/** Speech bubble with a small tail, drawn with plain Views. */
function ChatGlyph({ size, color }: { size: number; color: string }): React.ReactElement {
  const w = size * 0.48;
  const h = size * 0.36;
  return (
    <View style={{ width: w, height: h + size * 0.1 }}>
      <View style={{ width: w, height: h, borderRadius: size * 0.12, backgroundColor: color }} />
      <View
        style={{
          position: 'absolute',
          left: w * 0.16,
          top: h - 1,
          width: 0,
          height: 0,
          borderLeftWidth: size * 0.09,
          borderRightWidth: size * 0.09,
          borderTopWidth: size * 0.12,
          borderLeftColor: 'transparent',
          borderRightColor: 'transparent',
          borderTopColor: color,
        }}
      />
    </View>
  );
}

/** Bug: a dome body + head dot + centre seam, drawn with plain Views. */
function BugGlyph({ size, color }: { size: number; color: string }): React.ReactElement {
  const w = size * 0.42;
  const h = size * 0.34;
  return (
    <View style={{ alignItems: 'center' }}>
      <View
        style={{
          width: w * 0.5,
          height: w * 0.22,
          borderTopLeftRadius: w * 0.25,
          borderTopRightRadius: w * 0.25,
          backgroundColor: color,
          marginBottom: 1,
        }}
      />
      <View
        style={{
          width: w,
          height: h,
          borderRadius: w * 0.5,
          backgroundColor: color,
          alignItems: 'center',
          overflow: 'hidden',
        }}
      />
    </View>
  );
}

/** Apply an alpha to a hex/rgb colour string for the tinted avatar background. */
export function withAlpha(color: string, alpha: number): string {
  const s = color.trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('');
    }
    if (hex.length >= 6) {
      const n = parseInt(hex.slice(0, 6), 16);
      const r = (n >> 16) & 0xff;
      const g = (n >> 8) & 0xff;
      const b = n & 0xff;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m && m[1] != null) {
    const parts = m[1].split(',').map((p) => parseFloat(p.trim()));
    return `rgba(${Math.round(parts[0] ?? 0)}, ${Math.round(
      parts[1] ?? 0
    )}, ${Math.round(parts[2] ?? 0)}, ${alpha})`;
  }
  return s;
}
