/**
 * `@clariodesk/react-native/ui` — the pre-built drop-in chat UI.
 *
 * A truly pure-JS layer (RN-core `Modal`/`FlatList`/`Image`/`Animated`/
 * `Pressable`/`Linking` + React only). Wrap your app once with
 * `<ClarioDeskProvider>`, then call `openInbox()` (or `openTicket(id)` /
 * `openNewConversation()` / `openBugReport()`) from anywhere — no host
 * navigation library required; the UI presents its own screens in one modal.
 *
 * ```tsx
 * import { ClarioDeskProvider, openInbox } from '@clariodesk/react-native/ui';
 *
 * // once, near the app root:
 * <ClarioDeskProvider theme={{ primary: '#6E56CF' }}>
 *   <App />
 * </ClarioDeskProvider>
 *
 * // from a "Help" button anywhere:
 * onPress={() => openInbox()}
 * ```
 */
export { ClarioDeskProvider, type ClarioDeskProviderProps } from './ClarioDeskProvider';
export {
  openInbox,
  openTicket,
  openFromPush,
  openNewConversation,
  openBugReport,
  openBoard,
  dismiss,
} from './nav';
export type { ClarioDeskTheme, ResolvedTheme, ColorSchemeMode } from './theme';
export { onColorFor, resolveTheme } from './theme';
export type { ClarioDeskStrings } from './strings';
export { DEFAULT_STRINGS } from './strings';
export type { ClarioDeskIcons, ClarioDeskIcon } from './icons-context';
