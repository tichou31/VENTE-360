// Tests dans Chromium, contre le serveur simulé. Ignorés si Playwright est absent.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createMock, demoProducts } from './shop-mock-server.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* absent */ }
const options = { skip: chromium ? false : 'Playwright non installé' };
let browser;
before(async () => { if (chromium) browser = await chromium.launch(); });
after(() => browser?.close());

async function open(t, { mock = {}, path = '/shop', viewport = { width: 1280, height: 850 } } = {}) {
  const server = createMock(mock);
  const base = await server.listen(0);
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  t.after(async () => { await context.close(); server.close(); });
  await page.goto(base + path);
  return { page, server, base, errors };
}
const count = page => page.locator('#resultCount');
const ready = page => page.waitForFunction(() => /^\d+ produit/.test(document.querySelector('#resultCount').textContent));

test('catalogue, recherche, catégories, tri et pagination', options, async t => {
  const { page, server, errors } = await open(t);
  await ready(page);
  assert.equal(await count(page).textContent(), '60 produits');
  assert.deepEqual(server.state.requests.filter(r => r.includes('catalog')).map(r => r.split('offset=')[1]), ['0', '24', '48']);
  assert.equal(await page.locator('#grid .item').count(), 24);
  await page.click('#more');
  assert.equal(await page.locator('#grid .item').count(), 48);
  await page.click('.chip:has-text("Mode et habillement")');
  await page.waitForFunction(() => document.querySelector('#catalogueTitle').textContent === 'Mode et habillement');
  assert.equal(new Set(await page.locator('#grid .cat').allTextContents()).size, 1);
  await page.fill('#search', 'echarpe');
  assert.equal(await count(page).textContent(), '7 produits');
  await page.selectOption('#sort', 'price-desc');
  assert.equal(await page.locator('#grid .item').first().getAttribute('data-id'), 'p54');
  await page.fill('#search', 'introuvable');
  await page.click('text=Voir tout le catalogue');
  await page.waitForFunction(() => document.querySelector('#resultCount').textContent === '60 produits');
  assert.equal(await page.inputValue('#search'), '');
  assert.deepEqual(errors, []);
});

test('fiche produit, retour, recherche depuis une fiche', options, async t => {
  const { page } = await open(t);
  await ready(page);
  await page.click('#more');
  await page.locator('[data-id=p41] h3 a').scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => scrollY);
  await page.click('[data-id=p41] h3 a');
  await page.waitForSelector('.sheet h1');
  assert.match(await page.title(), /Lampe de bureau/);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.goBack();
  await page.waitForSelector('#catalogue:not([hidden])');
  await page.waitForTimeout(150);
  assert.ok(y > 500 && Math.abs(await page.evaluate(() => scrollY) - y) < 80, 'position retrouvée');
  await page.click('[data-id=p41] h3 a');
  await page.waitForSelector('.sheet h1');
  await page.locator('#search').pressSequentially('gourde', { delay: 30 });
  assert.equal(await page.inputValue('#search'), 'gourde');
  assert.equal(await count(page).textContent(), '7 produits');
});

test('panier : ajout, quantité, total, persistance, retrait', options, async t => {
  const { page } = await open(t, { path: '/shop#/produit/p1' });
  await page.click('[aria-label^="Augmenter"]');
  await page.click('text=Ajouter au panier');
  assert.equal(await page.textContent('#cartCount'), '2');
  await page.reload();
  await page.click('#cartOpen');
  await page.waitForFunction(() => /79,80/.test(document.querySelector('#cartTotal').textContent));
  await page.click('#cart [aria-label^="Augmenter"]');
  assert.match(await page.textContent('#cartTotal'), /119,70/);
  assert.match(await page.textContent('#cart .line .price'), /119,70/);
  assert.ok(await page.isDisabled('text=Commande bientôt disponible'));
  assert.doesNotMatch(await page.evaluate(() => localStorage.getItem('vente360-shop-panier-v1')), /price|name/);
  await page.click('#cart [aria-label^="Retirer"]');
  await page.waitForSelector('text=Votre panier est vide');
  assert.equal(await page.textContent('#cartCount'), '0');
});

test('produit indisponible ou retiré : jamais compté ni ajoutable', options, async t => {
  const { page } = await open(t);
  await ready(page);
  assert.equal(await page.locator('[data-id=p6] button').count(), 0);
  await page.evaluate(() => localStorage.setItem('vente360-shop-panier-v1', '[{"id":"p6","quantity":1},{"id":"parti","quantity":1}]'));
  await page.reload(); await ready(page);
  await page.click('#cartOpen');
  assert.match(await page.textContent('#cartTotal'), /^0,00/);
  assert.match(await page.textContent('#cartBody'), /Indisponible.*Produit retiré du catalogue/);
  await page.goto(page.url().split('#')[0] + '#/produit/parti');
  await page.waitForSelector('text=Ce produit n’est plus en ligne');
});

test('chargement, catalogue vide, erreur puis nouvel essai, erreur partielle', options, async t => {
  const empty = await open(t, { mock: { products: [], delay: 300 } });
  assert.equal(await empty.page.locator('.skeleton').count(), 8);
  await empty.page.waitForSelector('text=Aucun produit en ligne pour le moment');
  const down = await open(t, { mock: { fail: () => true } });
  await down.page.waitForSelector('text=Le catalogue ne répond pas');
  down.server.state.fail = () => false;
  await down.page.click('#catalogueState button');
  await ready(down.page);
  const partial = await open(t, { mock: { fail: offset => offset === 24 } });
  await partial.page.waitForSelector('#partialError:not([hidden])');
  assert.equal(await partial.page.locator('#grid .item').count(), 24);
  partial.server.state.fail = () => false;
  await partial.page.click('#partialRetry');
  await partial.page.waitForFunction(() => document.querySelector('#resultCount').textContent === '60 produits');
});

test('les données du catalogue ne peuvent pas injecter de HTML', options, async t => {
  const attack = '<img src=x onerror="window.pirate=1"><script>window.pirate=1</script>';
  const { page, errors, server } = await open(t, { mock: { products: [
    { ...demoProducts[0], id: '"><b>x', name: attack, description: attack, category: attack, imageUrl: 'https://evil.example/x.png' },
    { ...demoProducts[0], id: 'ok', imageUrl: '/absente.png' }] } });
  await ready(page);
  assert.equal(await page.textContent('#grid .item h3'), attack);
  await page.click('#grid .item h3 a');
  await page.waitForSelector('.sheet h1');
  assert.equal(await page.textContent('.about p'), attack);
  await page.click('text=Ajouter au panier');
  await page.click('#cartOpen');
  assert.equal(await page.textContent('#cart .line h3'), attack);
  assert.equal(await page.evaluate(() => window.pirate), undefined);
  assert.equal(await page.locator('main script, main img[src=x], #cart img').count(), 0);
  assert.ok(server.state.requests.includes('/absente.png'));
  assert.deepEqual(errors, []);
});

test('aucun débordement horizontal, du mobile à l’ordinateur', options, async t => {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const { page, base } = await open(t, { viewport: { width, height: 800 } });
    await ready(page);
    for (const hash of ['#/', '#/produit/p2']) {
      await page.goto(base + '/shop' + hash);
      await page.waitForTimeout(80);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px ${hash}`);
    }
    await page.click('text=Ajouter au panier');
    await page.click('#cartOpen');
    assert.ok(await page.locator('#cartBody').evaluate(e => e.scrollWidth <= e.clientWidth), `panier ${width}px`);
  }
});
