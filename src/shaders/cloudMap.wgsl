// Gas clouds as a map of the disk plane: angle across, log of the radius down.
// Every parcel is a soft spot that adds its share to the sums in the map: optical
// depth, and with it as weight temperature, dr/dτ and angular momentum.
// Needs cloudCommon.wgsl.

struct Parcel {
  // Radius, dr/dτ, angle, angular momentum
  @location(0) state: vec4f,
  // Temperature over the maximum of the disk, and optical depth times area
  @location(1) gas: vec2f,
  // See parcelShape in src/physics/cloud.ts
  @location(2) shape: vec3f,
}

struct Spot {
  @builtin(position) position: vec4f,
  @location(0) offset: vec2f,
  @location(1) @interpolate(flat) sums: vec4f,
}

// How many standard deviations of a spot are drawn
const REACH = 3.0;

@vertex
fn vertexMain(parcel: Parcel, @builtin(vertex_index) index: u32) -> Spot {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let offset = corners[index % 6u] * REACH;
  var place = cloudPlace(parcel.state.x, parcel.state.z);
  if (index >= 6u) {
    // A second copy one turn away, for spots that reach across the seam
    place.x += select(1.0, -1.0, place.x > 0.5);
  }
  let shape = parcel.shape;
  place += vec2f(shape.x * offset.x, shape.y * offset.x + shape.z * offset.y) / vec2f(TURN, CLOUD_RANGE);

  // A normal distribution covers 2π times the product of its deviations. Spread over
  // that area, the mass of the parcel stays the same however it is stretched
  let r = parcel.state.x;
  let depth = parcel.gas.y / (TURN * shape.x * shape.z * r * r);
  var spot: Spot;
  spot.position = vec4f(place.x * 2.0 - 1.0, 1.0 - place.y * 2.0, 0.0, 1.0);
  spot.offset = offset;
  spot.sums = depth * vec4f(1.0, parcel.gas.x, parcel.state.y, parcel.state.w);
  return spot;
}

@fragment
fn fragmentMain(@location(0) offset: vec2f, @location(1) @interpolate(flat) sums: vec4f) -> @location(0) vec4f {
  return sums * exp(-0.5 * dot(offset, offset));
}
