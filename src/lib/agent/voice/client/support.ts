import type { VoiceSupport } from './call-state';
import { getRecognition } from './browser-call';

export function detectVoiceSupport(): VoiceSupport {
  return {
    live: !!navigator.mediaDevices?.getUserMedia && 'AudioContext' in window && 'WebSocket' in window,
    browser: !!getRecognition() && 'speechSynthesis' in window,
  };
}
