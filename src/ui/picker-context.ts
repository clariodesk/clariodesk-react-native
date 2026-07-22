/**
 * Optional `MediaPicker` context. The public `ClarioDesk` facade exposes no
 * picker accessor, so the host opts into attachments by passing a `picker` to
 * `<ClarioDeskProvider>`. When none is provided the composer's attach button is
 * hidden (no picker → no attach affordance), matching the Flutter behaviour.
 */
import { createContext, useContext } from 'react';

import type { MediaPicker } from '../index';

export const PickerContext = createContext<MediaPicker | undefined>(undefined);

export function usePicker(): MediaPicker | undefined {
  return useContext(PickerContext);
}
