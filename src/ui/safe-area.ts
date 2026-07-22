/**
 * Zero-dep safe-area + keyboard helpers for the pre-built UI. The UI layer must
 * not hard-depend on `react-native-safe-area-context` (it would pull a native
 * module into every host), so the bottom home-indicator inset is derived from a
 * platform heuristic instead — enough to keep the composer / reopen bar off the
 * home indicator on notched iPhones.
 */
import { useEffect, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions } from 'react-native';

/**
 * Bottom safe-area inset (home indicator). iPhones with a home indicator report
 * a window long-edge ≥ 812pt; those get the standard 34pt. Older iPhones (Touch
 * ID) and Android — where the system already insets the nav bar — get 0.
 */
export function useBottomInset(): number {
  const { height, width } = useWindowDimensions();
  if (Platform.OS !== 'ios') return 0;
  const homeIndicator = Math.max(height, width) >= 812;
  return homeIndicator ? 34 : 0;
}

/** True while the soft keyboard is shown — lets the composer drop its bottom
 *  inset when lifted (the keyboard already covers the home indicator). */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvt, () => setVisible(true));
    const hide = Keyboard.addListener(hideEvt, () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}
