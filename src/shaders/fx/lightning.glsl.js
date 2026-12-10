/**
 * GLSL for events/Lightning.js.
 */

export const BOLT_VERT = /* glsl */`
  attribute vec3 aOther;
  attribute float aSide;
  attribute float aWidth;
  attribute float aBright;
  attribute float aTravel;
  uniform float uWidthMul;
  uniform float uPixelHeight;
  varying float vSide;
  varying float vBright;
  varying float vTravel;
  void main(){
    vSide = aSide;
    vBright = aBright;
    vTravel = aTravel;
    vec4 a = modelViewMatrix * vec4(position, 1.0);
    vec4 b = modelViewMatrix * vec4(aOther, 1.0);
    vec3 d = normalize(b.xyz - a.xyz + 1e-5);
    vec3 across = cross(d, normalize(-a.xyz));
    vec3 n = across / max(length(across), 0.0001);
    // Keep a minimum on-screen width so distant bolts don't alias to nothing.
    float pixel = (2.0 * max(-a.z, 0.01)) / (projectionMatrix[1][1] * uPixelHeight);
    float w = max(aWidth, pixel * 0.51) * uWidthMul;
    a.xyz += n * aSide * w;
    gl_Position = projectionMatrix * a;
  }`;

export const BOLT_FRAG = /* glsl */`
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uFalloff;
  uniform float uTravel;
  varying float vSide;
  varying float vBright;
  varying float vTravel;
  void main(){
    float head = 1.0 - smoothstep(uTravel - 0.012, uTravel, vTravel);
    float k = exp(-vSide * vSide * uFalloff) * (1.0 - smoothstep(0.72, 1.0, abs(vSide))) * head;
    gl_FragColor = vec4(uColor * k * vBright * uIntensity, 1.0);
  }`;
