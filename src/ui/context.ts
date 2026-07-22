/**
 * React context carrying the resolved theme, strings, and the in-modal nav
 * dispatcher to every screen/component. Split from the provider component so
 * non-component modules can import the context/hooks without pulling JSX.
 */
import { createContext, useContext } from 'react';

import type { Route } from './nav';
import type { ResolvedTheme } from './theme';
import type { ClarioDeskStrings } from './strings';

export interface ClarioDeskUiContext {
  theme: ResolvedTheme;
  strings: ClarioDeskStrings;
  /** Push a screen onto the in-modal stack. */
  push(route: Route): void;
  /** Replace the top screen (e.g. new-conversation → its created thread). */
  replace(route: Route): void;
  /** Pop the top screen; popping the root dismisses the modal. */
  pop(): void;
  /** Dismiss the whole pre-built UI. */
  dismiss(): void;
  /** True when more than the root screen is on the stack (back vs close). */
  canPop: boolean;
}

export const UiContext = createContext<ClarioDeskUiContext | null>(null);

/** Read the resolved theme/strings/nav. Throws if used outside the provider. */
export function useUi(): ClarioDeskUiContext {
  const ctx = useContext(UiContext);
  if (ctx == null) {
    throw new Error(
      '[ClarioDesk] A pre-built UI component was used outside <ClarioDeskProvider>.'
    );
  }
  return ctx;
}

export function useTheme(): ResolvedTheme {
  return useUi().theme;
}

export function useStrings(): ClarioDeskStrings {
  return useUi().strings;
}
