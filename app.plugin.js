/**
 * Expo config plugin for @clariodesk/react-native.
 *
 * On `expo prebuild` / EAS Build it injects the iOS usage strings the device
 * key + attachment picker need, and (opt-in) the Android 13+ notification
 * permission. It's a no-op in Expo Go (plugins only run during prebuild). The
 * hardware-backed key path requires a dev build; in Expo Go the SDK falls back
 * to a software key with no code change.
 *
 * Usage (app.json / app.config.js):
 *   { "expo": { "plugins": ["@clariodesk/react-native"] } }
 *   // or parameterized:
 *   { "expo": { "plugins": [["@clariodesk/react-native", { "enableCamera": false, "enablePush": true }]] } }
 *
 * @react-native-firebase/messaging (via @clariodesk/react-native-push) handles
 * the heavy push/Firebase config itself — this plugin only adds the Android
 * runtime-notification permission when `enablePush` is set.
 */
const {
  withInfoPlist,
  withAndroidManifest,
  AndroidConfig,
  createRunOncePlugin,
} = require('@expo/config-plugins');

const pkg = require('./package.json');

const DEFAULTS = {
  enablePhotos: true,
  enableCamera: true,
  enablePush: false,
  faceIdUsageDescription: 'Protects your in-app support session on this device.',
  photoLibraryUsageDescription:
    'Attach photos and videos to your support messages.',
  cameraUsageDescription:
    'Take a photo or video to attach to your support message.',
  microphoneUsageDescription:
    'Record a video to attach to your support message.',
};

const withClarioDeskInfoPlist = (config, props) =>
  withInfoPlist(config, (cfg) => {
    const plist = cfg.modResults;
    // The Secure Enclave key is generated biometry-free, but iOS still wants a
    // Face ID usage string present for the framework.
    plist.NSFaceIDUsageDescription =
      plist.NSFaceIDUsageDescription ?? props.faceIdUsageDescription;
    if (props.enablePhotos) {
      plist.NSPhotoLibraryUsageDescription =
        plist.NSPhotoLibraryUsageDescription ??
        props.photoLibraryUsageDescription;
    }
    if (props.enableCamera) {
      plist.NSCameraUsageDescription =
        plist.NSCameraUsageDescription ?? props.cameraUsageDescription;
      plist.NSMicrophoneUsageDescription =
        plist.NSMicrophoneUsageDescription ?? props.microphoneUsageDescription;
    }
    return cfg;
  });

const withClarioDeskAndroidPush = (config) =>
  withAndroidManifest(config, (cfg) => {
    // Android 13+ requires POST_NOTIFICATIONS to show notifications.
    AndroidConfig.Permissions.addPermission(
      cfg.modResults,
      'android.permission.POST_NOTIFICATIONS'
    );
    return cfg;
  });

const withClarioDesk = (config, props) => {
  const opts = { ...DEFAULTS, ...(props ?? {}) };
  config = withClarioDeskInfoPlist(config, opts);
  if (opts.enablePush) config = withClarioDeskAndroidPush(config);
  return config;
};

module.exports = createRunOncePlugin(withClarioDesk, pkg.name, pkg.version);
