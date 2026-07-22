/**
 * Centered tap-to-retry / informational state used by the inbox + thread error
 * and empty branches. Whole area is tappable when `onPress` is given.
 */
import * as React from 'react';
import { Pressable, Text, View } from 'react-native';

import { useTheme } from '../context';

export function EmptyState({
  message,
  onPress,
}: {
  message: string;
  onPress?: () => void;
}): React.ReactElement {
  const theme = useTheme();
  const body = (
    <Text
      style={{
        color: theme.secondaryText,
        fontSize: 14,
        textAlign: 'center',
        fontFamily: theme.fontFamily,
      }}
    >
      {message}
    </Text>
  );
  if (onPress == null) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        {body}
      </View>
    );
  }
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={{ padding: 24, minHeight: 44, justifyContent: 'center' }}
      >
        {body}
      </Pressable>
    </View>
  );
}
