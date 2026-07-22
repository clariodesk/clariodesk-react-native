/**
 * Theme tokens for the pre-built UI (parity with the Flutter `ClarioDeskTheme` /
 * `CdColors`).
 *
 * `ClarioDeskTheme` is the host-facing override surface — every colour field is
 * optional and unset fields derive from a light/dark default so a zero-config
 * install already reads as the host's chosen scheme. `ResolvedTheme` is the
 * non-null form the widgets actually read, produced by `resolveTheme`.
 *
 * RN has no `Theme.of(context)` to inherit from, so "derive from host" is
 * explicit-but-defaulted: the host passes its accent + a colour-scheme mode once
 * via the provider and we fill the rest from the matching default palette.
 */

export type ColorSchemeMode = 'light' | 'dark' | 'system';

/**
 * Host-facing theme overrides. Pass to `<ClarioDeskProvider theme={...} />`.
 * Every field is optional — unset fields fall back to the built-in light/dark
 * palette (selected by `mode`, or the OS scheme when `mode: 'system'`).
 */
export interface ClarioDeskTheme {
  /** Accent — send button, links, unread dot, own-message bubble. */
  primary?: string;
  /** Text/icon drawn on top of `primary`. */
  onPrimary?: string;
  /** Screen background. */
  background?: string;
  /** Body text. */
  primaryText?: string;
  /** Timestamps and metadata. */
  secondaryText?: string;
  /** Composer field + received-message bubbles. */
  componentBackground?: string;
  /** Dividers and input borders. */
  componentBorder?: string;
  /** Composer placeholder text. */
  placeholderText?: string;
  /** App-bar background. Defaults to `background`. */
  appBarBackground?: string;
  /** App-bar foreground. Defaults to `primaryText`. */
  appBarForeground?: string;
  /** Failed sends, bug-report accents. */
  error?: string;
  /** Corner radius threaded through bubbles, inputs, and cards. Default 14. */
  cornerRadius?: number;
  /** Border width for inputs and dividers. Default 1. */
  borderWidth?: number;
  /** Optional single font family applied to every text node (RN-only token). */
  fontFamily?: string;
  /** Which palette to derive unset fields from. Default `'system'`. */
  mode?: ColorSchemeMode;
}

/** Resolved, non-null tokens the widgets read. */
export interface ResolvedTheme {
  primary: string;
  onPrimary: string;
  background: string;
  primaryText: string;
  secondaryText: string;
  componentBackground: string;
  componentBorder: string;
  placeholderText: string;
  appBarBackground: string;
  appBarForeground: string;
  error: string;
  cornerRadius: number;
  borderWidth: number;
  fontFamily?: string;
  /**
   * WCAG-aware foreground for content drawn on `bg`: prefers `preferred`, but if
   * it fails 4.5:1 contrast falls back to black/white (whichever contrasts more).
   * Guards a pastel host accent that would otherwise yield unreadable text.
   */
  onColorFor(bg: string, preferred: string): string;
}

interface Palette {
  background: string;
  primaryText: string;
  secondaryText: string;
  componentBackground: string;
  componentBorder: string;
  placeholderText: string;
  error: string;
}

// Default light/dark palettes used to fill unset tokens. The accent defaults to
// a neutral blue but most hosts override `primary`.
const LIGHT: Palette = {
  background: '#FFFFFF',
  primaryText: '#1A1A1A',
  secondaryText: 'rgba(26,26,26,0.6)',
  componentBackground: '#F1F2F4',
  componentBorder: '#E2E4E8',
  placeholderText: 'rgba(26,26,26,0.4)',
  error: '#D92D20',
};

const DARK: Palette = {
  background: '#121316',
  primaryText: '#F2F3F5',
  secondaryText: 'rgba(242,243,245,0.6)',
  componentBackground: '#22242A',
  componentBorder: '#33363E',
  placeholderText: 'rgba(242,243,245,0.4)',
  error: '#F0635A',
};

const DEFAULT_PRIMARY = '#2F6BFF';
const DEFAULT_ON_PRIMARY = '#FFFFFF';

// — Colour parsing + WCAG contrast (zero-dep) ————————————————————————————

interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Parse `#rgb`/`#rrggbb`/`#rrggbbaa`/`rgb()`/`rgba()` into 0..255 channels. */
function parseColor(input: string): Rgb {
  const s = input.trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('');
    }
    // Drop an alpha pair if present — contrast is computed on the opaque colour.
    if (hex.length === 8) hex = hex.slice(0, 6);
    const n = parseInt(hex, 16);
    if (Number.isNaN(n) || hex.length !== 6) return { r: 0, g: 0, b: 0 };
    return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff };
  }
  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m && m[1] != null) {
    const parts = m[1].split(',').map((p) => parseFloat(p.trim()));
    return {
      r: Math.round(parts[0] ?? 0),
      g: Math.round(parts[1] ?? 0),
      b: Math.round(parts[2] ?? 0),
    };
  }
  return { r: 0, g: 0, b: 0 };
}

/** Relative luminance per WCAG 2.x. */
function luminance({ r, g, b }: Rgb): number {
  const f = (c: number): number => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(parseColor(a));
  const lb = luminance(parseColor(b));
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Public WCAG helper — exported so screens/components can pick readable text. */
export function onColorFor(bg: string, preferred: string): string {
  if (contrast(bg, preferred) >= 4.5) return preferred;
  return contrast(bg, '#000000') >= contrast(bg, '#FFFFFF')
    ? '#000000'
    : '#FFFFFF';
}

/**
 * Fill every unset `ClarioDeskTheme` token from the matching default palette.
 * `osScheme` is the live OS scheme (from `useColorScheme()`), consulted only
 * when `theme.mode` is `'system'` (or unset).
 */
export function resolveTheme(
  theme: ClarioDeskTheme | undefined,
  osScheme: 'light' | 'dark' | null | undefined
): ResolvedTheme {
  const mode = theme?.mode ?? 'system';
  const dark =
    mode === 'dark' || (mode === 'system' && osScheme === 'dark');
  const p = dark ? DARK : LIGHT;

  const background = theme?.background ?? p.background;
  const primaryText = theme?.primaryText ?? p.primaryText;
  return {
    primary: theme?.primary ?? DEFAULT_PRIMARY,
    onPrimary: theme?.onPrimary ?? DEFAULT_ON_PRIMARY,
    background,
    primaryText,
    secondaryText: theme?.secondaryText ?? p.secondaryText,
    componentBackground: theme?.componentBackground ?? p.componentBackground,
    componentBorder: theme?.componentBorder ?? p.componentBorder,
    placeholderText: theme?.placeholderText ?? p.placeholderText,
    appBarBackground: theme?.appBarBackground ?? background,
    appBarForeground: theme?.appBarForeground ?? primaryText,
    error: theme?.error ?? p.error,
    cornerRadius: theme?.cornerRadius ?? 14,
    borderWidth: theme?.borderWidth ?? 1,
    fontFamily: theme?.fontFamily,
    onColorFor,
  };
}
