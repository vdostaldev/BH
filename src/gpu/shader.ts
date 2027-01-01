export type ShaderMessage = Pick<GPUCompilationMessage, 'type' | 'lineNum' | 'linePos' | 'message'>;

export class ShaderError extends Error {
  constructor(
    message: string,
    readonly detail: string,
  ) {
    super(message);
  }
}

export function formatShaderMessages(source: string, messages: readonly ShaderMessage[]): string {
  const lines = source.split('\n');
  return messages
    .filter((m) => m.type === 'error')
    .map((m) => {
      const line = lines[m.lineNum - 1];
      if (line === undefined) return m.message;
      const pointer = ' '.repeat(Math.max(0, m.linePos - 1)) + '^';
      return `${m.lineNum}:${m.linePos} ${m.message}\n${line}\n${pointer}`;
    })
    .join('\n\n');
}

/** Compiles WGSL and throws a ShaderError with the offending lines on failure. */
export async function compileShader(
  device: GPUDevice,
  name: string,
  source: string,
): Promise<GPUShaderModule> {
  device.pushErrorScope('validation');
  const shader = device.createShaderModule({ label: name, code: source });
  const scope = device.popErrorScope();
  const [info, error] = await Promise.all([shader.getCompilationInfo(), scope]);
  const detail = formatShaderMessages(source, info.messages);
  if (detail || error)
    throw new ShaderError(`${name} failed to compile`, detail || error?.message || '');
  return shader;
}

/** Pipeline creation can fail after compilation succeeded, for example in Metal. */
export async function buildPipeline<T>(name: string, create: Promise<T>): Promise<T> {
  try {
    return await create;
  } catch (error) {
    throw new ShaderError(
      `${name} pipeline could not be created`,
      error instanceof Error ? error.message : String(error),
    );
  }
}
