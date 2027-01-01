// A load of adjustable length, to check GPU timestamps against the clock.

struct Load {
  iterations: u32,
}

@group(0) @binding(0) var<uniform> load: Load;
@group(0) @binding(1) var<storage, read_write> values: array<f32, 65536>;

@compute @workgroup_size(64)
fn computeMain(@builtin(global_invocation_id) id: vec3u) {
  var x = vec4f(0.1, 0.2, 0.3, 0.4) + f32(id.x) * 1e-5;
  for (var i = 0u; i < load.iterations; i++) {
    x = fract(x * 1.37 + x.yzwx * 0.61 + 0.123);
  }
  values[id.x] = x.x + x.y + x.z + x.w;
}
