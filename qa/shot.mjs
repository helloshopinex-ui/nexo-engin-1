import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
const page = await ctx.newPage();
const errs = [];
page.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
page.on('pageerror', e => errs.push('PAGEERROR: '+e.message));
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
const hasHub = await page.$('text=New project');
if (!hasHub) {
  await page.click('text=Create an account').catch(()=>{});
  await page.fill('#auth-name','QA Studio').catch(()=>{});
  await page.fill('#auth-email', `qa${Date.now().toString(36)}@studio.com`).catch(()=>{});
  await page.fill('#auth-password','Sup3rSecret!pass').catch(()=>{});
  await page.click('button[type=submit]');
  await page.waitForSelector('text=New project', { timeout: 20000 });
}
await page.click('text=New project');
await page.waitForTimeout(250);
await page.click('text=Create project');
await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 30000 });
await page.waitForTimeout(7000);
await page.screenshot({ path: '/home/user/qa/10-scene.png' });
await page.click('#nexo-hierarchy [data-entity-name="Ceramic Sphere"]');
await page.waitForTimeout(1200);
await page.screenshot({ path: '/home/user/qa/11-gizmo.png' });
const info = await page.evaluate(() => {
  const e = window.__nexoEngine;
  return { env: !!e.scene.environmentTexture, meshes: e.scene.meshes.length, textures: e.scene.textures.map(t=>t.name).slice(0,10) };
});
console.log(JSON.stringify(info));
console.log('errors:', errs.length ? errs.slice(0,8) : 'none');
await browser.close();
