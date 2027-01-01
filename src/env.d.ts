declare const __BUILD_COMMIT__: string;
declare const __BUILD_TIME__: string;

interface Window {
  /** Set by the inline script in index.html, which catches errors before the bundle runs. */
  __boot: { errors: string[]; started: boolean };
}
