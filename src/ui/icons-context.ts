/**
 * Optional icon seam for the pre-built UI. The `./ui` layer must take no native
 * dep, so it ships clean fallback glyphs drawn with plain Views. A host that
 * wants a premium icon set (Lucide, SF-Symbols-via-svg, its own brand icons)
 * passes an `icons` map to `<ClarioDeskProvider>`; each entry is a component
 * taking `{ size, color }` — the exact shape `lucide-react-native` icons
 * already have, so wiring is a one-liner:
 *
 * ```tsx
 * import { Image, Camera, Video, File } from 'lucide-react-native';
 * <ClarioDeskProvider icons={{ photo: Image, camera: Camera, video: Video, file: File }}>
 * ```
 *
 * Any unset entry falls back to the built-in drawn glyph, so partial sets are
 * fine. Keeping this a separate context (not folded into the theme) means the
 * icon components never need to be memo-stable to avoid re-rendering screens.
 */
import { createContext, useContext } from 'react';
import type { ComponentType } from 'react';

/** A single icon: render at `size` (square) in `color` (the accent). */
export type ClarioDeskIcon = ComponentType<{ size: number; color: string }>;

/** Overridable icons. All optional — unset keys use the drawn fallback. */
export interface ClarioDeskIcons {
  photo?: ClarioDeskIcon;
  camera?: ClarioDeskIcon;
  video?: ClarioDeskIcon;
  file?: ClarioDeskIcon;
  attach?: ClarioDeskIcon;
  send?: ClarioDeskIcon;
  close?: ClarioDeskIcon;
}

export const IconsContext = createContext<ClarioDeskIcons>({});

export function useIcons(): ClarioDeskIcons {
  return useContext(IconsContext);
}
