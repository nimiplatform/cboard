import { isAndroid } from '../../cordova-util';
import {
  IS_BROWSING_FROM_APPLE,
  IS_BROWSING_FROM_APPLE_TOUCH,
  IS_BROWSING_FROM_SAFARI
} from '../../constants';
import { getStore } from '../../store';
import { synthesizeNimiSpeech } from '../../nimi/ai-speech';
import { getNimiSessionState } from '../../nimi/session-store';

// Local browser Web Speech synthesizer
let synth =
  typeof window !== 'undefined' ? window.speechSynthesis : undefined;

const audioElement =
  typeof Audio !== 'undefined' ? new Audio() : null;

let appleFirstCloudPlay = IS_BROWSING_FROM_APPLE;
let speakQueue = [];
let platformVoices = [];
let activeNimiSpeechAbort = null;

const getStateVoices = () => {
  const store = getStore();
  if (!store) return [];
  const {
    speech: { voices }
  } = store.getState();
  return voices || [];
};

const getConnectionStatus = () => {
  const store = getStore();
  if (!store) return true;
  const {
    app: { isConnected }
  } = store.getState();
  return isConnected;
};

const getActiveLanguage = () => {
  const store = getStore();
  return store?.getState()?.language?.lang || 'en-US';
};

const initAppleUserAgent = () => {
  if (appleFirstCloudPlay && audioElement) {
    audioElement
      .play()
      .then(() => {})
      .catch(() => {});
    audioElement.pause();
    appleFirstCloudPlay = false;
  }
};

const playQueue = () => {
  if (!audioElement || !speakQueue.length) return;
  const current = speakQueue[0];
  const blob =
    current.audioData instanceof Blob
      ? current.audioData
      : new Blob([current.audioData], {
          type: current.mimeType || 'audio/mpeg'
        });
  const objectUrl = window.URL.createObjectURL(blob);
  audioElement.src = objectUrl;
  audioElement.onended = () => {
    window.URL.revokeObjectURL(objectUrl);
    if (speakQueue.length) {
      const finished = speakQueue.shift();
      finished?.endCallback?.();
      if (speakQueue.length) {
        playQueue();
      }
    }
  };
  audioElement.onerror = () => {
    window.URL.revokeObjectURL(objectUrl);
    if (speakQueue.length) {
      const failed = speakQueue.shift();
      failed?.endCallback?.();
      if (speakQueue.length) {
        playQueue();
      }
    }
  };
  audioElement.play().catch((err) => {
    console.error('Error playing synthesized speech audio:', err);
    window.URL.revokeObjectURL(objectUrl);
    if (speakQueue.length) {
      const failed = speakQueue.shift();
      failed?.endCallback?.();
    }
  });
};

const tts = {
  isSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  },

  initElevenLabsInstance() {
    // External third-party ElevenLabs API keys are replaced by Nimi Runtime's `speech` slot.
  },

  async testElevenLabsConnection() {
    return { isValid: false, error: 'USE_NIMI_SPEECH_SLOT' };
  },

  getVoiceByVoiceURI(VoiceURI) {
    const voices = getStateVoices();
    return voices.find((voice) => voice.voiceURI === VoiceURI);
  },

  isConnected() {
    return getConnectionStatus();
  },

  getLocalVoiceByVoiceURI(VoiceURI) {
    return platformVoices.find((voice) => voice.voiceURI === VoiceURI);
  },

  _getPlatformVoices() {
    try {
      if (!synth && typeof window !== 'undefined') {
        synth = window.speechSynthesis;
      }
      if (!synth || typeof synth.getVoices !== 'function') {
        return [];
      }
      const voices = synth.getVoices();
      const voiceList = voices?._list || voices;
      return Array.isArray(voiceList) ? voiceList : [];
    } catch (err) {
      console.error('Error getting platform voices:', err.message);
      synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
      return [];
    }
  },

  async fetchAzureVoices() {
    // Hardcoded Azure Speech subscription keys are stripped for Nimi local-first privacy.
    return [];
  },

  async fetchElevenLabsVoices() {
    return [];
  },

  async getPlatformVoicesAsync() {
    return new Promise((resolve) => {
      if (!synth) {
        resolve([]);
        return;
      }
      const VOICES_TIMEOUT = 4000;

      const resolveWithVoices = () => {
        const voices = this._getPlatformVoices();
        platformVoices = voices;
        resolve(voices);
      };

      const supportsVoicesChanged = 'onvoiceschanged' in synth;
      const initialVoices = this._getPlatformVoices();

      if (initialVoices.length > 0 || !supportsVoicesChanged) {
        platformVoices = initialVoices;
        resolve(initialVoices);
        return;
      }

      const timeoutId = setTimeout(() => {
        synth?.removeEventListener?.('voiceschanged', handleVoicesChanged);
        resolveWithVoices();
      }, VOICES_TIMEOUT);

      const handleVoicesChanged = () => {
        clearTimeout(timeoutId);
        synth?.removeEventListener?.('voiceschanged', handleVoicesChanged);
        resolveWithVoices();
      };

      synth.addEventListener('voiceschanged', handleVoicesChanged);
    });
  },

  async getVoices() {
    const local = await this.getPlatformVoicesAsync();
    return Array.isArray(local) ? local : [];
  },

  setTtsEngine() {
    return Promise.resolve([]);
  },

  getTtsEngines() {
    return [];
  },

  getTtsDefaultEngine() {
    return undefined;
  },

  cancel() {
    if (activeNimiSpeechAbort) {
      activeNimiSpeechAbort.abort();
      activeNimiSpeechAbort = null;
    }
    if (audioElement) {
      try {
        audioElement.pause();
      } catch {
        // Ignore pause errors if media not loaded.
      }
    }
    speakQueue = [];
    if (synth && typeof synth.cancel === 'function') {
      synth.cancel();
    }
  },

  _speakWithWebSpeech(text, { voiceURI, pitch = 1, rate = 1, volume = 1, onend }) {
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      onend?.();
      return;
    }
    const localVoice =
      this.getLocalVoiceByVoiceURI(voiceURI) || platformVoices[0] || null;

    const msg = new SpeechSynthesisUtterance(text);
    msg.text = text;
    if (localVoice) {
      msg.voice = localVoice;
      msg.lang = localVoice.lang;
    } else {
      msg.lang = getActiveLanguage();
    }
    msg.pitch = pitch;
    msg.rate = rate;
    msg.volume = volume;
    msg.onend = () => onend?.();
    msg.onerror = () => onend?.();
    if (IS_BROWSING_FROM_SAFARI || IS_BROWSING_FROM_APPLE_TOUCH) {
      synth.cancel();
    }
    synth.speak(msg);
  },

  async speak(
    text,
    { voiceURI, pitch = 1, rate = 1, volume = 1, onend } = {}
  ) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) {
      onend?.();
      return;
    }

    // Optional Nimi Neural TTS (`speech` slot): attempted silently when the
    // user opted in, and falls back gracefully to browser Web Speech whenever
    // Nimi is disconnected or the optional slot is unconfigured.
    if (getNimiSessionState().preferNimiSpeech && audioElement) {
      initAppleUserAgent();
      if (activeNimiSpeechAbort) {
        activeNimiSpeechAbort.abort();
      }
      const controller = new AbortController();
      activeNimiSpeechAbort = controller;

      const result = await synthesizeNimiSpeech({
        text: trimmed,
        language: getActiveLanguage(),
        rate,
        interactive: false,
        signal: controller.signal
      });

      if (activeNimiSpeechAbort === controller) {
        activeNimiSpeechAbort = null;
      }

      if (result.status === 'completed') {
        const copy = new Uint8Array(result.bytes.byteLength);
        copy.set(result.bytes);
        speakQueue.push({
          audioData: copy,
          mimeType: result.mimeType,
          endCallback: onend
        });
        if (audioElement.paused) {
          playQueue();
        }
        return;
      }

      if (result.status === 'cancelled') {
        onend?.();
        return;
      }
      // On 'fallback' or 'error', seamlessly fall through to browser Web Speech.
    }

    if (!platformVoices.length && this.isSupported()) {
      try {
        await this.getVoices();
      } catch (err) {
        console.error(err?.message || err);
      }
    }

    this._speakWithWebSpeech(trimmed, {
      voiceURI,
      pitch,
      rate,
      volume,
      onend
    });
  }
};

export default tts;
