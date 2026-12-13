// Public surface of the gesture module.
export type {
  GestureAction,
  GestureConfig,
  GestureMachine,
  InputEvent,
  PointerKind,
  Zone,
} from './types';
export { DEFAULT_GESTURE_CONFIG } from './types';
export type { GestureConfigOverrides } from './gesture';
export { createGestureMachine } from './gesture';
