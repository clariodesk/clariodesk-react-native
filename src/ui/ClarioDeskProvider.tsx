/**
 * Wraps the host app once. Holds the in-modal nav store + theme/strings/picker
 * context, and renders the pre-built UI inside ONE RN-core `<Modal>` (the
 * "portal host"). Imperative `openInbox()` / `openTicket(id)` etc. drive it via
 * the module-level controller registered here.
 *
 * Responsive present: phone = full-screen modal; tablet/desktop = a centered
 * card. The modal content owns the top safe-area inset; inner screens don't
 * re-apply it (single inset owner, parity with the Flutter host shell).
 */
import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  Dimensions,
  Modal,
  Pressable,
  Text,
  View,
  useColorScheme,
} from 'react-native';

import {
  ClarioDesk,
  type MediaPicker,
  type SdkNotice,
} from '../index';
import { UiContext, type ClarioDeskUiContext } from './context';
import { IconsContext, type ClarioDeskIcons } from './icons-context';
import { useNavController, type Route } from './nav';
import { useShakeToReport } from './shake';
import { PickerContext } from './picker-context';
import { resolveStrings, type ClarioDeskStrings } from './strings';
import { resolveTheme, type ClarioDeskTheme } from './theme';
import { BugReportScreen } from './screens/BugReportScreen';
import { FeedbackBoardScreen } from './screens/FeedbackBoardScreen';
import { FeedbackPostScreen } from './screens/FeedbackPostScreen';
import { InboxScreen } from './screens/InboxScreen';
import { NewConversationScreen } from './screens/NewConversationScreen';
import { ThreadScreen } from './screens/ThreadScreen';

const TABLET_BREAKPOINT = 600;
// Reasonable constant top inset (status bar / notch) — read without a
// safe-area-context native dep, parity with the plan's guidance.
const TOP_INSET = 44;

export interface ClarioDeskProviderProps {
  /** Theme overrides; unset fields derive from the light/dark default palette. */
  theme?: ClarioDeskTheme;
  /** String overrides; unset fields use the English defaults. */
  strings?: Partial<ClarioDeskStrings>;
  /**
   * Optional media picker override. When omitted, the picker configured at
   * `init({ attachments: { picker } })` is used. With neither, the composer's
   * attach button is hidden (no picker → no attach affordance). Drop in
   * `createExpoAttachments()` from `@clariodesk/react-native/expo` for a
   * ready-made Expo picker + JPEG normalizer.
   */
  picker?: MediaPicker;
  /**
   * Optional premium icon set for the prebuilt UI (attach sheet etc.). Each
   * entry is a `({ size, color }) => Element` component — `lucide-react-native`
   * icons fit directly. Unset entries use the built-in drawn fallback, so the
   * UI keeps its zero-native-dep guarantee unless the host opts in.
   */
  icons?: ClarioDeskIcons;
  /**
   * Opt-in shake-to-report. When true, a device shake opens the
   * bug-report form (screenshot captured first). Requires the optional
   * `expo-sensors` peer — absent → a single `onDiagnostic` note, no-op. Off by
   * default so non-users ship no sensor weight. Does not fire on simulators.
   */
  shakeToReport?: boolean;
  children: React.ReactNode;
}

function renderScreen(route: Route): React.ReactElement {
  switch (route.name) {
    case 'thread':
      return <ThreadScreen ticketId={route.ticketId} />;
    case 'new':
      return <NewConversationScreen />;
    case 'bug':
      return <BugReportScreen screenshot={route.screenshot} />;
    case 'board':
      return <FeedbackBoardScreen />;
    case 'boardPost':
      return <FeedbackPostScreen postId={route.postId} />;
    case 'inbox':
    default:
      return <InboxScreen />;
  }
}

export function ClarioDeskProvider({
  theme,
  strings,
  picker,
  icons,
  shakeToReport,
  children,
}: ClarioDeskProviderProps): React.ReactElement {
  const osScheme = useColorScheme();
  const { state, dispatch } = useNavController();
  const [notice, setNotice] = useState<SdkNotice | null>(
    ClarioDesk.currentNotice,
  );
  const [, setCompatibilityRevision] = useState(0);
  useEffect(
    () =>
      ClarioDesk.subscribeNotice((nextNotice) => {
        setNotice(nextNotice);
        // Feature flags can change while the notice remains null. Force the
        // pre-built UI to re-read attachment/CSAT gates in that case.
        setCompatibilityRevision((revision) => revision + 1);
      }),
    [],
  );

  // Shake-to-report (opt-in). Suppressed while our own modal is presented so a
  // shake inside the bug screen doesn't re-open it.
  useShakeToReport(shakeToReport ?? false, () => state.visible);

  const resolvedTheme = useMemo(
    () => resolveTheme(theme, osScheme),
    // Re-resolve when the theme override or the OS scheme changes.
    [theme, osScheme]
  );
  const resolvedStrings = useMemo(() => resolveStrings(strings), [strings]);

  const top = state.stack[state.stack.length - 1];
  const canPop = state.stack.length > 1;

  // Attention-aware push: only the exact top-most support route may suppress
  // an OS alert. Non-support forms/board routes deliberately clear the hint.
  useEffect(() => {
    if (!state.visible || top == null) {
      void ClarioDesk.clearVisibleSupportSurface();
    } else if (top.name === 'inbox') {
      void ClarioDesk.setVisibleSupportSurface({ kind: 'inbox' });
    } else if (top.name === 'thread') {
      void ClarioDesk.setVisibleSupportSurface({ kind: 'ticket', ticketId: top.ticketId });
    } else {
      void ClarioDesk.clearVisibleSupportSurface();
    }
  }, [state.visible, top]);

  useEffect(
    () => () => {
      void ClarioDesk.clearVisibleSupportSurface();
    },
    [],
  );

  const ctx: ClarioDeskUiContext = useMemo(
    () => ({
      theme: resolvedTheme,
      strings: resolvedStrings,
      push: (route) => dispatch({ type: 'push', route }),
      replace: (route) => dispatch({ type: 'replace', route }),
      pop: () => dispatch({ type: 'pop' }),
      dismiss: () => dispatch({ type: 'dismiss' }),
      canPop,
    }),
    [resolvedTheme, resolvedStrings, dispatch, canPop]
  );

  const isWide = Dimensions.get('window').width >= TABLET_BREAKPOINT;

  // A `picker` prop wins; otherwise fall back to whatever was configured at
  // `init({ attachments: { picker } })` so attachments need configuring once.
  const resolvedPicker = picker ?? ClarioDesk.attachmentPicker;

  return (
    <PickerContext.Provider value={resolvedPicker}>
      <IconsContext.Provider value={icons ?? EMPTY_ICONS}>
      <UiContext.Provider value={ctx}>
        {children}
        <Modal
          visible={state.visible}
          animationType="fade"
          transparent={isWide}
          onRequestClose={() => dispatch({ type: 'pop' })}
        >
          {top != null ? (
            isWide ? (
              // Tablet/desktop: a centered card over a dimmed host.
              <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' }}>
                <Pressable
                  style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                  onPress={() => dispatch({ type: 'dismiss' })}
                />
                <View
                  style={{
                    width: 460,
                    height: '86%',
                    backgroundColor: resolvedTheme.background,
                    borderRadius: 20,
                    overflow: 'hidden',
                  }}
                >
                  <NoticeBanner notice={notice} theme={resolvedTheme} />
                  <View style={{ flex: 1 }}>{renderScreen(top)}</View>
                </View>
              </View>
            ) : (
              // Phone: a full-screen support surface. Top inset owned here.
              <View style={{ flex: 1, backgroundColor: resolvedTheme.background, paddingTop: TOP_INSET }}>
                <NoticeBanner notice={notice} theme={resolvedTheme} />
                <View style={{ flex: 1 }}>{renderScreen(top)}</View>
              </View>
            )
          ) : (
            <View />
          )}
        </Modal>
      </UiContext.Provider>
      </IconsContext.Provider>
    </PickerContext.Provider>
  );
}

function NoticeBanner({
  notice,
  theme,
}: {
  notice: SdkNotice | null;
  theme: ReturnType<typeof resolveTheme>;
}): React.ReactElement | null {
  if (notice == null) return null;
  return (
    <View
      accessibilityRole="alert"
      style={{
        borderBottomWidth: theme.borderWidth,
        borderBottomColor: theme.componentBorder,
        backgroundColor: theme.componentBackground,
        paddingHorizontal: 14,
        paddingVertical: 9,
      }}
    >
      <Text
        style={{
          color: theme.primaryText,
          fontSize: 12,
          lineHeight: 17,
          fontFamily: theme.fontFamily,
        }}
      >
        {notice.message}
      </Text>
    </View>
  );
}

/** Stable empty icon set so an unset `icons` prop doesn't churn the context. */
const EMPTY_ICONS: ClarioDeskIcons = {};
