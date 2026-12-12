/**
 * Hardware / browser capability probing.
 *
 * The probe is intentionally resilient: every check is optional and the result
 * is always a usable object, even in test/SSR environments.
 */

export interface GpuInfo {
  vendor: string;
  renderer: string;
  tier: 'low' | 'medium' | 'high' | 'ultra';
  software: boolean;
}

export interface Capabilities {
  webgpu: boolean;
  webgl2: boolean;
  webgl1: boolean;
  offscreenCanvas: boolean;
  sharedArrayBuffer: boolean;
  workers: boolean;
  wasm: boolean;
  simd: boolean;
  indexedDB: boolean;
  storageEstimate: { quota: number; usage: number } | null;
  deviceMemoryGB: number;
  hardwareConcurrency: number;
  maxTextureSize: number;
  gpu: GpuInfo;
  /** Reasonable default preset for this device. */
  suggestedQuality: 'low' | 'medium' | 'high' | 'ultra';
  mobile: boolean;
}

function probeWebGL2(): { ok: boolean; webgl1: boolean; maxTextureSize: number; gpu: GpuInfo } {
  const fallbackGpu: GpuInfo = {
    vendor: 'unknown',
    renderer: 'unknown',
    tier: 'medium',
    software: false,
  };
  if (typeof document === 'undefined') {
    return { ok: false, webgl1: false, maxTextureSize: 2048, gpu: fallbackGpu };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ??
      null;
    if (!gl) {
      const gl1 = canvas.getContext('webgl') as WebGLRenderingContext | null;
      return { ok: false, webgl1: !!gl1, maxTextureSize: gl1?.getParameter(gl1.MAX_TEXTURE_SIZE) ?? 2048, gpu: fallbackGpu };
    }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const vendor = String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    const software = /swiftshader|llvmpipe|software|basic render/i.test(renderer);
    let tier: GpuInfo['tier'] = 'medium';
    if (software) tier = 'low';
    else if (/rtx\s?[345]0|rtx\s?40|radeon\s?rx\s?(6|7)|apple\s?m[2-9]|arc\s?a7/i.test(renderer)) tier = 'ultra';
    else if (/gtx\s?1[06]|radeon\s?rx\s?5|apple\s?m1|intel\s?iris\s?xe/i.test(renderer)) tier = 'high';
    else if (/intel|uhd|mali|adreno/i.test(renderer)) tier = 'low';
    return { ok: true, webgl1: true, maxTextureSize, gpu: { vendor, renderer, tier, software } };
  } catch {
    return { ok: false, webgl1: false, maxTextureSize: 2048, gpu: fallbackGpu };
  }
}

function probeSimd(): boolean {
  try {
    // Minimal valid wasm module using i8x16.splat — validates SIMD support.
    const bytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
      0x03, 0x02, 0x01, 0x00, 0x0a, 0x0a, 0x01, 0x08, 0x00,
      0x41, 0x00, 0xfd, 0x0f, 0xfd, 0x0e, 0x0b,
    ]);
    return WebAssembly.validate(bytes);
  } catch {
    return false;
  }
}

export async function probeCapabilities(): Promise<Capabilities> {
  const gl = probeWebGL2();
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as
    | (Navigator & { gpu?: { requestAdapter: () => Promise<unknown> }; deviceMemory?: number })
    | undefined;

  let webgpu = false;
  if (nav?.gpu?.requestAdapter) {
    try {
      const adapter = await nav.gpu.requestAdapter();
      webgpu = !!adapter;
    } catch {
      webgpu = false;
    }
  }

  const deviceMemoryGB = nav?.deviceMemory ?? 8;
  const cores = nav?.hardwareConcurrency ?? 4;
  const mobile = typeof navigator !== 'undefined' && /android|iphone|ipad|mobile/i.test(navigator.userAgent);

  let suggestedQuality: Capabilities['suggestedQuality'] = 'high';
  if (gl.gpu.software || mobile || deviceMemoryGB <= 4 || cores <= 4 || gl.gpu.tier === 'low') suggestedQuality = 'low';
  else if (gl.gpu.tier === 'ultra' && deviceMemoryGB >= 8 && cores >= 8 && !mobile) suggestedQuality = 'ultra';
  else if (gl.gpu.tier === 'high' || (deviceMemoryGB >= 8 && cores >= 8)) suggestedQuality = 'high';
  else suggestedQuality = 'medium';

  let storageEstimate: Capabilities['storageEstimate'] = null;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      storageEstimate = { quota: est.quota ?? 0, usage: est.usage ?? 0 };
    } catch {
      storageEstimate = null;
    }
  }

  return {
    webgpu,
    webgl2: gl.ok,
    webgl1: gl.webgl1,
    offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    workers: typeof Worker !== 'undefined',
    wasm: typeof WebAssembly !== 'undefined',
    simd: probeSimd(),
    indexedDB: typeof indexedDB !== 'undefined',
    storageEstimate,
    deviceMemoryGB,
    hardwareConcurrency: cores,
    maxTextureSize: gl.maxTextureSize,
    gpu: gl.gpu,
    suggestedQuality,
    mobile,
  };
}

export const QUALITY_PRESETS = {
  low: {
    resolutionScale: 0.65,
    shadows: false,
    ssao: false,
    ssr: false,
    bloom: false,
    volumetricFog: false,
    shadowMapSize: 1024 as const,
    samples: 0,
    maxTextureSize: 1024 as const,
    lodBias: 0.6,
  },
  medium: {
    resolutionScale: 0.85,
    shadows: true,
    ssao: false,
    ssr: false,
    bloom: true,
    volumetricFog: false,
    shadowMapSize: 1024 as const,
    samples: 0,
    maxTextureSize: 2048 as const,
    lodBias: 0.85,
  },
  high: {
    resolutionScale: 1,
    shadows: true,
    ssao: true,
    ssr: false,
    bloom: true,
    volumetricFog: true,
    shadowMapSize: 2048 as const,
    samples: 4,
    maxTextureSize: 4096 as const,
    lodBias: 1,
  },
  ultra: {
    resolutionScale: 1,
    shadows: true,
    ssao: true,
    ssr: true,
    bloom: true,
    volumetricFog: true,
    shadowMapSize: 4096 as const,
    samples: 8,
    maxTextureSize: 8192 as const,
    lodBias: 1.2,
  },
} as const;

export type QualityPreset = (typeof QUALITY_PRESETS)[keyof typeof QUALITY_PRESETS];
