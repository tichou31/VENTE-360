import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readProduct, safeImage, filterProducts, readCart, writeCart, cartTotal, parseRoute, catalogueHash, formatPrice } from '../shop.js';

const origin = 'https://shop.example.test';
const raw = { id: 'a', name: 'Écharpe', description: 'Laine', priceCents: 1999, currency: 'EUR', category: 'Mode', available: true, imageUrl: '/api/shop/image/a' };

test('un produit ne conserve que les champs du contrat public', () => {
  const p = readProduct({ ...raw, cost: 5, supplier: 'X', stock: 12 }, origin);
  assert.deepEqual(Object.keys(p).sort(), ['available', 'category', 'description', 'id', 'image', 'name', 'priceCents']);
});
test('les produits invalides sont ignorés', () => {
  for (const bad of [null, 'x', {}, { ...raw, id: '' }, { ...raw, name: ' ' }, { ...raw, priceCents: 19.9 }, { ...raw, priceCents: -1 }, { ...raw, priceCents: '1999' }, { ...raw, currency: 'USD' }])
    assert.equal(readProduct(bad, origin), null);
  assert.equal(readProduct({ ...raw, available: 'false' }, origin).available, false);
});
test('seules les images de même origine sont acceptées', () => {
  assert.equal(safeImage('/api/shop/image/a', origin), '/api/shop/image/a');
  for (const bad of [null, '', 'https://evil.example/x.png', '//evil.example/x', '\\\\evil.example/x', 'javascript:alert(1)', 'data:image/svg+xml,x']) assert.equal(safeImage(bad, origin), null);
});
test('recherche sans accents, filtre et tri', () => {
  const list = [raw, { ...raw, id: 'b', name: 'Lampe', category: 'Maison', priceCents: 500, available: false }].map(p => readProduct(p, origin));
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
