/**
 * Fullscreen attachment viewer (parity with the Flutter `cd_attachment_viewer`).
 * Presented in its own RN-core `<Modal>`. Swipeable between media; images get
 * zero-dep pinch + double-tap zoom via `Animated` + `PanResponder`; video opens
 * externally via `Linking.openURL`. Re-presigns an expired image GET on error.
 */
import * as React from 'react';
import { useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Image,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  Share,
  Text,
  View,
  type PanResponderInstance,
} from 'react-native';

import { ClarioDesk, isLocalAttachment, type Attachment } from '../../index';
import { useUi } from '../context';

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;

export interface ViewerState {
  media: Attachment[];
  index: number;
}

export function ImageViewer({
  state,
  onClose,
}: {
  state: ViewerState | null;
  onClose: () => void;
}): React.ReactElement | null {
  const { strings } = useUi();
  const [index, setIndex] = useState(state?.index ?? 0);

  // Reset to the requested item each time the viewer opens.
  const openedFor = useRef<ViewerState | null>(null);
  if (state != null && openedFor.current !== state) {
    openedFor.current = state;
    if (index !== state.index) setIndex(state.index);
  }

  if (state == null) return null;
  const media = state.media;
  const current = media[index];

  // Hand the image to the OS share sheet (which includes "Save Image" on iOS) —
  // parity with the Flutter viewer's share action. Built on RN core's `Share`,
  // so no native dep: shares the local file when we have it, else the presigned
  // URL. Re-presigns a stale URL first. Only images are shareable.
  const canShare = current != null && current.kind !== 'video';
  const onShare = async (): Promise<void> => {
    if (current == null) return;
    let uri = isLocalAttachment(current) ? current.localPath : current.url;
    if (uri == null && !isLocalAttachment(current)) {
      try {
        const fresh = await ClarioDesk.refreshAttachmentUrl(current.id);
        uri = fresh.url ?? null;
      } catch {
        uri = null;
      }
    }
    if (uri == null) return;
    try {
      await Share.share(
        Platform.OS === 'ios' ? { url: uri } : { message: uri }
      );
    } catch {
      // User dismissed or the platform refused — nothing actionable to surface.
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#000000' }}>
        {/* Top bar */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingTop: 44,
            paddingHorizontal: 4,
            paddingBottom: 4,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: '#FFFFFF', fontSize: 22 }}>✕</Text>
          </Pressable>
          <Text numberOfLines={1} style={{ flex: 1, color: 'rgba(255,255,255,0.7)', fontSize: 14 }}>
            {current?.filename ?? (media.length > 1 ? `${index + 1} / ${media.length}` : '')}
          </Text>
          {canShare ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={strings.attachmentSaveLabel}
              onPress={onShare}
              style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 20 }}>⤴</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Single page (swipe handled by prev/next taps + the zoom pan responder).
            A full pager is overkill for the common single-image case; multi-image
            navigation is via the on-screen arrows below. */}
        <View style={{ flex: 1, justifyContent: 'center' }}>
          {current != null ? (
            current.kind === 'video' ? (
              <VideoPage attachment={current} processingLabel={strings.attachmentProcessing} unavailableLabel={strings.attachmentUnavailable} />
            ) : (
              <ZoomableImage key={current.id} attachment={current} />
            )
          ) : null}
        </View>

        {media.length > 1 ? (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 40 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous"
              disabled={index === 0}
              onPress={() => setIndex((i) => Math.max(0, i - 1))}
              style={{ padding: 12, opacity: index === 0 ? 0.3 : 1 }}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 28 }}>‹</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next"
              disabled={index >= media.length - 1}
              onPress={() => setIndex((i) => Math.min(media.length - 1, i + 1))}
              style={{ padding: 12, opacity: index >= media.length - 1 ? 0.3 : 1 }}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 28 }}>›</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

function VideoPage({
  attachment,
  processingLabel,
  unavailableLabel,
}: {
  attachment: Attachment;
  processingLabel: string;
  unavailableLabel: string;
}): React.ReactElement {
  const ready = attachment.processingStatus === 'ready' && attachment.playbackUrl != null;
  const failed = attachment.processingStatus === 'failed';
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      {attachment.posterUrl != null ? (
        <Image source={{ uri: attachment.posterUrl }} resizeMode="contain" style={{ ...StyleSheetAbsoluteFill }} />
      ) : null}
      {ready ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Play video"
          onPress={() => Linking.openURL(attachment.playbackUrl!).catch(() => {})}
          style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ color: '#FFFFFF', fontSize: 40 }}>▶</Text>
        </Pressable>
      ) : (
        <View style={{ backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 12, paddingHorizontal: 20, paddingVertical: 14 }}>
          <Text style={{ color: '#FFFFFF', fontSize: 14 }}>{failed ? unavailableLabel : processingLabel}</Text>
        </View>
      )}
    </View>
  );
}

const StyleSheetAbsoluteFill = {
  position: 'absolute' as const,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: '100%' as const,
  height: '100%' as const,
};

/** Zero-dep pinch + double-tap + pan image, built on Animated + PanResponder. */
function ZoomableImage({ attachment }: { attachment: Attachment }): React.ReactElement {
  const { width, height } = Dimensions.get('window');
  const [url, setUrl] = useState<string | null>(attachment.url);
  const refreshed = useRef(false);

  // Animated transform state.
  const scale = useRef(new Animated.Value(1)).current;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;

  // Imperative gesture bookkeeping.
  const gesture = useRef({
    scale: 1,
    lastScale: 1,
    tx: 0,
    ty: 0,
    lastTx: 0,
    lastTy: 0,
    initialDistance: 0,
    lastTapTime: 0,
  }).current;

  const refresh = (): void => {
    if (refreshed.current) return;
    refreshed.current = true;
    ClarioDesk.refreshAttachmentUrl(attachment.id).then(
      (fresh) => {
        if (fresh.url != null) setUrl(fresh.url);
      },
      () => {}
    );
  };

  const animateTo = (s: number, tx: number, ty: number): void => {
    gesture.scale = s;
    gesture.lastScale = s;
    gesture.tx = tx;
    gesture.lastTx = tx;
    gesture.ty = ty;
    gesture.lastTy = ty;
    Animated.parallel([
      Animated.timing(scale, { toValue: s, duration: 180, useNativeDriver: true }),
      Animated.timing(translateX, { toValue: tx, duration: 180, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: ty, duration: 180, useNativeDriver: true }),
    ]).start();
  };

  const onDoubleTap = (x: number, y: number): void => {
    if (gesture.scale > 1.01) {
      animateTo(1, 0, 0); // zoom out
    } else {
      const s = DOUBLE_TAP_SCALE;
      // Zoom centered on the tapped point.
      const tx = -(x - width / 2) * (s - 1);
      const ty = -(y - height / 2) * (s - 1);
      animateTo(s, tx, ty);
    }
  };

  const responder: PanResponderInstance = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) =>
        Math.abs(g.dx) > 2 || Math.abs(g.dy) > 2 || gesture.scale > 1.01,
      onPanResponderGrant: (e) => {
        const touches = e.nativeEvent.touches;
        if (touches.length === 1) {
          const now = Date.now();
          if (now - gesture.lastTapTime < 280) {
            onDoubleTap(touches[0]!.pageX, touches[0]!.pageY);
            gesture.lastTapTime = 0;
          } else {
            gesture.lastTapTime = now;
          }
        }
        gesture.initialDistance = 0;
      },
      onPanResponderMove: (e, g) => {
        const touches = e.nativeEvent.touches;
        if (touches.length >= 2) {
          // Pinch.
          const [a, b] = [touches[0]!, touches[1]!];
          const dist = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
          if (gesture.initialDistance === 0) gesture.initialDistance = dist;
          const next = Math.min(
            MAX_SCALE,
            Math.max(1, gesture.lastScale * (dist / gesture.initialDistance))
          );
          gesture.scale = next;
          scale.setValue(next);
        } else if (gesture.scale > 1.01) {
          // Pan while zoomed.
          gesture.tx = gesture.lastTx + g.dx;
          gesture.ty = gesture.lastTy + g.dy;
          translateX.setValue(gesture.tx);
          translateY.setValue(gesture.ty);
        }
      },
      onPanResponderRelease: () => {
        gesture.lastScale = gesture.scale;
        gesture.initialDistance = 0;
        if (gesture.scale <= 1.01) {
          animateTo(1, 0, 0); // snap back
        } else {
          gesture.lastTx = gesture.tx;
          gesture.lastTy = gesture.ty;
        }
      },
    })
  ).current;

  const localUri = isLocalAttachment(attachment) ? attachment.localPath : null;
  const src = localUri ?? url;

  return (
    <View style={{ flex: 1 }} {...responder.panHandlers}>
      {src == null ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 48, color: 'rgba(255,255,255,0.38)' }}>🖼️</Text>
        </View>
      ) : (
        <Animated.Image
          source={{ uri: src }}
          resizeMode="contain"
          onError={() => {
            if (localUri == null) refresh();
          }}
          style={{
            flex: 1,
            transform: [{ scale }, { translateX }, { translateY }],
          }}
        />
      )}
    </View>
  );
}
