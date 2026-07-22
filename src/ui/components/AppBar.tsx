/**
 * Top app bar (parity with the Flutter `CdAppBar`): fixed 56pt height, a leading
 * control that auto-resolves back↔close (pop the in-modal stack vs dismiss), an
 * optional title or title node, and an optional trailing action node.
 */
import * as React from 'react';
import { Pressable, Text, View } from 'react-native';

import { useUi } from '../context';

export function AppBar({
  title,
  titleNode,
  action,
}: {
  title?: string;
  titleNode?: React.ReactNode;
  action?: React.ReactNode;
}): React.ReactElement {
  const { theme, pop, canPop } = useUi();
  return (
    <View
      style={{
        height: 56,
        paddingHorizontal: 4,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: theme.appBarBackground,
        borderBottomWidth: theme.borderWidth,
        borderBottomColor: theme.componentBorder,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={canPop ? 'Back' : 'Close'}
        onPress={pop}
        hitSlop={8}
        style={({ pressed }) => ({
          width: 32,
          height: 32,
          borderRadius: 16,
          marginLeft: 8,
          marginRight: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.componentBackground,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Text
          style={{
            fontSize: canPop ? 20 : 14,
            lineHeight: canPop ? 22 : 17,
            fontWeight: '600',
            color: theme.secondaryText,
          }}
        >
          {canPop ? '‹' : '✕'}
        </Text>
      </Pressable>

      <View style={{ flex: 1, justifyContent: 'center' }}>
        {titleNode != null ? (
          titleNode
        ) : (
          <Text
            numberOfLines={1}
            style={{
              color: theme.appBarForeground,
              fontSize: 17,
              fontWeight: '700',
              letterSpacing: -0.2,
              fontFamily: theme.fontFamily,
            }}
          >
            {title}
          </Text>
        )}
      </View>

      <View style={{ minWidth: 44, height: 44, alignItems: 'flex-end', justifyContent: 'center', paddingRight: 4 }}>
        {action}
      </View>
    </View>
  );
}
