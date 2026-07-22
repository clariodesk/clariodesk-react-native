/**
 * Unit tests run in plain Node (not the RN preset): the SDK core is
 * framework-agnostic TypeScript, and every module that touches `react-native`
 * or an Expo native module is loaded lazily, so nothing under test pulls the
 * native runtime in. This keeps the crypto/canonical/store/SSE suites fast and
 * runnable in CI without a Metro bundler.
 */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: { strict: true, esModuleInterop: true } }],
  },
};
