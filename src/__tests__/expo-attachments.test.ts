/**
 * The blessed Expo attachment adapters (`@clariodesk/react-native/expo`). The
 * Expo native modules are virtually mocked — these tests pin the seam contract:
 * asset → PickedAsset mapping, permission-denied → empty, cross-version
 * `mediaTypes` handling, and the normalize (probe → downscale → JPEG) flow.
 */
import {
  createExpoImageNormalizer,
  createExpoMediaPicker,
} from '../expo';

// — virtual mocks for the optional Expo peers ————————————————————————————————

const imagePicker = {
  MediaTypeOptions: { Images: 'Images', Videos: 'Videos', All: 'All' },
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestMediaLibraryPermissionsAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
};
const documentPicker = { getDocumentAsync: jest.fn() };
const manipulator = {
  manipulateAsync: jest.fn(),
  SaveFormat: { JPEG: 'jpeg' },
};

jest.mock('expo-image-picker', () => imagePicker, { virtual: true });
jest.mock('expo-document-picker', () => documentPicker, { virtual: true });
jest.mock('expo-image-manipulator', () => manipulator, { virtual: true });

beforeEach(() => {
  jest.clearAllMocks();
  imagePicker.requestMediaLibraryPermissionsAsync.mockResolvedValue({ granted: true });
  imagePicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  // uriSize() fetches the file into a Blob to read its byte length.
  (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue({
    blob: async () => ({ size: 4242 }),
  });
});

describe('createExpoMediaPicker', () => {
  test('maps a library image asset to PickedAsset', async () => {
    imagePicker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: 'file:///img.heic',
          width: 3024,
          height: 4032,
          fileName: 'IMG.HEIC',
          fileSize: 6018901,
          mimeType: 'image/heic',
          type: 'image',
        },
      ],
    });
    const picked = await createExpoMediaPicker().pickFromLibrary({ media: ['image'], limit: 4 });
    expect(picked).toEqual([
      {
        uri: 'file:///img.heic',
        mime: 'image/heic',
        kind: 'image',
        filename: 'IMG.HEIC',
        width: 3024,
        height: 4032,
        sizeBytes: 6018901,
      },
    ]);
  });

  test('uses the MediaTypeOptions enum on SDK ≤51 (image+video → All)', async () => {
    imagePicker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [] });
    await createExpoMediaPicker().pickFromLibrary({ media: ['image', 'video'], limit: 1 });
    expect(imagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: 'All', selectionLimit: 1 })
    );
  });

  test('denied permission resolves to an empty selection (no throw)', async () => {
    imagePicker.requestMediaLibraryPermissionsAsync.mockResolvedValue({ granted: false });
    const picked = await createExpoMediaPicker().pickFromLibrary({ media: ['image'], limit: 4 });
    expect(picked).toEqual([]);
    expect(imagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
  });

  test('a canceled pick yields nothing', async () => {
    imagePicker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    const picked = await createExpoMediaPicker().pickFromLibrary({ media: ['image'], limit: 4 });
    expect(picked).toEqual([]);
  });

  test('document picks map to kind=file with a fallback mime', async () => {
    documentPicker.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///doc.pdf', name: 'doc.pdf', size: 999, mimeType: 'application/pdf' }, { uri: 'file:///x', name: 'x' }],
    });
    const picked = await createExpoMediaPicker().pickFiles({ limit: 4 });
    expect(picked).toEqual([
      { uri: 'file:///doc.pdf', mime: 'application/pdf', kind: 'file', filename: 'doc.pdf', sizeBytes: 999 },
      { uri: 'file:///x', mime: 'application/octet-stream', kind: 'file', filename: 'x', sizeBytes: undefined },
    ]);
  });
});

describe('createExpoImageNormalizer', () => {
  test('downscales an oversize image, re-encodes JPEG, and reports byte size', async () => {
    // Probe pass reports the source dims (> maxEdge on the long edge).
    manipulator.manipulateAsync
      .mockResolvedValueOnce({ uri: 'file:///probe.jpg', width: 4000, height: 3000 })
      .mockResolvedValueOnce({ uri: 'file:///out.jpg', width: 2048, height: 1536 });

    const out = await createExpoImageNormalizer().toJpeg('file:///img.heic', {
      maxEdge: 2048,
      quality: 85,
    });

    expect(out).toEqual({ uri: 'file:///out.jpg', width: 2048, height: 1536, sizeBytes: 4242 });
    // Second (resize) pass downscales by the longer edge (width here).
    expect(manipulator.manipulateAsync).toHaveBeenLastCalledWith(
      'file:///img.heic',
      [{ resize: { width: 2048 } }],
      { compress: 0.85, format: 'jpeg' }
    );
  });

  test('a small image is only re-encoded (no resize action)', async () => {
    manipulator.manipulateAsync
      .mockResolvedValueOnce({ uri: 'file:///probe.jpg', width: 800, height: 600 })
      .mockResolvedValueOnce({ uri: 'file:///out.jpg', width: 800, height: 600 });

    const out = await createExpoImageNormalizer().toJpeg('file:///small.png', {
      maxEdge: 2048,
      quality: 85,
    });

    expect(out.width).toBe(800);
    expect(manipulator.manipulateAsync).toHaveBeenLastCalledWith(
      'file:///small.png',
      [],
      { compress: 0.85, format: 'jpeg' }
    );
  });
});
