// Tone curve: AgX by Troy Sobotka, in the polynomial form by Benjamin Wrensch.
// Bright colours lose saturation on their way to white instead of turning into
// a pure red, yellow or cyan, so blue-white and amber gas keep their hue.

const AGX_LOWEST = -12.47393; // stops
const AGX_HIGHEST = 4.026069;
// "Look" on top of the neutral curve: more contrast and colour
const CONTRAST = 1.35;
const SATURATION = 1.5;

/// Linear light to display values (sRGB, already encoded)
fn toneCurve(light: vec3f) -> vec3f {
  let inset = mat3x3f(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104,
  );
  let outset = mat3x3f(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116,
  );
  let stops = log2(max(inset * light, vec3f(1e-10)));
  let x = clamp((stops - AGX_LOWEST) / (AGX_HIGHEST - AGX_LOWEST), vec3f(0.0), vec3f(1.0));
  let x2 = x * x;
  let x4 = x2 * x2;
  let curve = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  let contrasted = pow(max(curve, vec3f(0.0)), vec3f(CONTRAST));
  let grey = dot(contrasted, vec3f(0.2126, 0.7152, 0.0722));
  return clamp(outset * mix(vec3f(grey), contrasted, SATURATION), vec3f(0.0), vec3f(1.0));
}
