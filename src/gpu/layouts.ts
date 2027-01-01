// Layouts are written out, because some formats used here cannot be filtered
// and a browser may assume otherwise when it derives them from the shader.

export const uniform = (binding: number, visibility: number, hasDynamicOffset = false): GPUBindGroupLayoutEntry => ({
  binding,
  visibility,
  buffer: { type: 'uniform', hasDynamicOffset },
});

export const read = (
  binding: number,
  visibility: number,
  sampleType: GPUTextureSampleType = 'unfilterable-float',
  viewDimension: GPUTextureViewDimension = '2d',
): GPUBindGroupLayoutEntry => ({ binding, visibility, texture: { sampleType, viewDimension } });

export const sampler = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
  binding,
  visibility,
  sampler: { type: 'filtering' },
});

export const table = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
  binding,
  visibility,
  buffer: { type: 'read-only-storage' },
});

export const write = (
  binding: number,
  format: GPUTextureFormat,
  viewDimension: GPUTextureViewDimension = '2d',
): GPUBindGroupLayoutEntry => ({
  binding,
  visibility: GPUShaderStage.COMPUTE,
  storageTexture: { access: 'write-only', format, viewDimension },
});

export const pipelineLayout = (device: GPUDevice, ...groups: GPUBindGroupLayoutEntry[][]): GPUPipelineLayout =>
  device.createPipelineLayout({
    bindGroupLayouts: groups.map((entries) => device.createBindGroupLayout({ entries })),
  });

/** Binds resources in the order of their binding numbers. */
export const bind = (
  device: GPUDevice,
  pipeline: GPUComputePipeline | GPURenderPipeline,
  resources: GPUBindingResource[],
  group = 0,
): GPUBindGroup =>
  device.createBindGroup({
    layout: pipeline.getBindGroupLayout(group),
    entries: resources.map((resource, binding) => ({ binding, resource })),
  });

/** A texture that one pass writes and the next one reads. */
export const target = (device: GPUDevice, label: string, format: GPUTextureFormat, size: [width: number, height: number]): GPUTexture =>
  device.createTexture({
    label,
    size,
    format,
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
  });
