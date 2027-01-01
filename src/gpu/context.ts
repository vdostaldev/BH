import type { ErrorLog } from '../core/errorLog';

const WANTED_FEATURES: readonly GPUFeatureName[] = ['shader-f16', 'timestamp-query'];

export function pickFeatures(available: ReadonlySet<string>): GPUFeatureName[] {
  return WANTED_FEATURES.filter((f) => available.has(f));
}

export class StartupError extends Error {}

export interface GpuContext {
  adapter: GPUAdapter;
  device: GPUDevice;
  hasF16: boolean;
  hasTimestamps: boolean;
  /** Releases the device on purpose, so its loss is not reported as an error. */
  release(): void;
}

export async function createGpuContext(log: ErrorLog, onLost: () => void): Promise<GpuContext> {
  if (!window.isSecureContext)
    throw new StartupError('WebGPU needs HTTPS, and this page was opened over an insecure address.');
  if (!navigator.gpu)
    throw new StartupError(
      'This browser has no WebGPU (navigator.gpu is missing). On iPad it needs iPadOS 26 and Safari 26 or later.',
    );
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter)
    throw new StartupError('The browser has WebGPU but offered no GPU adapter.');

  const device = await adapter.requestDevice({
    requiredFeatures: pickFeatures(adapter.features),
  });

  let released = false;
  device.addEventListener('uncapturederror', (event) => {
    log.add('gpu', event.error.message, event.error.constructor.name);
  });
  void device.lost.then((info) => {
    if (released) return;
    log.add('device-lost', info.message || 'The browser gave no reason.', `reason: ${info.reason}`);
    onLost();
  });

  return {
    adapter,
    device,
    hasF16: device.features.has('shader-f16'),
    hasTimestamps: device.features.has('timestamp-query'),
    release() {
      released = true;
      device.destroy();
    },
  };
}
