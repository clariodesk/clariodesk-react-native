// Secure RNG polyfill — MUST be the very first import (the SDK's device-key
// signing + request nonces need crypto.getRandomValues).
import 'react-native-get-random-values';

import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Button,
  SafeAreaView,
  StyleSheet,
  Text,
} from 'react-native';
import { ClarioDesk } from '@clariodesk/react-native';
// The PRE-BUILT drop-in chat UI — wrap once, then openInbox() from anywhere.
import { ClarioDeskProvider, openInbox } from '@clariodesk/react-native/ui';
// Ready-made Expo picker + JPEG normalizer (lights up the composer attach button).
import { createExpoAttachments } from '@clariodesk/react-native/expo';
// Premium attach-sheet icons. Lucide components take { size, color } directly,
// so they drop straight into ClarioDesk's optional `icons` seam.
import { ImageIcon, Camera, Video, FileText, Paperclip, Send, X } from 'lucide-react-native';

// Your ClarioDesk publishable key + API base URL.
// Get a key from the dashboard (Settings → API keys). BASE_URL defaults to
// production; point it at a local server only for development.
const API_KEY = 'pk_live_YOUR_PUBLISHABLE_KEY';
const BASE_URL = 'http://localhost:3000';

function Launcher() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      // SSE transport (Centrifugo is off locally — same as the Flutter demo).
      await ClarioDesk.init({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        experimentalCentrifugo: false,
        // Photos / videos / files on messages — the prebuilt UI picks this up.
        attachments: createExpoAttachments(),
      });
      // Optional: label this device's end-user. Metadata only.
      await ClarioDesk.identify({ externalId: 'demo-user', email: 'demo@acme.com' });
      setReady(true);
    })().catch((e) => console.error('ClarioDesk init failed', e));
  }, []);

  // Auto-present the pre-built inbox once the device is registered (parity with
  // the Flutter prebuilt_ui_demo DEMO_SCREEN=inbox auto-open).
  useEffect(() => {
    if (ready) openInbox();
  }, [ready]);

  return (
    <SafeAreaView style={styles.center}>
      {ready ? (
        <Button title="Open support (pre-built UI)" onPress={() => openInbox()} />
      ) : (
        <>
          <ActivityIndicator />
          <Text style={styles.muted}>Registering device…</Text>
        </>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <ClarioDeskProvider
      theme={{ primary: '#6E56CF' }}
      icons={{
        photo: ImageIcon,
        camera: Camera,
        video: Video,
        file: FileText,
        attach: Paperclip,
        send: Send,
        close: X,
      }}
    >
      <Launcher />
    </ClarioDeskProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  muted: { color: '#888', padding: 16 },
});
