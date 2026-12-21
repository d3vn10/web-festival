// Three.js r180, MIT (vendor/LICENSE). Shared by both static allowlists.
export const stageAssets = [
  "src/highway-3d.js",
  "vendor/build/three.core.min.js",
  "vendor/build/three.module.min.js",
  "vendor/examples/jsm/geometries/RoundedBoxGeometry.js",
  "vendor/examples/jsm/postprocessing/EffectComposer.js",
  "vendor/examples/jsm/postprocessing/MaskPass.js",
  "vendor/examples/jsm/postprocessing/OutputPass.js",
  "vendor/examples/jsm/postprocessing/Pass.js",
  "vendor/examples/jsm/postprocessing/RenderPass.js",
  "vendor/examples/jsm/postprocessing/ShaderPass.js",
  "vendor/examples/jsm/postprocessing/UnrealBloomPass.js",
  "vendor/examples/jsm/shaders/CopyShader.js",
  "vendor/examples/jsm/shaders/LuminosityHighPassShader.js",
  "vendor/examples/jsm/shaders/OutputShader.js",
].map(file => ['/' + file, [file, 'text/javascript']]);
