/**
 * Message composer (parity with the Flutter `cd_composer.dart`): a pill text
 * field that grows 1→5 lines then scrolls, an accent send button, and an attach
 * button that is HIDDEN when no `MediaPicker` is configured on the provider.
 *
 * Typing relay: the composer emits raw `onTyping` / `onStopTyping`; the throttle
 * (`setTyping` ≤1/3s) lives in the host (ThreadScreen), matching Flutter.
 */
import * as React from 'react';
import { useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { MediaPicker, PickedAsset } from '../../index';
import type { OutgoingAttachment } from '../../index';
import { useUi } from '../context';
import { useIcons } from '../icons-context';
import { useBottomInset, useKeyboardVisible } from '../safe-area';

const MAX_ATTACHMENTS = 4;
const LINE_HEIGHT = 20;
const MAX_LINES = 5;

/** Map a picked asset to the SDK's `OutgoingAttachment` shape. */
function toOutgoing(a: PickedAsset): OutgoingAttachment {
  return {
    uri: a.uri,
    mime: a.mime,
    kind: a.kind,
    filename: a.filename,
    width: a.width,
    height: a.height,
    sizeBytes: a.sizeBytes,
  };
}

export function Composer({
  picker,
  autofocus = false,
  onSend,
  onTyping,
  onStopTyping,
}: {
  picker?: MediaPicker;
  autofocus?: boolean;
  onSend: (body: string, attachments: OutgoingAttachment[]) => void;
  onTyping?: () => void;
  onStopTyping?: () => void;
}): React.ReactElement {
  const { theme, strings } = useUi();
  const icons = useIcons();
  const bottomInset = useBottomInset();
  const keyboardUp = useKeyboardVisible();
  // Honor the home indicator when the keyboard is down; collapse it when the
  // keyboard is up (it already covers the home indicator, so the inset would
  // just leave a gap above the keyboard).
  const safeBottom = keyboardUp ? 0 : bottomInset;
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<OutgoingAttachment[]>([]);
  const [inputHeight, setInputHeight] = useState(LINE_HEIGHT);
  const [sheetOpen, setSheetOpen] = useState(false);

  const hasText = text.trim().length > 0;
  const canSend = hasText || drafts.length > 0;
  const atLimit = drafts.length >= MAX_ATTACHMENTS;
  const showAttach = picker != null;

  const onChangeText = (next: string): void => {
    setText(next);
    if (next.length > 0) onTyping?.();
  };

  const send = (): void => {
    const body = text.trim();
    if (body.length === 0 && drafts.length === 0) return;
    onSend(body, [...drafts]);
    onStopTyping?.();
    setText('');
    setInputHeight(LINE_HEIGHT);
    setDrafts([]);
  };

  const addAssets = (assets: PickedAsset[]): void => {
    if (assets.length === 0) return;
    setDrafts((prev) => [...prev, ...assets.map(toOutgoing)].slice(0, MAX_ATTACHMENTS));
  };

  const pick = (kind: 'photo' | 'camera' | 'video' | 'file'): void => {
    setSheetOpen(false);
    if (picker == null) return;
    const remaining = MAX_ATTACHMENTS - drafts.length;
    const run = (): Promise<PickedAsset[]> => {
      switch (kind) {
        case 'photo':
          return picker.pickFromLibrary({ media: ['image'], limit: remaining });
        case 'camera':
          return picker.pickFromCamera({ media: 'image' });
        case 'video':
          return picker.pickFromLibrary({ media: ['video'], limit: remaining });
        case 'file':
          return picker.pickFiles({ limit: remaining });
      }
    };
    run().then(addAssets, () => {});
  };

  const fieldHeight = Math.min(inputHeight, LINE_HEIGHT * MAX_LINES);

  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingTop: 8,
        paddingBottom: 8 + safeBottom,
        backgroundColor: theme.appBarBackground,
        borderTopWidth: theme.borderWidth,
        borderTopColor: theme.componentBorder,
      }}
    >
      {drafts.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginBottom: 8 }}
          // The remove badge overhangs each chip by 6pt; pad the scroll content
          // so a horizontal ScrollView (which clips its bounds) doesn't crop it.
          contentContainerStyle={{ paddingTop: 8, paddingHorizontal: 8 }}
        >
          {drafts.map((d, i) => (
            <View key={`${d.uri}-${i}`} style={{ marginRight: 8 }}>
              <View
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: 10,
                  backgroundColor: theme.componentBackground,
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                }}
              >
                {d.kind === 'image' ? (
                  <Image source={{ uri: d.uri }} resizeMode="cover" style={{ width: 60, height: 60 }} />
                ) : (
                  (() => {
                    const kind = d.kind === 'video' ? 'video' : 'file';
                    const Icon = icons[kind];
                    return Icon != null ? (
                      <Icon size={26} color={theme.secondaryText} />
                    ) : (
                      <AttachGlyph type={kind} color={theme.secondaryText} surface={theme.componentBackground} />
                    );
                  })()
                )}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={strings.removeLabel}
                onPress={() => setDrafts((prev) => prev.filter((_, j) => j !== i))}
                hitSlop={6}
                style={{
                  position: 'absolute',
                  top: -6,
                  right: -6,
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  backgroundColor: 'rgba(0,0,0,0.62)',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {(() => {
                  const Icon = icons.close;
                  return Icon != null ? (
                    <Icon size={13} color="#FFFFFF" />
                  ) : (
                    <Text style={{ color: '#FFFFFF', fontSize: 12 }}>✕</Text>
                  );
                })()}
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}

      <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
        {showAttach ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.attachLabel}
            disabled={atLimit}
            onPress={() => setSheetOpen(true)}
            style={({ pressed }) => ({
              width: 38,
              height: 38,
              borderRadius: 19,
              marginRight: 8,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.componentBackground,
              opacity: atLimit ? 0.4 : pressed ? 0.7 : 1,
              transform: [{ scale: pressed ? 0.96 : 1 }],
            })}
          >
            {(() => {
              const c = atLimit ? theme.placeholderText : theme.secondaryText;
              const Icon = icons.attach;
              return Icon != null ? (
                <Icon size={20} color={c} />
              ) : (
                <Text style={{ fontSize: 20, lineHeight: 22, color: c }}>＋</Text>
              );
            })()}
          </Pressable>
        ) : null}

        {/* The field's single-line height (38) exactly matches the send
            button's 30pt circle + 4pt insets, so the button is centered on
            one line and pins to the bottom as the field grows. */}
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'flex-end',
            minHeight: 38,
            backgroundColor: theme.componentBackground,
            borderRadius: 19,
            borderWidth: theme.borderWidth,
            borderColor: theme.componentBorder,
          }}
        >
          <TextInput
            autoFocus={autofocus}
            multiline
            value={text}
            onChangeText={onChangeText}
            onBlur={() => onStopTyping?.()}
            onContentSizeChange={(e) => setInputHeight(e.nativeEvent.contentSize.height)}
            placeholder={strings.composerHint}
            placeholderTextColor={theme.placeholderText}
            style={{
              flex: 1,
              color: theme.primaryText,
              fontSize: 15,
              paddingLeft: 14,
              paddingRight: 6,
              paddingVertical: 8,
              height: Math.max(38, fieldHeight + 16),
              fontFamily: theme.fontFamily,
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.sendLabel}
            disabled={!canSend}
            onPress={send}
            style={({ pressed }) => ({
              width: 30,
              height: 30,
              borderRadius: 15,
              margin: 4,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: canSend ? theme.primary : withAlpha(theme.componentBorder, 0.5),
              opacity: pressed && canSend ? 0.8 : 1,
              transform: [{ scale: canSend ? (pressed ? 0.94 : 1) : 0.92 }],
              overflow: 'hidden',
            })}
          >
            {(() => {
              const c = canSend
                ? theme.onColorFor(theme.primary, theme.onPrimary)
                : theme.placeholderText;
              const Icon = icons.send;
              return Icon != null ? (
                <Icon size={16} color={c} />
              ) : (
                <Text style={{ fontSize: 15, lineHeight: 18, fontWeight: '700', color: c }}>↑</Text>
              );
            })()}
          </Pressable>
        </View>
      </View>

      {showAttach ? (
        <Modal
          visible={sheetOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setSheetOpen(false)}
        >
          {/* Dimmed backdrop; a tap anywhere outside the card dismisses. */}
          <Pressable
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}
            onPress={() => setSheetOpen(false)}
          >
            {/* The card itself swallows taps (so they don't dismiss). */}
            <Pressable
              onPress={() => {}}
              style={{
                backgroundColor: theme.background,
                borderTopLeftRadius: 22,
                borderTopRightRadius: 22,
                paddingTop: 8,
                paddingBottom: 6 + bottomInset,
                overflow: 'hidden',
              }}
            >
              <View
                style={{
                  alignSelf: 'center',
                  width: 36,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: theme.componentBorder,
                  marginBottom: 4,
                }}
              />
              <Text
                style={{
                  textAlign: 'center',
                  color: theme.secondaryText,
                  fontSize: 12.5,
                  fontWeight: '600',
                  paddingVertical: 8,
                  fontFamily: theme.fontFamily,
                }}
              >
                {strings.attachSheetTitle}
              </Text>

              {(
                [
                  ['photo', strings.attachPhotoLabel],
                  ['camera', strings.attachCameraLabel],
                  ['video', strings.attachVideoLabel],
                  ['file', strings.attachFileLabel],
                ] as const
              ).map(([k, label]) => (
                <Pressable
                  key={k}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={() => pick(k)}
                  android_ripple={{ color: withAlpha(theme.primary, 0.12) }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingVertical: 9,
                    paddingHorizontal: 18,
                    minHeight: 58,
                    backgroundColor: pressed ? withAlpha(theme.primary, 0.08) : 'transparent',
                  })}
                >
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 12,
                      marginRight: 14,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: withAlpha(theme.primary, 0.12),
                    }}
                  >
                    {(() => {
                      // Premium host icon (e.g. Lucide) if provided; else the
                      // built-in drawn fallback (keeps `./ui` zero-native-dep).
                      const Icon = icons[k];
                      return Icon != null ? (
                        <Icon size={21} color={theme.primary} />
                      ) : (
                        <AttachGlyph type={k} color={theme.primary} surface={theme.background} />
                      );
                    })()}
                  </View>
                  <Text style={{ fontSize: 16, color: theme.primaryText, fontFamily: theme.fontFamily }}>
                    {label}
                  </Text>
                </Pressable>
              ))}

              <View style={{ height: theme.borderWidth, backgroundColor: theme.componentBorder, marginTop: 4 }} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={strings.cancelLabel}
                onPress={() => setSheetOpen(false)}
                style={({ pressed }) => ({
                  paddingVertical: 15,
                  alignItems: 'center',
                  backgroundColor: pressed ? withAlpha(theme.primary, 0.08) : 'transparent',
                })}
              >
                <Text style={{ fontSize: 16, fontWeight: '600', color: theme.primary, fontFamily: theme.fontFamily }}>
                  {strings.cancelLabel}
                </Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}
    </View>
  );
}

/** rgba() from a #hex + alpha (the prebuilt UI keeps palettes as hex). */
function withAlpha(color: string, alpha: number): string {
  const s = color.trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length >= 6) {
      const n = parseInt(hex.slice(0, 6), 16);
      return `rgba(${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff}, ${alpha})`;
    }
  }
  return s;
}

/**
 * Monochrome line icons for the attach sheet, drawn with plain Views (the
 * prebuilt UI takes no SVG/icon-font native dep). One accent color, 2px
 * strokes, a shared ~22px canvas — reads as an intentional icon set rather
 * than the colorful emoji it replaces. `surface` is the badge fill, used to
 * "cut" the folded corner of the file glyph.
 */
function AttachGlyph({
  type,
  color,
  surface,
}: {
  type: 'photo' | 'camera' | 'video' | 'file';
  color: string;
  surface: string;
}): React.ReactElement {
  const stroke = { borderColor: color, borderWidth: 2 } as const;
  switch (type) {
    case 'photo':
      // Framed picture: a sun dot + a mountain peak.
      return (
        <View style={{ width: 22, height: 18, borderRadius: 4, overflow: 'hidden', justifyContent: 'flex-end', ...stroke }}>
          <View style={{ position: 'absolute', top: 2, left: 2, width: 4, height: 4, borderRadius: 2, backgroundColor: color }} />
          <View
            style={{
              alignSelf: 'center',
              marginBottom: -1,
              width: 0,
              height: 0,
              borderLeftWidth: 7,
              borderRightWidth: 7,
              borderBottomWidth: 8,
              borderLeftColor: 'transparent',
              borderRightColor: 'transparent',
              borderBottomColor: color,
            }}
          />
        </View>
      );
    case 'camera':
      // Camera body + lens ring + viewfinder bump.
      return (
        <View style={{ width: 22, height: 16, borderRadius: 4, alignItems: 'center', justifyContent: 'center', ...stroke }}>
          <View style={{ position: 'absolute', top: -5, left: 5, width: 7, height: 4, borderTopLeftRadius: 2, borderTopRightRadius: 2, backgroundColor: color }} />
          <View style={{ width: 8, height: 8, borderRadius: 4, ...stroke }} />
        </View>
      );
    case 'video':
      // Play triangle inside a rounded frame.
      return (
        <View style={{ width: 22, height: 16, borderRadius: 4, alignItems: 'center', justifyContent: 'center', ...stroke }}>
          <View
            style={{
              marginLeft: 2,
              width: 0,
              height: 0,
              borderTopWidth: 4,
              borderBottomWidth: 4,
              borderLeftWidth: 7,
              borderTopColor: 'transparent',
              borderBottomColor: 'transparent',
              borderLeftColor: color,
            }}
          />
        </View>
      );
    case 'file':
    default:
      // Document with a folded top-right corner + text lines.
      return (
        <View style={{ width: 16, height: 20, borderRadius: 3, paddingTop: 5, alignItems: 'center', ...stroke }}>
          <View style={{ position: 'absolute', top: -2, right: -2, width: 8, height: 8, backgroundColor: surface, borderLeftWidth: 2, borderBottomWidth: 2, borderColor: color }} />
          <View style={{ width: 7, height: 1.5, backgroundColor: color, marginBottom: 2 }} />
          <View style={{ width: 7, height: 1.5, backgroundColor: color, marginBottom: 2 }} />
          <View style={{ width: 7, height: 1.5, backgroundColor: color }} />
        </View>
      );
  }
}
