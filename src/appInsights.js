// Azure Application Insights telemetry is disabled in the Nimi adaptation so
// guest and authenticated sessions send zero external telemetry.
export function sanitizeTelemetryUrl(value) {
  return value;
}

export function sanitizeTelemetryText(value) {
  return value;
}

export function detectRuntimePlatform() {
  return 'nimi';
}

export function sanitizeDependencyHeaders() {}

export function sanitizeTelemetryItem() {
  return false;
}

export const appInsights = {
  loadAppInsights() {},
  addTelemetryInitializer() {},
  addDependencyInitializer() {},
  trackPageView() {},
  trackEvent() {},
  trackException() {},
  trackTrace() {},
  setAuthenticatedUserContext() {},
  clearAuthenticatedUserContext() {},
  flush() {},
  context: { application: {} }
};

export const initializeAppInsights = () => {};
