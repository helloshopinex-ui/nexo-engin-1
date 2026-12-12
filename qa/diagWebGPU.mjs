import { chromium } from 'playwright';

const args = [
  '--no-sandbox',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-angle=vulkan',
  '--use-vulkan=swiftshader',
  '--enable-unsafe-swiftshader',
  '--disable-vulkan-surface',
];
const browser = await chromium.launch({ args });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
const support = await page.evaluate(async () => {
  const out = { hasNavigatorGpu: !!navigator.gpu };
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      out.adapter = !!adapter;
      if (adapter) {
        const info = adapter.info ?? (await adapter.requestAdapterInfo?.());
        out.info = info ? { vendor: info.vendor, architecture: info.architecture, description: info.description } : null;
        const device = await adapter.requestDevice();
        out.device = !!device;
        out.features = [...adapter.features].slice(0, 12);
      }
    } catch (e) {
      out.error = String(e).slice(0, 200);
    }
  }
  return out;
});
console.log('WEBGPU_SUPPORT', JSON.stringify(support, null, 1));
await browser.close();
