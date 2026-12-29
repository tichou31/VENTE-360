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

test('nouvel essai : prix, retrait et décalage pris en compte, sans reste périmé', options, async t => {
  const { page, server } = await open(t, { mock: { fail: offset => offset === 24 } });
  await page.waitForSelector('#partialError:not([hidden])');
  await page.click('[data-id=p1] button');
  await page.click('[data-id=p2] button');
  server.state.fail = () => false;
  server.state.products = demoProducts.filter(p => p.id !== 'p2').map(p => p.id === 'p1' ? { ...p, priceCents: 100 } : p);
  server.state.requests.length = 0;
  await page.evaluate(() => { const b = document.querySelector('#partialRetry'); b.click(); b.click(); document.querySelector('#refresh').click(); });
  await page.waitForFunction(() => document.querySelector('#resultCount').textContent === '59 produits');
  assert.deepEqual(server.state.requests.filter(r => r.includes('catalog')).map(r => r.split('offset=')[1]), ['0', '24', '48']);
  assert.match(await page.textContent('[data-id=p1] .price'), /^1,00/);
  assert.equal(await page.locator('[data-id=p2]').count(), 0);
  await page.click('#cartOpen');
  assert.match(await page.textContent('#cartTotal'), /^1,00/);
  assert.match(await page.textContent('#cartBody'), /Produit retiré du catalogue/);
});

test('actualisation : catalogue et fiche déjà affichés sont renouvelés', options, async t => {
  const { page, server } = await open(t);
  await ready(page);
  await page.click('[data-id=p1] h3 a');
  await page.waitForSelector('.sheet h1');
  await page.goBack();
  await page.waitForSelector('#catalogue:not([hidden])');
  server.state.products = demoProducts.map(p => p.id === 'p1' ? { ...p, priceCents: 200, available: false } : p);
  await page.click('#refresh');
  await page.waitForFunction(() => /^2,00/.test(document.querySelector('[data-id=p1] .price')?.textContent));
  assert.equal(await page.locator('#grid [data-id=p1] button').count(), 0);
  await page.click('[data-id=p1] h3 a');
  await page.waitForFunction(() => /^2,00/.test(document.querySelector('.sheet .price')?.textContent));
  assert.equal(await page.locator('.sheet .buy').count(), 0);
  // Rechargement lancé puis terminé pendant que la fiche est affichée : la grille masquée ne doit pas rester périmée.
  await page.goBack();
  await page.waitForSelector('#catalogue:not([hidden])');
  server.state.delay = 150;
  server.state.products = demoProducts;
  await page.evaluate(() => { document.querySelector('#refresh').click(); location.hash = '#/produit/p1'; });
  await page.waitForFunction(() => /^39,90/.test(document.querySelector('.sheet .price')?.textContent));
  await page.goBack();
  await page.waitForFunction(() => /^39,90/.test(document.querySelector('#grid [data-id=p1] .price')?.textContent));
});

test('panier plein : refus explicite, puis panier intact au rechargement', options, async t => {
  const { page } = await open(t);
  await page.evaluate(() => localStorage.setItem('vente360-shop-panier-v1',
    JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: 'autre' + i, quantity: 1 })))));
  await page.reload(); await ready(page);
  await page.click('[data-id=p1] button');
  assert.match(await page.textContent('#toast'), /limité à 100 produits différents/);
  assert.equal(await page.textContent('#cartCount'), '100');
  await page.reload();
  assert.equal(await page.textContent('#cartCount'), '100');
});

test('les données du catalogue ne peuvent pas injecter de HTML', options, async t => {
  const attack = '<img src=x onerror="window.pirate=1"><script>window.pirate=1</script>';
  const { page, errors, server } = await open(t, { mock: { products: [
    { ...demoProducts[0], id: '"><b>x', name: attack, description: attack, category: attack, imageUrl: 'https://evil.example/x.png' },
    { ...demoProducts[0], id: 'ok', imageUrl: '/api/shop/image/absente' }] } });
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
  assert.ok(server.state.requests.includes('/api/shop/image/absente'));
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

/* Commande de test */

const CART = '[{"id":"p1","quantity":2},{"id":"p6","quantity":1}]';   // p6 est indisponible
async function checkout(t, mock = {}, viewport) {
  const opened = await open(t, { mock: { orders: [], ...mock }, viewport });
  await opened.page.evaluate(cart => localStorage.setItem('vente360-shop-panier-v1', cart), CART);
  await opened.page.reload(); await ready(opened.page);
  await opened.page.click('#cartOpen');
  await opened.page.click('#checkoutOpen:not([disabled])');
  await opened.page.waitForSelector('#checkoutForm', { state: 'visible' });
  return opened;
}
const submit = page => page.click('#checkoutSend:not([disabled])');
const sent = page => page.waitForSelector('text=Commande de test enregistrée');

test('commande : exemple prérempli, erreurs, envoi, confirmation, panier', options, async t => {
  const { page, server, errors } = await checkout(t);
  assert.ok(await page.isVisible('.test-banner'));
  assert.equal(await page.inputValue('[name=email]'), 'camille@example.test');
  assert.match(await page.textContent('#recapSkipped'), /Un produit indisponible/);
  assert.match(await page.textContent('#recapTotals'), /79,80/);
  await page.fill('[name=email]', 'ana@gmail.com');
  await submit(page);
  assert.ok(await page.isVisible('#e-mode'));
  await page.check('[name=mode][value=shipping]');
  assert.ok(await page.isHidden('#e-mode'));
  await submit(page);
  assert.equal(await page.evaluate(() => document.activeElement.name), 'email');
  assert.equal(server.state.posts.length, 0);
  await page.fill('[name=email]', 'ana@example.test');
  assert.ok(await page.isHidden('#e-email'));
  await submit(page);
  await sent(page);
  assert.match(await page.textContent('#checkoutState'), /WEB-TEST1.*79,80/);
  const { requestId, ...body } = server.state.posts[0];
  assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(body, { lines: [{ productId: 'p1', quantity: 2, expectedUnitCents: 3990 }],
    customer: { firstName: 'Camille', lastName: 'Exemple', email: 'ana@example.test' }, fulfillment: { mode: 'shipping' }, expectedTotalCents: 7980 });
  assert.equal(await page.textContent('#cartCount'), '1');
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])), /Camille|Exemple|example/);
  await page.reload();
  await sent(page);
  await page.goBack();
  assert.equal(await page.locator('#checkoutForm').isVisible(), false);
  assert.deepEqual(errors, []);
});

test('double clic et réponse perdue : une seule commande enregistrée', options, async t => {
  let lost = true;
  const { page, server } = await checkout(t, { reply: (body, place) => { if (lost) { lost = false; place(); return [502, {}]; } } });
  await page.check('[name=mode][value=pickup]');
  await page.fill('[name=firstName]', 'Ana');
  await page.evaluate(() => { const b = document.querySelector('#checkoutSend'); b.click(); b.click(); });
  await page.waitForSelector('text=Nous n’avons pas reçu la confirmation');
  assert.equal(server.state.posts.length, 1);
  assert.equal(await page.textContent('#cartCount'), '3');
  assert.equal(await page.inputValue('[name=firstName]'), 'Ana');
  await submit(page);
  await sent(page);
  assert.deepEqual(server.state.posts[0], server.state.posts[1]);
  assert.equal(server.state.orders.length, 1);
});

async function eventually(page, check) {
  for (let i = 0; !check(); i++) { assert.ok(i < 200, 'délai dépassé'); await page.waitForTimeout(20); }
}
const KEY = 'vente360-shop-envoi-incertain-v1';
const loseFirst = () => { let lost = true; return (body, place) => { if (lost) { lost = false; place(); return [502, {}]; } }; };

test('réponse perdue puis rechargement : avertissement, même clé, une seule commande', options, async t => {
  const { page, server } = await checkout(t, { reply: loseFirst() });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await page.waitForSelector('text=Nous n’avons pas reçu la confirmation');
  await page.reload();
  await page.waitForSelector('#checkoutPending:not([hidden])');
  assert.match(await page.textContent('#checkoutPending'), /peut-être été enregistré/);
  const stored = await page.evaluate(() => ({ ...sessionStorage }));
  assert.deepEqual(stored, { [KEY]: server.state.posts[0].requestId });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await sent(page);
  assert.deepEqual(server.state.posts[0], server.state.posts[1]);
  assert.equal(server.state.orders.length, 1);
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), KEY), null);
});

test('rechargement avant la réponse : la clé est déjà gardée', options, async t => {
  const { page, server } = await checkout(t, { delay: 600 });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await page.waitForFunction(k => sessionStorage.getItem(k), KEY);
  await eventually(page, () => server.state.orders.length);
  server.state.delay = 0;
  await page.reload();
  await page.waitForSelector('#checkoutPending:not([hidden])');
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await sent(page);
  assert.equal(server.state.orders.length, 1);
});

for (const [status, code, message] of [[429, 'RATE_LIMITED', 'Trop d’envois rapprochés'], [409, 'CATALOG_CHANGED', 'le catalogue a changé']])
  test(`premier envoi encore en cours, renvoi refusé (${code}) : une seule commande`, options, async t => {
    let release;
    const held = new Promise(done => { release = done; });
    let calls = 0;
    const { page, server } = await checkout(t, { reply: async (body, place) => {
      calls++;
      if (calls === 1) { await held; return place(); }
      if (calls === 2) return [status, { code }];
    } });
    await page.check('[name=mode][value=pickup]');
    await submit(page);
    await eventually(page, () => calls === 1);
    await page.reload();
    await page.waitForSelector('#checkoutPending:not([hidden])');
    await page.check('[name=mode][value=pickup]');
    await submit(page);
    await page.waitForSelector(`text=${message}`);
    assert.match(await page.textContent('#checkoutError'), /l’issue du précédent reste inconnue/);
    assert.ok(await page.isVisible('#checkoutPending'));
    assert.equal(server.state.orders.length, 0);
    release();
    await eventually(page, () => server.state.orders.length === 1);
    await submit(page);
    await sent(page);
    assert.equal(server.state.orders.length, 1);
    assert.equal(new Set(server.state.posts.map(p => p.requestId)).size, 1);
  });

test('contenu modifié après une réponse perdue : seconde commande seulement sur demande explicite', options, async t => {
  const { page, server } = await checkout(t, { reply: loseFirst() });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await page.waitForSelector('text=Nous n’avons pas reçu la confirmation');
  await page.check('[name=mode][value=shipping]');
  for (let i = 0; i < 2; i++) {
    await submit(page);
    await page.waitForSelector('text=avec un contenu différent');
  }
  assert.equal(server.state.orders.length, 1);
  assert.equal(new Set(server.state.posts.map(p => p.requestId)).size, 1);
  assert.equal(await page.textContent('#cartCount'), '3');
  await page.click('text=Envoyer une seconde commande de test');
  await sent(page);
  assert.equal(server.state.orders.length, 2);
  assert.equal(new Set(server.state.posts.map(p => p.requestId)).size, 2);
});

test('reçu au total différent : incertain, panier intact', options, async t => {
  const { page } = await checkout(t, { reply: (body, place) => { const [status, answer] = place(); return [status, { ...answer, totalCents: answer.totalCents + 1 }]; } });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await page.waitForSelector('text=Nous n’avons pas reçu la confirmation');
  assert.equal(await page.textContent('#cartCount'), '3');
});

test('stockage de session refusé : la limite est signalée', options, async t => {
  const { page, server } = await checkout(t, { reply: loseFirst() });
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('refusé'); }; });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await page.waitForSelector('text=Ne rechargez pas cette page');
  await submit(page);
  await sent(page);
  assert.equal(server.state.orders.length, 1);
});

test('ouverture des commandes : réponse tardive, périmée, puis réactivation', options, async t => {
  const waiting = [];
  const { page, server } = await open(t, { path: '/shop#/commande', mock: { orders: [], products: demoProducts.slice(0, 8), capabilities: () => new Promise(done => waiting.push(done)) } });
  const until = n => eventually(page, () => waiting.length >= n);
  await page.evaluate(cart => localStorage.setItem('vente360-shop-panier-v1', cart), CART);
  await page.reload();
  await until(2);
  // Lien direct, catalogue terminé avant la réponse : fermé en attendant, puis ouvert.
  await page.waitForFunction(() => document.querySelector('#cartTotal').textContent.startsWith('79,80'));
  assert.ok(await page.isVisible('text=Chargement de votre commande'));
  assert.ok(await page.isDisabled('#checkoutOpen'));
  waiting[1]();
  await page.waitForSelector('#checkoutSend:not([disabled])');
  // Relecture : la première réponse (ouvert) arrive après la seconde (fermé) et doit être ignorée.
  const refresh = async () => {
    await page.evaluate(() => { location.hash = '#/'; });
    await page.click('#refresh:not([disabled])');
    await page.evaluate(() => { location.hash = '#/commande'; });
    await page.waitForSelector('#checkout:not([hidden])');
  };
  await refresh(); await until(3);
  assert.ok(await page.isDisabled('#checkoutSend'));
  await page.waitForFunction(() => document.querySelector('#cartTotal').textContent.startsWith('79,80'));
  server.state.orders = null;
  await refresh(); await until(4);
  waiting[3]();
  await page.waitForSelector('text=La commande en ligne n’est pas ouverte');
  waiting[2]();
  await page.waitForTimeout(150);
  assert.ok(await page.isVisible('text=La commande en ligne n’est pas ouverte'));
  assert.ok(await page.isDisabled('#checkoutOpen'));
  // Réactivation.
  server.state.orders = [];
  server.state.capabilities = null;
  await page.click('#checkoutState button');
  await page.waitForSelector('#checkoutSend:not([disabled])');
});

test('prix modifié ou stock insuffisant : changements affichés, nouvelle validation', options, async t => {
  const { page, server } = await checkout(t);
  await page.check('[name=mode][value=pickup]');
  await page.fill('[name=firstName]', 'Ana');
  server.state.products = demoProducts.map(p => p.id === 'p1' ? { ...p, priceCents: 5000 } : p);
  await submit(page);
  await page.waitForSelector('#checkoutError:not([hidden])');
  assert.match(await page.textContent('#checkoutError'), /passe de 39,90.* à 50,00/);
  assert.match(await page.textContent('#recapTotals'), /100,00/);
  assert.equal(await page.inputValue('[name=firstName]'), 'Ana');
  server.state.stock.p1 = 1;
  await submit(page);
  await page.waitForSelector('text=Le stock est peut-être insuffisant');
  await page.click('#recapEdit');
  await page.click('#cart [aria-label^="Diminuer"]');
  await page.click('#cartClose');
  assert.match(await page.textContent('#recapTotals'), /50,00/);
  assert.equal(server.state.orders.length, 0);
  await submit(page);
  await sent(page);
});

test('refus, limite de cadence et fermeture : panier intact', options, async t => {
  const { page, server } = await checkout(t, { reply: () => [400, { code: 'INVALID_REQUEST' }] });
  await page.check('[name=mode][value=pickup]');
  await submit(page);
  await page.waitForSelector('text=a été refusée');
  server.state.reply = () => [429, { code: 'RATE_LIMITED' }];
  await submit(page);
  await page.waitForSelector('text=Trop d’envois rapprochés');
  server.state.reply = server.state.orders = null;
  await submit(page);
  await page.waitForSelector('text=La commande en ligne n’est pas ouverte');
  assert.equal(new Set(server.state.posts.map(p => p.requestId)).size, 3);
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), KEY), null);
  assert.equal(await page.textContent('#cartCount'), '3');
});

test('commandes désactivées ou panier vide : pas de formulaire', options, async t => {
  const closed = await open(t, { path: '/shop#/commande' });
  await closed.page.waitForSelector('text=La commande en ligne n’est pas ouverte');
  const empty = await open(t, { path: '/shop#/commande', mock: { orders: [] } });
  await empty.page.waitForSelector('text=Votre panier ne contient aucun produit disponible');
  await empty.page.click('#checkoutState button');
  await ready(empty.page);
});

test('formulaire de commande sans débordement, du mobile à l’ordinateur', options, async t => {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const { page } = await checkout(t, {}, { width, height: 800 });
    await submit(page);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px`);
  }
});
