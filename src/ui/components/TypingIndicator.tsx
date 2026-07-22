/**
 * Incoming "support is typing" indicator — a received-style bubble with three
 * dots rippling left→right. A SINGLE `accessibilityLiveRegion="polite"` node so
 * a screen reader announces it once (never two → double-speak). Honors reduced
 * motion (static dots). Parity with the Flutter `_CdTypingRow`.
 */
import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, View } from 'react-native';

import { useStrings, useTheme } from '../context';

export function TypingIndicator(): React.ReactElement {
  const theme = useTheme();
  const strings = useStrings();
  const [reduceMotion, setReduceMotion] = useState(false);
  // One driver per dot so each can fade on its own phase-shifted schedule.
  const dots = useMemo(
    () => [new Animated.Value(0.3), new Animated.Value(0.3), new Animated.Value(0.3)],
    []
  );

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (v) => {
        if (mounted) setReduceMotion(v);
      },
      () => {}
    );
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) =>
      setReduceMotion(v)
    );
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      dots.forEach((d) => {
        d.stopAnimation();
        d.setValue(0.55);
      });
      return;
    }
    // Each dot pulses 0.3→1→0.3 over ~733ms, staggered by 220ms (ripple).
    const loops = dots.map((d, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 220),
          Animated.timing(d, {
            toValue: 1,
            duration: 366,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(d, {
            toValue: 0.3,
            duration: 366,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          // Pad the tail so all three loops realign each cycle.
          Animated.delay((dots.length - 1 - i) * 220),
        ])
      )
    );
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [dots, reduceMotion]);

  const radius = Math.max(theme.cornerRadius, 16) + 2;
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${strings.supportName} ${strings.typingLabel}`}
      style={{ flexDirection: 'row' }}
    >
      <View
        style={{
          backgroundColor: theme.componentBackground,
          borderRadius: radius,
          borderBottomLeftRadius: 6,
          paddingHorizontal: 14,
          paddingVertical: 13,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        {dots.map((d, i) => (
          <Animated.View
            key={i}
            style={{
              width: 7,
              height: 7,
              borderRadius: 3.5,
              backgroundColor: theme.secondaryText,
              marginRight: i < 2 ? 4 : 0,
              opacity: d,
            }}
          />
        ))}
      </View>
    </View>
  );
}
