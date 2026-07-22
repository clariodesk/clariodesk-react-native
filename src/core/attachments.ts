import { ClarioDeskError } from './errors';
import type { AttachmentKind } from './models';

/**
 * Attachments (MESSAGE_ATTACHMENTS_PLAN). Everything platform-specific is a
 * host-injectable seam so the core stays pure JS and testable: the host (or a
 * runtime-detected default) supplies a picker, an image normalizer, and an
 * uploader. The two-phase upload (sign → direct PUT/Stream → bind ids at send)
 * is orchestrated in the engine against these interfaces.
 */

/** A file the host picked, before upload. */
export interface PickedAsset {
  uri: string;
  mime: string;
  kind: AttachmentKind;
  filename?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
}

export interface MediaPicker {
  pickFromCamera(opts: { media: 'image' | 'video' }): Promise<PickedAsset[]>;
  pickFromLibrary(opts: {
    media: ('image' | 'video')[];
    limit: number;
  }): Promise<PickedAsset[]>;
  pickFiles(opts: { limit: number }): Promise<PickedAsset[]>;
}

/** Re-encode an image to JPEG (kills HEIC/EXIF/oversize) before upload. */
export interface ImageNormalizer {
  toJpeg(
    uri: string,
    opts: { maxEdge: number; quality: number }
  ): Promise<{ uri: string; width: number; height: number; sizeBytes: number }>;
}

/** Push bytes straight to storage. The default streams from the file `uri` over
 *  XHR (so a 50MB video is never read into JS) and reports 0..1 progress. */
export interface Uploader {
  put(
    url: string,
    file: { uri: string; mime: string; name: string; kind: AttachmentKind },
    opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal }
  ): Promise<void>;
}

/** Image normalize target: JPEG, ≤2048px longest edge, quality 85 (parity). */
export const IMAGE_MAX_EDGE = 2048;
export const IMAGE_JPEG_QUALITY = 85;

/** Per-message attachment cap + size limits (parity with the server). */
export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_FILE_BYTES = 50 * 1024 * 1024;

/**
 * Default `Uploader` over XMLHttpRequest — the only RN transport that reports
 * upload progress. image/file go to R2 with a presigned `PUT` (Content-Type =
 * mime); video goes to Cloudflare Stream via a multipart `POST` (`file` field).
 * Streams from the `uri` so large files never enter JS memory. Not usable in a
 * plain-Node test (no XMLHttpRequest) — tests inject a fake `Uploader`.
 */
export const xhrUploader: Uploader = {
  put(url, file, opts) {
    return new Promise<void>((resolve, reject) => {
      const Xhr = (globalThis as { XMLHttpRequest?: new () => XMLHttpRequest })
        .XMLHttpRequest;
      if (Xhr == null) {
        reject(new ClarioDeskError('unknown', 'XMLHttpRequest unavailable'));
        return;
      }
      const xhr = new Xhr();
      const isVideo = file.kind === 'video';
      xhr.open(isVideo ? 'POST' : 'PUT', url);
      if (!isVideo) xhr.setRequestHeader('Content-Type', file.mime);
      if (xhr.upload && opts.onProgress) {
        xhr.upload.onprogress = (e: ProgressEvent) => {
          if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
        };
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          opts.onProgress?.(1);
          resolve();
        } else {
          reject(new ClarioDeskError('server', `upload failed: ${xhr.status}`));
        }
      };
      xhr.onerror = () => reject(new ClarioDeskError('network', 'upload failed'));
      opts.signal?.addEventListener('abort', () => xhr.abort());
      // RN's XHR reads the file from a { uri, type, name } body.
      const rnFile = { uri: file.uri, type: file.mime, name: file.name } as unknown as Blob;
      if (isVideo) {
        const form = new FormData();
        form.append('file', rnFile);
        xhr.send(form);
      } else {
        xhr.send(rnFile);
      }
    });
  },
};
