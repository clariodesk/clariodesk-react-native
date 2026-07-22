# ClarioDesk React Native SDK — Troubleshooting

Known build/runtime issues and how to file a useful bug report. (Mirrors the
Flutter SDK's.)

## First: grab a diagnostics snapshot

The SDK never crashes your app and degrades quietly, so problems are often
invisible. Two seams make them observable:

```ts
// 1. A live receipt for every non-fatal SDK event (best-effort failures,
//    dropped queued writes, fatal transitions). Pipe it into Sentry/Crashlytics.
await ClarioDesk.init({
  apiKey: '…',
  onDiagnostic: (d) => Sentry.captureMessage(`${d.code}: ${d.message}`, { extra: d.context }),
});

// 2. A point-in-time health snapshot — paste this into any bug report.
const diag = await ClarioDesk.diagnostics();
console.log(JSON.stringify(diag, null, 2));
// → sdkVersion, platform, connectionState, outboxDepth, isInitialized,
//   isIdentified, lastErrorCodes, deviceId, realtimeTransport
```

Field names match the Flutter SDK, so a pasted ticket reads the same on both.

## Build / setup issues

| Symptom | Cause / fix |
|---|---|
| Realtime never connects on iOS | SSE streaming needs the SDK's XHR/streaming path; verify the host `xhrFactory` (or default) is wired and the API host is reachable from the simulator (`localhost` quirks). |
| `connectivityProvider` recovery feels sluggish | The core ships no native networking dep. Wire `@react-native-community/netinfo` into `init({ connectivityProvider })` so the SDK reconnects + drains the outbox the instant the network returns; without it, recovery waits for app-foreground. |
| Push not split correctly | Firebase native autolinks into every host — push lives in the separate `@clariodesk/react-native-push` package; don't import it from a headless host. |
| `node:` import / type errors running jest | Install the dev deps via `npm ci` (the package is npm/`package-lock.json`-managed; pnpm's stricter hoisting hides the transitive `@types/node`). |

## Runtime behavior (by design — not bugs)

- **Support entry vanished instead of erroring.** `ClarioDesk.isAvailable` went
  `false`: the server declared a terminal end state (key revoked / app
  suspended). Hide your own entry point; it recovers on the next cold start once
  the account heals — no app update. Any queued message is preserved and flushes
  on recovery (never dropped).
- **A message shows "sending…" during an outage.** The durable outbox holds it;
  a `5xx`/`429`/timeout/terminal state keeps it queued. Only a per-message `400`
  validation reject marks it failed → tap-to-retry.
- **A `outbox_corrupt` diagnostic fired.** A malformed persisted outbox payload
  was quarantined (moved to `clariodesk:outbox:quarantine`) and the queue kept
  going — it is never silently wiped.

## Reporting a bug

Include `ClarioDesk.diagnostics()`, the platform + OS + RN version + arch
(old/New), a minimal repro, and any `onDiagnostic` codes captured around the
failure. `lastErrorCodes` + `connectionState` usually pinpoint it.
