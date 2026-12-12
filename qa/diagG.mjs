import { setup, signInAndCreateProject, waitForEngine } from './lib.mjs';
const { browser, page, click } = await setup();
await signInAndCreateProject(page, click);
await waitForEngine(page);
const res = await page.evaluate(() => {
  const btn = document.querySelector('[data-nexo-action="add-entity"]');
  const wrapper = btn.parentElement;
  btn.click();
  return {
    btnRect: btn.getBoundingClientRect().toJSON(),
    wrapperRect: wrapper.getBoundingClientRect().toJSON(),
    wrapperStyle: wrapper.getAttribute('style'),
    panelRect: document.querySelector('.panel-left').getBoundingClientRect().toJSON(),
    menu: (() => { const c = document.querySelector('#nexo-hierarchy .card'); return c ? { rect: c.getBoundingClientRect().toJSON(), vis: getComputedStyle(c).display, pos: getComputedStyle(c).position } : null; })(),
    ancestorOverflow: (() => { const out=[]; let el = btn.parentElement; while (el && el !== document.body) { const cs = getComputedStyle(el); if (cs.overflow !== 'visible') out.push([el.className.slice(0,40), cs.overflow]); el = el.parentElement; } return out; })(),
  };
});
console.log(JSON.stringify(res, null, 1));
await browser.close();
