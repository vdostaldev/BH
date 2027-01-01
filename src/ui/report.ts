import type { App } from '../app';

export type ReportRow = [label: string, value: string];

const MIB = 1024 * 1024;

function yesNo(value: boolean, yes: string, no: string): string {
  return value ? yes : no;
}

/** What the browser and the GPU offer. Shown in the panel and added to copied errors. */
export function systemReport(app: App): ReportRow[] {
  const rows: ReportRow[] = [['Build', `${__BUILD_COMMIT__}, ${__BUILD_TIME__} UTC`]];
  const gpu = app.gpu;
  if (gpu) {
    const { vendor, architecture, device, description } = gpu.adapter.info;
    const limits = gpu.adapter.limits;
    rows.push(
      ['GPU', [...new Set([vendor, architecture, device, description])].filter(Boolean).join(', ') || 'not named'],
      ['GPU timing', yesNo(gpu.hasTimestamps, 'timestamp-query', 'estimated, no timestamp-query')],
      ['16-bit shaders', yesNo(gpu.hasF16, 'shader-f16', 'not available')],
    );
    const rate = app.displayRate;
    rows.push(
      ['Display loop', rate === null ? 'irregular or still measuring' : `${rate} Hz`],
      ['Traced picture', `${app.size.width} × ${app.size.height} px`],
      ['Canvas', `${app.canvas.width} × ${app.canvas.height} px, ${window.devicePixelRatio}× scale`],
      ['HDR display', yesNo(matchMedia('(dynamic-range: high)').matches, 'yes', 'not reported')],
      ['Texture limit', `${limits.maxTextureDimension2D} px`],
      ['Buffer limit', `${Math.round(limits.maxBufferSize / MIB)} MiB`],
      ['Workgroup limit', `${limits.maxComputeInvocationsPerWorkgroup} invocations`],
      ['All features', [...gpu.adapter.features].sort().join(', ') || 'none'],
    );
  }
  rows.push(['Browser', navigator.userAgent]);
  return rows;
}

export function reportText(app: App): string {
  return systemReport(app)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');
}
