import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readProduct, safeImage, filterProducts, readCart, writeCart, cartTotal, addToCart, MAX_LINES, parseRoute, catalogueHash, formatPrice, ordersEnabled, checkForm, orderLines, describeChanges, readOrder, attemptFate } from '../shop.js';

const raw = { id: 'a', name: 'Écharpe', description: 'Laine', priceCents: 1999, currency: 'EUR', category: 'Mode', available: true, imageUrl: '/api/shop/image/a' };

test('un produit ne conserve que les champs du contrat public', () => {
  const p = readProduct({ ...raw, cost: 5, supplier: 'X', stock: 12 });
  assert.deepEqual(Object.keys(p).sort(), ['available', 'category', 'description', 'id', 'image', 'name', 'priceCents']);
});
test('les produits invalides sont ignorés', () => {
  for (const bad of [null, 'x', {}, { ...raw, id: '' }, { ...raw, name: ' ' }, { ...raw, priceCents: 19.9 }, { ...raw, priceCents: -1 }, { ...raw, priceCents: '1999' }, { ...raw, currency: 'USD' }])
    assert.equal(readProduct(bad), null);
  assert.equal(readProduct({ ...raw, available: 'false' }).available, false);
});
test('seul le chemin exact de l’API d’images est accepté', () => {
  assert.equal(safeImage('/api/shop/image/prod_1-a'), '/api/shop/image/prod_1-a');
  for (const bad of [null, '', 'https://evil.example/x.png', '//evil.example/x', '\\\\evil.example/x', 'javascript:alert(1)', 'data:image/svg+xml,x',
    'https://shop.example.test//evil.example/x', 'https://shop.example.test/api/shop/image/a', '//api/shop/image/a', '/api//shop/image/a',
    '/api/auth/session', '/api/shop/catalog', '/api/shop/image/', '/api/shop/image/a/b', '/api/shop/image/../../auth/session',
    '/api/shop/image/%2e%2e', '/api/shop/image/a?x=1', '/api/shop/image/a#x', '/api/shop/image/a\n', '/api/shop/image/' + 'a'.repeat(101)])
    assert.equal(safeImage(bad), null, JSON.stringify(bad));
});
test('recherche sans accents, filtre et tri', () => {
  const list = [raw, { ...raw, id: 'b', name: 'Lampe', category: 'Maison', priceCents: 500, available: false }].map(p => readProduct(p));
  const ids = o => filterProducts(list, o).map(p => p.id).join('');
  assert.equal(ids({ q: 'echarpe LAINE' }), 'a');
  assert.equal(ids({ category: 'Maison' }), 'b');
  assert.equal(ids({ onlyAvailable: true }), 'a');
  assert.equal(ids({ sort: 'price-asc' }), 'ba');
  assert.equal(ids({ q: 'absent' }), '');
});
test('le panier résiste aux données altérées et exclut les produits indisponibles', () => {
  for (const bad of [null, '{', '{}', '[1,null,{"id":3}]', '[{"id":"a","quantity":-2}]']) assert.equal(readCart(bad).size, 0);
  assert.equal(readCart('[{"id":"a","quantity":999}]').get('a'), 10);
  const cart = new Map([['a', 3], ['b', 1], ['parti', 1]]);
  assert.deepEqual(readCart(writeCart(cart)), cart);
  assert.equal(cartTotal(cart, new Map([['a', { priceCents: 1999, available: true }], ['b', { priceCents: 500, available: false }]])), 5997);
  assert.match(formatPrice(5997), /^59,97\s€$/);
});
test('limite de références identique à l’ajout et au rechargement', () => {
  const cart = new Map();
  for (let i = 0; i < MAX_LINES; i++) assert.equal(addToCart(cart, 'p' + i, 1), 'ok');
  assert.equal(addToCart(cart, 'de-trop', 1), 'lines');
  assert.equal(cart.has('de-trop'), false);
  assert.equal(addToCart(cart, 'p0', 2), 'ok');
  assert.equal(addToCart(cart, 'p0', 9), 'quantity');
  assert.equal(cart.get('p0'), 10);
  assert.deepEqual(readCart(writeCart(cart)), cart);
});
test('les adresses font l’aller-retour', () => {
  const r = parseRoute(catalogueHash({ q: 'été & co', category: 'Maison/déco' }));
  assert.equal(r.q, 'été & co'); assert.equal(r.category, 'Maison/déco');
  assert.equal(parseRoute('#/produit/' + encodeURIComponent('a/b?c')).id, 'a/b?c');
  assert.equal(parseRoute('#/produit/%E0%A4%A').id, '');
});
test('aucun code en ligne, aucune ressource externe, aucune insertion HTML', () => {
  const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const html = read('shop.html');
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=|https?:\/\//i);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/i);
  assert.doesNotMatch(read('shop.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|https?:\/\//);
  assert.doesNotMatch(read('shop.css'), /@import|url\(/);
});

test('commandes désactivées sauf simulation explicitement ouverte', () => {
  const open = { enabled: true, mode: 'simulation', currency: 'EUR' };
  assert.equal(ordersEnabled(open), true);
  for (const bad of [null, {}, { ...open, enabled: 'true' }, { ...open, enabled: false }, { ...open, mode: 'live' }, { ...open, currency: 'USD' }]) assert.equal(ordersEnabled(bad), false);
});
test('coordonnées fictives : contrôles et format transmis', () => {
  const filled = { mode: 'shipping', firstName: ' Ana ', lastName: 'Test', email: 'ana@example.test' };
  assert.deepEqual(checkForm(filled).data, { customer: { firstName: 'Ana', lastName: 'Test', email: 'ana@example.test' }, fulfillment: { mode: 'shipping' } });
  assert.deepEqual(Object.keys(checkForm({}).errors).sort(), ['email', 'firstName', 'lastName', 'mode']);
  for (const email of ['ana', 'ana@gmail.com', 'ana@example.test.fr', 'a b@example.test', 'ana@x@example.test', 'a'.repeat(120) + '@example.test']) assert.ok(checkForm({ ...filled, email }).errors.email, email);
  assert.ok(checkForm({ ...filled, lastName: 'x'.repeat(81) }).errors.lastName);
  assert.ok(checkForm({ ...filled, mode: 'delivery' }).errors.mode);
});
test('lignes commandables, écarts de catalogue et réponse contrôlée', () => {
  const products = new Map([['a', { name: 'A', priceCents: 100, available: true }], ['b', { name: 'B', priceCents: 100, available: false }]]);
  const { lines, skipped } = orderLines(new Map([['a', 2], ['b', 1], ['parti', 1]]), products);
  assert.deepEqual(lines, [{ id: 'a', quantity: 2, name: 'A', unitPriceCents: 100 }]);
  assert.equal(skipped, 2);
  assert.deepEqual(describeChanges(lines, products), []);
  assert.match(describeChanges(lines, new Map([['a', { name: 'A', priceCents: 150, available: true }]]))[0], /1,00.*1,50/);
  assert.match(describeChanges(lines, new Map())[0], /plus disponible/);
  const order = { orderId: 'x', reference: 'WEB-1', status: 'pending', totalCents: 200, currency: 'EUR', mode: 'simulation' };
  assert.equal(readOrder(order).reference, 'WEB-1');
  assert.deepEqual(readOrder(readOrder(order)), readOrder(order));
  assert.equal(readOrder(order, 200).totalCents, 200);
  assert.equal(readOrder(order, 201), null);
  for (const bad of [null, {}, { ...order, reference: '<b>' }, { ...order, totalCents: 1.5 }, { ...order, mode: 'live' }]) assert.equal(readOrder(bad), null);
});
test('clé d’envoi : abandonnée seulement si rien n’a pu être enregistré', () => {
  for (const uncertain of [false, true]) {
    for (const [status, code] of [[undefined], [200], [201], [408], [500], [503, 'UNAVAILABLE'], [409, 'IDEMPOTENCY_CONFLICT']]) assert.equal(attemptFate(status, code, uncertain), 'keep', `${status} ${code}`);
    for (const [status, code] of [[409, 'CATALOG_CHANGED'], [429, 'RATE_LIMITED']]) assert.equal(attemptFate(status, code, uncertain), 'drop');
  }
  // Refus prononcés avant la recherche de la clé : ils ne disent rien d'un envoi antérieur.
  for (const [status, code] of [[400, 'INVALID_REQUEST'], [403, 'SIMULATION_DISABLED'], [403, 'ORIGIN_FORBIDDEN'], [404], [413, 'BODY_TOO_LARGE'], [429]]) {
    assert.equal(attemptFate(status, code, false), 'drop');
    assert.equal(attemptFate(status, code, true), 'keep');
  }
});
