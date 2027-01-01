// Counts the ray steps that were really executed. Put in front of a tracing
// shader and call countSteps once per invocation, at the very end of main:
//
//   @compute @workgroup_size(8, 8)
//   fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) index: u32) {
//     var steps = 0u;
//     if (all(id.xy < size)) {
//       steps = tracePixel(id.xy);
//     }
//     countSteps(steps, index);
//   }
//
// Every invocation has to get there. An early `return` for pixels outside of the
// picture makes the barrier below invalid, so use an `if` around the work instead.
// src/gpu/stepCounter.ts owns the buffer and reads it.

struct StepCount {
  low: atomic<u32>,
  high: atomic<u32>,
}

@group(2) @binding(0) var<storage, read_write> stepCount: StepCount;

var<workgroup> groupSteps: atomic<u32>;

fn countSteps(steps: u32, localIndex: u32) {
  atomicAdd(&groupSteps, steps);
  workgroupBarrier();
  if (localIndex == 0u) {
    let sum = atomicLoad(&groupSteps);
    // A frame can take more than 2^32 steps. Each add sees the value before it,
    // so exactly one add notices every time the low half wraps around.
    let before = atomicAdd(&stepCount.low, sum);
    if (before + sum < before) {
      atomicAdd(&stepCount.high, 1u);
    }
  }
}
