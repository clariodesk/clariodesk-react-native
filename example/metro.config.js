// Metro config so the example can resolve the SDK from the parent folder
// (linked via `file:..`) while keeping a single copy of react / react-native.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const packageRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);

// Watch the SDK source so edits hot-reload into the example.
config.watchFolders = [packageRoot];

// Resolve modules from the example first, then the SDK; force a single React.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(packageRoot, 'node_modules'),
];
config.resolver.extraNodeModules = {
  react: path.resolve(projectRoot, 'node_modules/react'),
  'react-native': path.resolve(projectRoot, 'node_modules/react-native'),
};

// The SDK exposes its subpaths (`/ui`, `/hooks`) through the package.json
// `exports` map; Expo 51's Metro ignores subpath exports unless this is on.
config.resolver.unstable_enablePackageExports = true;

// Force a SINGLE copy of react / react-native. The SDK is linked via `file:..`
// and npm 7 auto-installs its peer deps, so it carries its own react copy —
// two React instances → "Invalid hook call" / "useSyncExternalStore of null".
// Redirect every react / react-native import (from anywhere, incl. the SDK) to
// the example's copy.
const SINGLETONS = ['react', 'react-native'];
const exampleModules = path.resolve(projectRoot, 'node_modules');
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const root = moduleName.split('/')[0];
  if (SINGLETONS.includes(root)) {
    return context.resolveRequest(
      { ...context, originModulePath: path.join(exampleModules, '_.js') },
      moduleName,
      platform
    );
  }
  return (defaultResolveRequest ?? context.resolveRequest)(
    context,
    moduleName,
    platform
  );
};

module.exports = config;
