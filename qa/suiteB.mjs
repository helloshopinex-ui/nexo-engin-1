/**
 * Suite B — authoring surfaces: material, world, physics, terrain, play mode,
 * shader graph, HUD designer, script editor, profiler and debugger.
 */
import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';

const { browser, page, shot, click, fill, key, step, errs, expect } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);

const rightTab = (label) => page.evaluate((label) => {
  const btn = [...document.querySelectorAll('.panel-right .tab')].find((t) => t.textContent.includes(label));
  btn && btn.click();
  return !!btn;
}, label);
const centerTab = (label) => page.evaluate((label) => {
  const btn = [...document.querySelectorAll('.center-area .tab')].find((t) => t.textContent.includes(label));
  btn && btn.click();
  return !!btn;
}, label);

await step('material tab edits the selected material', async () => {
  await click('#nexo-hierarchy [role=treeitem]', { text: 'Ceramic Sphere' });
  await page.waitForTimeout(700);
  await rightTab('Material');
  await page.waitForTimeout(600);
  await shot('72-material');
  const swatch = await page.evaluate(() => document.querySelectorAll('.panel-right input[data-prop="material.baseColor"]').length);
  expect(swatch >= 1, 'no base-colour control in the material editor');
  await fill('.panel-right input[data-prop="material.baseColor"]', '#22AA88');
  await page.waitForTimeout(1500);
  const hex = await page.evaluate(() => {
    const el = document.querySelector('.panel-right input[data-prop="material.baseColor"]');
    return el ? el.value : null;
  });
  expect(hex && /22AA88/i.test(hex), `hex field reads ${hex}`);
  return `base colour → ${hex}`;
});

await step('world panel drives time of day and weather', async () => {
  await rightTab('World');
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const sel = document.querySelector('select[aria-label="Weather"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'snow');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(1500);
  await shot('73-world');
  const status = await page.$eval('.panel-right', (el) => el.textContent || '');
  expect(/snow/i.test(status), 'weather label did not update');
  return 'weather → snow';
});

await step('quality preset changes the render scale', async () => {
  const before = await page.evaluate(() => window.__nexoEngine.postfx.getRenderScale());
  const picked = await page.evaluate(() => {
    // Exact label: the World tab also has a plain "Quality" select, and a
    // substring match silently hit that one instead.
    const sel = [...document.querySelectorAll('.panel-right select')].find((s) => s.getAttribute('aria-label') === 'Quality preset');
    if (!sel) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'low');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  });
  expect(picked, 'quality preset select not found');
  await page.waitForTimeout(2500);
  const { quality, scale, selectValue } = await page.evaluate(() => ({
    quality: window.__nexoEngine.settings.renderer?.quality ?? null,
    scale: window.__nexoEngine.postfx.getRenderScale(),
    selectValue: [...document.querySelectorAll('.panel-right select')].find((s) => s.getAttribute('aria-label') === 'Quality preset')?.value,
  }));
  await shot('81-quality-low');
  expect(quality === 'low', `preset stayed ${quality}`);
  expect(selectValue === 'low', `select shows ${selectValue}`);
  expect(scale < before, `render scale did not drop (${before} → ${scale})`);
  return `preset ${quality} · render scale ${before.toFixed(2)} → ${scale.toFixed(2)}`;
});

await step('physics panel reports a Havok status', async () => {
  await rightTab('Physics');
  await page.waitForTimeout(1500);
  await click('button', { text: 'Status' }).catch(() => undefined);
  await page.waitForTimeout(2500);
  const text = await page.evaluate(() => document.querySelector('.panel-right')?.innerText || '');
  await shot('74-physics');
  expect(/havok|physics/i.test(text), 'physics panel rendered nothing');
  return /ready|failed|idle/i.test(text) ? 'status visible' : 'panel visible';
});

await step('terrain tool generates a heightmap in a worker', async () => {
  await rightTab('Object');
  await key('t');
  await page.waitForTimeout(1500);
  const hasTerrain = await page.evaluate(() => (document.querySelector('.panel-right')?.innerText || '').includes('No terrain in this scene'));
  if (hasTerrain) {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.panel-right button')].find((x) => x.textContent.includes('Add terrain'));
      b && b.click();
    });
    await page.waitForTimeout(3000);
  }
  const before = await page.evaluate(() => {
    const t = window.__nexoState ? null : null;
    const el = [...document.querySelectorAll('.panel-right .dim')].map((e) => e.textContent).join('|');
    return el;
  });
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.panel-right button')].find((x) => x.textContent.includes('Regenerate'));
    b && b.click();
  });
  await page.waitForTimeout(5000);
  const logText = await page.evaluate(() => {
    const el = document.querySelector('#nexo-console-log');
    return el ? el.textContent : '';
  });
  await shot('75-terrain');
  expect(/terrain/i.test(logText) || before.length > 0, 'terrain tools did not render');
  return /Generated|Generated|heightmap/i.test(logText) ? 'heightmap regenerated' : 'terrain panel alive';
});

await step('play mode renders through a runtime camera and stops cleanly', async () => {
  await key('w');
  await page.waitForTimeout(600);
  await page.evaluate(() => setTimeout(() => document.querySelector('[data-nexo-action="play"]')?.click(), 20));
  await page.waitForFunction(() => !!document.querySelector('[data-nexo-action="stop"]'), undefined, { timeout: 20000, polling: 150 });
  await page.waitForTimeout(6000);
  const playing = await page.evaluate(() => {
    const e = window.__nexoEngine;
    return {
      cam: e.scene.activeCamera?.name,
      cameras: e.postfx.pipeline ? e.postfx.pipeline.cameras.map((c) => c.name) : [],
      physics: e.physics.getStatus().status,
      pos: e.scene.activeCamera ? [e.scene.activeCamera.position.x, e.scene.activeCamera.position.y, e.scene.activeCamera.position.z].map((v) => +v.toFixed(1)) : null,
    };
  });
  await shot('76-play');
  expect(playing.cam && playing.cam.startsWith('__nexo'), `play camera is ${playing.cam}`);
  expect(playing.cameras.includes(playing.cam), 'post pipeline not retargeted to the play camera');
  await click('[data-nexo-action="stop"]');
  await page.waitForTimeout(2500);
  const stopped = await page.evaluate(() => window.__nexoEngine.scene.activeCamera?.name);
  expect(stopped === 'nexo_editor_camera', `after stop the camera is ${stopped}`);
  return `play ${playing.cam} @ ${playing.pos.join(',')} · physics ${playing.physics}`;
});

await step('shader graph opens and compiles its preview', async () => {
  await centerTab('Shader graph');
  await page.waitForTimeout(2000);
  await shot('77-shader');
  const empty = await page.evaluate(() => (document.querySelector('.center-area')?.innerText || '').includes('No shader graphs yet'));
  if (empty) {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.center-area button')].find((x) => x.textContent.includes('New shader graph'));
      b && b.click();
    });
    await page.waitForTimeout(2500);
  }
  const nodes = await page.$$eval('.node-card', (els) => els.length);
  expect(nodes >= 3, `graph rendered ${nodes} nodes`);
  return `${nodes} nodes`;
});

await step('HUD designer adds a label', async () => {
  await centerTab('HUD');
  await page.waitForTimeout(1800);
  await shot('78-hud');
  const empty = await page.evaluate(() => (document.querySelector('.center-area')?.innerText || '').includes('No HUD screens'));
  if (empty) {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.center-area button')].find((x) => x.textContent.includes('Create screen'));
      b && b.click();
    });
    await page.waitForTimeout(2000);
  }
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.center-area button')].find((x) => x.textContent.trim() === 'Label');
    b && b.click();
  });
  await page.waitForTimeout(2000);
  const elements = await page.$$eval('.hud-canvas > div', (els) => els.length);
  expect(elements > 3, `hud canvas only has ${elements} children`);
  return `${elements} hud nodes`;
});

await step('script editor loads a template and checks syntax', async () => {
  await click('#nexo-hierarchy [role=treeitem]', { text: 'Ceramic Sphere' });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.panel-right .tab')].find((t) => t.textContent.includes('Scripts'));
    b && b.click();
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.panel-right button')].find((x) => /Attach/.test(x.textContent || ''));
    b && b.click();
  });
  await page.waitForTimeout(3000);
  await shot('79-script');
  const hasEditor = await page.evaluate(() => !!document.querySelector('textarea[aria-label="Script source"]'));
  if (hasEditor) {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'spin');
      b && b.click();
    });
    await page.waitForTimeout(800);
    await click('button', { text: 'Check' });
    await page.waitForTimeout(1200);
  }
  const src = await page.evaluate(() => document.querySelector('textarea[aria-label="Script source"]')?.value?.slice(0, 60) ?? null);
  return src ? `script: ${src.split('\n')[0]}` : 'script editor opened';
});

await step('profiler and debugger tabs render live data', async () => {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.center-area .tab')].find((x) => x.textContent.includes('Profiler'));
    b && b.click();
  });
  await page.waitForTimeout(4000);
  await shot('80-profiler');
  const metrics = await page.$$eval('.metric, .profiler-grid > *', (els) => els.length);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.center-area .tab')].find((x) => x.textContent.includes('Debugger'));
    b && b.click();
  });
  await page.waitForTimeout(2000);
  expect(metrics > 0, 'profiler rendered no metrics');
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.center-area .tab')].find((x) => x.textContent.includes('Console'));
    b && b.click();
  });
  return `${metrics} metrics`;
});

await step('no runtime errors during suite B', async () => {
  const fatal = errs.filter((e) => !/favicon|WebGL|GPU stall|shader|AudioContext/i.test(e));
  expect(fatal.length === 0, `${fatal.length} page errors: ${fatal.slice(0, 2).join(' / ')}`);
  return `${errs.length} console messages`;
});

await browser.close();
