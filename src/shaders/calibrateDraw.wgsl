// Stands in for the display pass. Reads the result of the load, so it has to wait for it.

@group(0) @binding(0) var<storage, read> values: array<f32, 65536>;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let p = vec2u(position.xy);
  return vec4f(values[(p.y * 64u + p.x) % 65536u]);
}
