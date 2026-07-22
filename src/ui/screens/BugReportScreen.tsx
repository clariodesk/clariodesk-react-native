/**
 * Bug report (parity with the Flutter `bug_report_screen`): a description form
 * (grows 3→6 lines), a removable screenshot preview tile (auto-captured at
 * invoke time, §D2), a device-context disclosure line, and a submit that calls
 * `ClarioDesk.submitBugReport` (D5) — which derives a D8 subject, gathers logs
 * (D3), and creates a `type:'bug'` ticket with the screenshot attached.
 */
import * as React from 'react';
import { useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import type { OutgoingAttachment } from '../../core/models';
import { ClarioDesk } from '../../index';
import { AppBar } from '../components/AppBar';
import { useUi } from '../context';

export function BugReportScreen({
  screenshot,
}: {
  screenshot?: OutgoingAttachment;
}): React.ReactElement {
  const { theme, strings, replace } = useUi();
  const [desc, setDesc] = useState('');
  const [shot, setShot] = useState<OutgoingAttachment | null>(screenshot ?? null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    const body = desc.trim();
    if (body.length === 0) return;
    setSending(true);
    setError(null);
    ClarioDesk.submitBugReport({
      description: body,
      screenshot: shot ?? undefined,
    }).then(
      (res) => replace({ name: 'thread', ticketId: res.ticket.id }),
      () => {
        setSending(false);
        setError(strings.sendFailedRetry);
      }
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <AppBar title={strings.bugReportTitle} />
      <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <Text style={{ color: theme.secondaryText, fontSize: 12, fontWeight: '600', fontFamily: theme.fontFamily }}>
          {strings.bugDescriptionHint}
        </Text>
        <View style={{ height: 8 }} />
        <View
          style={{
            backgroundColor: theme.componentBackground,
            borderRadius: theme.cornerRadius,
            borderWidth: theme.borderWidth,
            borderColor: theme.componentBorder,
            paddingHorizontal: 12,
          }}
        >
          <TextInput
            multiline
            value={desc}
            onChangeText={setDesc}
            placeholder={strings.bugDescriptionHint}
            placeholderTextColor={theme.placeholderText}
            style={{ color: theme.primaryText, fontSize: 15, minHeight: 3 * 20 + 16, maxHeight: 6 * 20 + 16, paddingVertical: 10, textAlignVertical: 'top', fontFamily: theme.fontFamily }}
          />
        </View>

        {/* Screenshot preview tile — only when a capture succeeded (the optional
            `react-native-view-shot` peer is present). Removable. */}
        {shot != null ? (
          <>
            <View style={{ height: 16 }} />
            <View
              style={{
                borderRadius: theme.cornerRadius,
                borderWidth: theme.borderWidth,
                borderColor: theme.componentBorder,
                overflow: 'hidden',
                backgroundColor: theme.componentBackground,
              }}
            >
              <Image
                source={{ uri: shot.uri }}
                resizeMode="cover"
                style={{ width: '100%', height: 160 }}
                accessibilityLabel={strings.screenshotLabel}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={strings.removeLabel}
                onPress={() => setShot(null)}
                style={{
                  position: 'absolute',
                  top: 8,
                  right: 8,
                  backgroundColor: 'rgba(0,0,0,0.6)',
                  borderRadius: 14,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                }}
              >
                <Text style={{ color: '#fff', fontSize: 12, fontWeight: '600', fontFamily: theme.fontFamily }}>
                  {strings.removeLabel}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}

        <View style={{ height: 16 }} />
        {/* Device-context disclosure — real values auto-collected on submit. */}
        <View
          style={{
            backgroundColor: theme.componentBackground,
            borderRadius: theme.cornerRadius,
            padding: 13,
            flexDirection: 'row',
            alignItems: 'center',
          }}
        >
          <Text style={{ fontSize: 15, color: theme.secondaryText, marginRight: 8 }}>ⓘ</Text>
          <Text style={{ flex: 1, color: theme.secondaryText, fontSize: 12, fontFamily: theme.fontFamily }}>
            {strings.deviceInfoDisclosure}
          </Text>
        </View>

        {error != null ? (
          <Text style={{ marginTop: 12, color: theme.error, fontSize: 13, fontFamily: theme.fontFamily }}>{error}</Text>
        ) : null}

        <View style={{ height: 20 }} />
        <Pressable
          accessibilityRole="button"
          disabled={sending}
          onPress={submit}
          style={{
            backgroundColor: theme.primary,
            borderRadius: theme.cornerRadius,
            paddingVertical: 14,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: sending ? 0.7 : 1,
          }}
        >
          {sending ? (
            <ActivityIndicator size="small" color={theme.onColorFor(theme.primary, theme.onPrimary)} />
          ) : (
            <Text
              style={{
                color: theme.onColorFor(theme.primary, theme.onPrimary),
                fontSize: 15,
                fontWeight: '700',
                fontFamily: theme.fontFamily,
              }}
            >
              {strings.bugSubmitLabel}
            </Text>
          )}
        </Pressable>
      </ScrollView>
    </View>
  );
}
