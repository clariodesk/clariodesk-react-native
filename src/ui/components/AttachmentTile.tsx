/**
 * Renders one attachment inside a bubble (parity with the Flutter
 * `cd_attachments.dart`): image thumbnail (single 240 / multi 104), video poster
 * with a play overlay (external playback), file row, and an upload-progress ring
 * over local optimistic stubs.
 *
 * - image/file present a short-lived presigned GET (`url`). On an `<Image>`
 *   load error we re-presign once via `ClarioDesk.refreshAttachmentUrl`.
 * - video opens the playback URL externally via `Linking.openURL`.
 * - local stubs (`localPath`) paint instantly and show a progress ring driven by
 *   `ClarioDesk.attachmentUploadProgress(stub.id)`.
 */
import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  Text,
  View,
} from 'react-native';

import {
  ClarioDesk,
  isLocalAttachment,
  type Attachment,
} from '../../index';
import { useStrings, useTheme } from '../context';

const SINGLE_W = 240;
const MULTI_W = 104;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Live upload progress (0..1) for a local stub, or null once confirmed. */
function useUploadProgress(localId: string, isLocal: boolean): number | null {
  const [progress, setProgress] = useState<number | null>(null);
  useEffect(() => {
    if (!isLocal) {
      setProgress(null);
      return;
    }
    const handle = ClarioDesk.attachmentUploadProgress(localId);
    if (handle == null) {
      setProgress(null);
      return;
    }
    setProgress(handle.current());
    return handle.subscribe((p) => setProgress(p));
  }, [localId, isLocal]);
  return progress;
}

export function AttachmentTile({
  attachment,
  single,
  isMine,
  enableTaps = true,
  onOpen,
}: {
  attachment: Attachment;
  single: boolean;
  isMine: boolean;
  enableTaps?: boolean;
  onOpen?: (a: Attachment) => void;
}): React.ReactElement {
  const theme = useTheme();
  const strings = useStrings();
  const isLocal = isLocalAttachment(attachment);
  const isVideo = attachment.kind === 'video';
  const isFile = attachment.kind === 'file';
  const progress = useUploadProgress(attachment.id, isLocal);

  // Track the live (refreshable) URL + a one-shot refresh guard.
  const [url, setUrl] = useState<string | null>(attachment.url);
  const refreshed = useRef(false);
  useEffect(() => {
    // Reconcile when the underlying attachment swaps (local stub → server row).
    setUrl(attachment.url);
    refreshed.current = false;
  }, [attachment.id, attachment.url]);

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

  if (isFile) return renderFileRow();

  // — Media (image/video) tile ——————————————————————————————————————————
  const w = single ? SINGLE_W : MULTI_W;
  const h = single ? undefined : MULTI_W;
  const processing = isVideo && attachment.processingStatus !== 'ready';

  const open = (): void => {
    if (!enableTaps) return;
    if (isLocal && isVideo) return; // local video has no poster yet
    if (isVideo) {
      const playback = attachment.playbackUrl;
      if (playback != null) Linking.openURL(playback).catch(() => {});
      return;
    }
    onOpen?.(attachment);
  };

  function renderInner(): React.ReactNode {
    if (processing) {
      const failed = attachment.processingStatus === 'failed';
      return placeholder(
        failed ? strings.attachmentUnavailable : strings.attachmentProcessing,
        !failed
      );
    }
    if (isLocal && attachment.localPath != null) {
      return (
        <Image
          source={{ uri: attachment.localPath }}
          resizeMode="cover"
          style={{ width: w, height: h ?? w }}
        />
      );
    }
    const src = isVideo ? attachment.posterUrl : url;
    if (src == null) return placeholder('', false);
    return (
      <Image
        source={{ uri: src }}
        resizeMode="cover"
        onError={() => {
          if (!isVideo) refresh();
        }}
        style={{ width: w, height: h ?? w * 0.66 }}
      />
    );
  }

  function placeholder(label: string, spinning: boolean): React.ReactElement {
    return (
      <View
        style={{
          width: w,
          height: h ?? w * 0.66,
          backgroundColor: theme.componentBackground,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 8,
        }}
      >
        {spinning ? (
          <ActivityIndicator size="small" color={theme.secondaryText} />
        ) : (
          <Text style={{ fontSize: 20, color: theme.secondaryText }}>🖼️</Text>
        )}
        {label !== '' ? (
          <Text
            style={{
              marginTop: 6,
              fontSize: 11,
              color: theme.secondaryText,
              textAlign: 'center',
              fontFamily: theme.fontFamily,
            }}
          >
            {label}
          </Text>
        ) : null}
      </View>
    );
  }

  const showRing = isLocal && progress != null && progress < 1;
  const showPlay = isVideo && !processing;

  return (
    <Pressable
      accessibilityRole={enableTaps ? 'imagebutton' : undefined}
      onPress={enableTaps ? open : undefined}
      style={{
        width: w,
        borderRadius: theme.cornerRadius,
        overflow: 'hidden',
      }}
    >
      {renderInner()}
      {showPlay ? (
        <View style={overlayCenter}>
          <View
            style={{
              width: 42,
              height: 42,
              borderRadius: 21,
              backgroundColor: 'rgba(0,0,0,0.5)',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: '#FFFFFF', fontSize: 22 }}>▶</Text>
          </View>
        </View>
      ) : null}
      {showRing ? (
        <View style={[overlayCenter, { backgroundColor: 'rgba(0,0,0,0.28)' }]}>
          <ActivityIndicator size="small" color="#FFFFFF" />
        </View>
      ) : null}
    </Pressable>
  );

  // — File row ————————————————————————————————————————————————————————
  function renderFileRow(): React.ReactElement {
    const fg = isMine ? theme.onColorFor(theme.primary, theme.onPrimary) : theme.primaryText;
    const sub = isMine
      ? theme.onColorFor(theme.primary, theme.onPrimary)
      : theme.secondaryText;
    const openFile = (): void => {
      // Re-presign first (thread-load GET may have expired), then open external.
      ClarioDesk.refreshAttachmentUrl(attachment.id).then(
        (fresh) => {
          const target = fresh.url ?? attachment.url;
          if (target != null) Linking.openURL(target).catch(() => {});
        },
        () => {
          if (attachment.url != null) Linking.openURL(attachment.url).catch(() => {});
        }
      );
    };
    return (
      <Pressable
        accessibilityRole="button"
        onPress={isLocal ? undefined : openFile}
        style={{
          maxWidth: 260,
          paddingHorizontal: 11,
          paddingVertical: 9,
          backgroundColor: isMine ? theme.primary : theme.componentBackground,
          borderRadius: theme.cornerRadius,
          borderWidth: theme.borderWidth,
          borderColor: theme.componentBorder,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        <Text style={{ fontSize: 18, color: fg, marginRight: 9 }}>📄</Text>
        <View style={{ flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ color: fg, fontSize: 13, fontWeight: '500', fontFamily: theme.fontFamily }}>
            {attachment.filename ?? 'File'}
          </Text>
          {attachment.sizeBytes > 0 ? (
            <Text style={{ color: sub, fontSize: 11, opacity: isMine ? 0.75 : 1, fontFamily: theme.fontFamily }}>
              {formatBytes(attachment.sizeBytes)}
            </Text>
          ) : null}
        </View>
        {!isLocal ? <Text style={{ color: sub, fontSize: 15, marginLeft: 8 }}>⤓</Text> : null}
      </Pressable>
    );
  }
}

const overlayCenter = {
  position: 'absolute' as const,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
};
