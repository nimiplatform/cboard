const DEV_API_URL = process.env.REACT_APP_DEV_API_URL || null;
export const ARASAAC_BASE_PATH_API = 'https://api.arasaac.org/api/';
export const GLOBALSYMBOLS_BASE_PATH_API = 'https://globalsymbols.com/api/v1/';

// Nimi standalone carriers run 100% offline/local-first without a Cboard cloud API.
export const API_URL = DEV_API_URL
  ? DEV_API_URL.endsWith('/')
    ? DEV_API_URL
    : `${DEV_API_URL}/`
  : 'http://127.0.0.1:0/';

export const APP_VERSION = process.env.REACT_APP_VERSION || '0.1.1-nimi';

// Third-party cloud keys intentionally stripped for Nimi local-first privacy.
export const AZURE_INST_KEY = '';
export const AZURE_APPINSIGHTS_CONNECTION_STRING = '';
export const AZURE_SPEECH_SUBSCR_KEY = '';
export const AZURE_SPEECH_SERVICE_REGION = '';
export const AZURE_VOICES_BASE_PATH_API = '';

export const NODE_ENV = process.env.NODE_ENV;
export const IS_PRODUCTION = NODE_ENV === 'production';
export const ADSENSE_ON_PRODUCTION = false;
export const ADSENSE_CLIENT = '';
export const ADD_SLOT_SETTINGS_TOP = '';

// Apple & iOS related constants
const userAgent =
  typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const IS_BROWSING_FROM_APPLE = /iPad|iPhone|iPod|Mac/.test(userAgent);
export const IS_BROWSING_FROM_APPLE_TOUCH =
  IS_BROWSING_FROM_APPLE &&
  typeof document !== 'undefined' &&
  'ontouchend' in document;
export const IS_BROWSING_FROM_SAFARI =
  userAgent.indexOf('Safari') > -1 &&
  userAgent.indexOf('Chrome') === -1 &&
  !userAgent.match(/crios/i) &&
  !userAgent.match(/fxios/i) &&
  !userAgent.match(/Opera|OPT\//);

export const PAYPAL_CLIENT_ID = '';
export const GOOGLE_FIREBASE_WEB_CLIENT_ID = '';
export const ELEVENLABS_API_BASE_URL = 'https://api.elevenlabs.io';
