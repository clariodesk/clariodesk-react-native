/**
 * `@clariodesk/react-native/expo` — the blessed Expo attachment adapters.
 *
 * The core SDK keeps attachments behind injected seams (`MediaPicker` /
 * `ImageNormalizer`) so a headless host links nothing native it doesn't want.
 * This subpath ships ready-made implementations over the Expo media libraries
 * for hosts that DO want the prebuilt attach flow — the RN equivalent of the
 * Flutter SDK's built-in `image_picker`, except opt-in.
 *
 * Wire it once at init (the prebuilt UI's attach button then lights up — see
 * `<ClarioDeskProvider>`, which falls back to the engine's configured picker):
 *
 * ```ts
 * import { createExpoAttachments } from '@clariodesk/react-native/expo';
 *
 * await ClarioDesk.init({
 *   apiKey, baseUrl,
 *   attachments: createExpoAttachments(),
 * });
 * ```
 *
 * Peer deps (optional — install only if you use this subpath):
 *   expo-image-picker · expo-document-picker · expo-image-manipulator
 *
 * Everything is lazy-required, so importing this module never forces those
 * native modules into a host that doesn't call the factories. Across Expo SDK
 * versions the picker/manipulator APIs drift (`MediaTypeOptions` enum →
 * lowercase string array; `manipulateAsync` → `ImageManipulator.manipulate`);
 * the adapters detect and support both so they work on SDK 51 through current.
 */
import { ClarioDeskError } from '../core/errors';
import {
  IMAGE_JPEG_QUALITY,
  IMAGE_MAX_EDGE,
  type ImageNormalizer,
  type MediaPicker,
  type PickedAsset,
} from '../core/attachments';
import type { AttachmentKind } from '../core/models';

/**
 * Lazy loaders for the optional Expo peers. The `require()` argument MUST be a
 * static string literal — Metro statically analyzes requires to build the
 * bundle and rejects a computed `require(name)`. Each loader still defers
 * execution to call time (Metro bundles the module but only runs the require
 * when a picker/normalizer method is actually invoked), and surfaces an
 * actionable error if the peer was never installed.
 */
function missing(name: string): ClarioDeskError {
  return new ClarioDeskError(
    'unknown',
    `${name} is required for @clariodesk/react-native/expo. Install it: npx expo install ${name}`
  );
}

function loadImagePicker(): ExpoImagePickerModule {
  try {
    return require('expo-image-picker') as ExpoImagePickerModule;
  } catch {
    throw missing('expo-image-picker');
  }
}

function loadDocumentPicker(): ExpoDocumentPickerModule {
  try {
    return require('expo-document-picker') as ExpoDocumentPickerModule;
  } catch {
    throw missing('expo-document-picker');
  }
}

function loadManipulator(): ExpoManipulatorModule {
  try {
    return require('expo-image-manipulator') as ExpoManipulatorModule;
  } catch {
    throw missing('expo-image-manipulator');
  }
}

// — expo-image-picker ————————————————————————————————————————————————————————

interface ExpoImageAsset {
  uri: string;
  width?: number;
  height?: number;
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string;
  type?: 'image' | 'video' | string;
}
interface ExpoPickerResult {
  canceled: boolean;
  assets?: ExpoImageAsset[] | null;
}
interface ExpoImagePickerModule {
  MediaTypeOptions?: { Images: unknown; Videos: unknown; All: unknown };
  launchImageLibraryAsync(opts: Record<string, unknown>): Promise<ExpoPickerResult>;
  launchCameraAsync(opts: Record<string, unknown>): Promise<ExpoPickerResult>;
  requestMediaLibraryPermissionsAsync(): Promise<{ granted: boolean }>;
  requestCameraPermissionsAsync(): Promise<{ granted: boolean }>;
}

interface ExpoDocumentPickerModule {
  getDocumentAsync(opts: Record<string, unknown>): Promise<{
    canceled: boolean;
    assets?: Array<{ uri: string; name?: string; size?: number; mimeType?: string }> | null;
  }>;
}

/**
 * `mediaTypes` value spanning Expo versions: the `MediaTypeOptions` enum on
 * SDK ≤51, the lowercase string array (`['images','videos']`) on SDK ≥52.
 */
function mediaTypesValue(
  mod: ExpoImagePickerModule,
  media: ('image' | 'video')[]
): unknown {
  const opts = mod.MediaTypeOptions;
  if (opts != null) {
    const wantsImage = media.includes('image');
    const wantsVideo = media.includes('video');
    if (wantsImage && wantsVideo) return opts.All;
    return wantsVideo ? opts.Videos : opts.Images;
  }
  // SDK ≥52: lowercase plural strings.
  return media.map((m) => (m === 'image' ? 'images' : 'videos'));
}

function inferMime(a: ExpoImageAsset, kind: AttachmentKind): string {
  if (a.mimeType != null && a.mimeType.length > 0) return a.mimeType;
  return kind === 'video' ? 'video/mp4' : 'image/jpeg';
}

function toPicked(a: ExpoImageAsset): PickedAsset {
  const kind: AttachmentKind = a.type === 'video' ? 'video' : 'image';
  return {
    uri: a.uri,
    mime: inferMime(a, kind),
    kind,
    filename: a.fileName ?? undefined,
    width: a.width,
    height: a.height,
    sizeBytes: a.fileSize,
  };
}

/**
 * A `MediaPicker` backed by `expo-image-picker` (image/video) +
 * `expo-document-picker` (files). Requests OS permissions on demand; a denied
 * permission resolves to an empty selection (the composer simply shows nothing
 * added) rather than throwing.
 */
export function createExpoMediaPicker(): MediaPicker {
  const lib = loadImagePicker;

  return {
    async pickFromCamera({ media }) {
      const mod = lib();
      const perm = await mod.requestCameraPermissionsAsync();
      if (!perm.granted) return [];
      const res = await mod.launchCameraAsync({
        mediaTypes: mediaTypesValue(mod, [media]),
        quality: 1,
      });
      if (res.canceled || res.assets == null) return [];
      return res.assets.map(toPicked);
    },

    async pickFromLibrary({ media, limit }) {
      const mod = lib();
      const perm = await mod.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return [];
      const res = await mod.launchImageLibraryAsync({
        mediaTypes: mediaTypesValue(mod, media),
        allowsMultipleSelection: limit > 1,
        selectionLimit: Math.max(1, limit),
        quality: 1,
      });
      if (res.canceled || res.assets == null) return [];
      return res.assets.slice(0, Math.max(1, limit)).map(toPicked);
    },

    async pickFiles({ limit }) {
      const mod = loadDocumentPicker();
      const res = await mod.getDocumentAsync({
        multiple: limit > 1,
        copyToCacheDirectory: true,
      });
      if (res.canceled || res.assets == null) return [];
      return res.assets.slice(0, Math.max(1, limit)).map((a) => ({
        uri: a.uri,
        mime: a.mimeType ?? 'application/octet-stream',
        kind: 'file' as const,
        filename: a.name,
        sizeBytes: a.size,
      }));
    },
  };
}

// — expo-image-manipulator ———————————————————————————————————————————————————

interface ManipResult {
  uri: string;
  width: number;
  height: number;
}
/** SDK ≥52 chainable context — `resize()` returns the same context. */
interface ManipContext {
  resize(opts: { width?: number; height?: number }): ManipContext;
  renderAsync(): Promise<{
    saveAsync(opts: { compress?: number; format?: unknown }): Promise<ManipResult>;
  }>;
}
interface ExpoManipulatorModule {
  // SDK ≤51 legacy API.
  manipulateAsync?: (
    uri: string,
    actions: Array<Record<string, unknown>>,
    opts: { compress?: number; format?: unknown }
  ) => Promise<ManipResult>;
  SaveFormat?: { JPEG: unknown };
  // SDK ≥52 context API.
  ImageManipulator?: {
    manipulate(uri: string): ManipContext;
    SaveFormat: { JPEG: unknown };
  };
}

/** Bytes of a `file://` uri without an extra dep — RN can fetch it into a Blob. */
async function uriSize(uri: string): Promise<number> {
  try {
    const res = await fetch(uri);
    const blob = await res.blob();
    return blob.size;
  } catch {
    return 0;
  }
}

/** Largest-edge → resize action; only downscales (never upscales). */
function resizeFor(width: number, height: number, maxEdge: number): { width: number } | { height: number } | null {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return null;
  return width >= height ? { width: maxEdge } : { height: maxEdge };
}

/**
 * An `ImageNormalizer` over `expo-image-manipulator`: re-encodes to JPEG (kills
 * HEIC/EXIF) and downscales to ≤2048px longest edge at quality 85 — parity with
 * the Flutter `image_picker` normalize. Two passes only when a downscale is
 * needed (the first reads the source dimensions); small images take one.
 */
export function createExpoImageNormalizer(): ImageNormalizer {
  return {
    async toJpeg(uri, opts) {
      const mod = loadManipulator();
      const maxEdge = opts.maxEdge ?? IMAGE_MAX_EDGE;
      const compress = (opts.quality ?? IMAGE_JPEG_QUALITY) / 100;

      // SDK ≥52 context API.
      if (mod.ImageManipulator != null) {
        const M = mod.ImageManipulator;
        const probe = await (await M.manipulate(uri).renderAsync()).saveAsync({
          compress: 1,
          format: M.SaveFormat.JPEG,
        });
        const resize = resizeFor(probe.width, probe.height, maxEdge);
        const out = resize == null
          ? probe
          : await (await M.manipulate(uri).resize(resize).renderAsync()).saveAsync({
              compress,
              format: M.SaveFormat.JPEG,
            });
        return { uri: out.uri, width: out.width, height: out.height, sizeBytes: await uriSize(out.uri) };
      }

      // SDK ≤51 legacy API.
      const manipulate = mod.manipulateAsync;
      const jpeg = mod.SaveFormat?.JPEG;
      if (manipulate == null || jpeg == null) {
        throw new ClarioDeskError('unknown', 'expo-image-manipulator: no usable API surface');
      }
      const probe = await manipulate(uri, [], { compress: 1, format: jpeg });
      const resize = resizeFor(probe.width, probe.height, maxEdge);
      const out = resize == null
        ? await manipulate(uri, [], { compress, format: jpeg })
        : await manipulate(uri, [{ resize }], { compress, format: jpeg });
      return { uri: out.uri, width: out.width, height: out.height, sizeBytes: await uriSize(out.uri) };
    },
  };
}

/**
 * Convenience: both Expo adapters in the shape `init({ attachments })` wants.
 * `createExpoAttachments()` → `{ picker, normalizer }`. The XHR uploader the
 * engine defaults to needs no adapter, so it's omitted here.
 */
export function createExpoAttachments(): {
  picker: MediaPicker;
  normalizer: ImageNormalizer;
} {
  return {
    picker: createExpoMediaPicker(),
    normalizer: createExpoImageNormalizer(),
  };
}
