// Serveur de TEST uniquement (jamais servi en ligne : tests/** est exclu des assets).
// Imite le contrat des issues n° 2 et n° 5, avec des produits fictifs et une CSP stricte.
//   node tests/shop-mock-server.mjs   puis   http://localhost:8360/shop
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILES = { '/shop': 'shop.html', '/shop.html': 'shop.html', '/shop.css': 'shop.css', '/shop.js': 'shop.js' };
const TYPES = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const ITEMS = [
  ['Lampe de bureau articulée', 'Maison et décoration', 3990, '#f2c14e'], ['Sac à dos urbain 20 L', 'Mode et habillement', 5450, '#3d6b8e'],
  ['Casque audio sans fil', 'Informatique et électronique', 8900, '#d1495b'], ['Carnet pointé A5', 'Culture et papeterie', 1250, '#2a9d8f'],
  ['Gourde isotherme 500 ml', 'Sports et loisirs', 2400, null], ['Écharpe en laine', 'Mode et habillement', 2990, '#e07a5f'],
  ['Bougie parfumée au cèdre', 'Maison et décoration', 1890, '#81b29a'], ['Clavier compact', 'Informatique et électronique', 6500, '#6d6875']
];
export const demoProducts = Array.from({ length: 60 }, (_, i) => {
  const [name, category, price, color] = ITEMS[i % ITEMS.length];
  return { id: 'p' + (i + 1), name: i < 8 ? name : `${name}, série ${Math.floor(i / 8) + 1}`, category, priceCents: price + i * 10, currency: 'EUR',
    description: 'Produit fictif de démonstration.\nUtilisé uniquement par les tests.', available: i % 7 !== 5, imageUrl: color ? '/api/shop/image/p' + (i + 1) : null };
});

// Contrat de l'issue n° 5 : le serveur recalcule tout et ne communique jamais les stocks.
const ORDER_KEYS = ['customer', 'expectedTotalCents', 'fulfillment', 'lines', 'requestId'];
function placeOrder(state, body) {
  if (!state.orders) return [403, { code: 'SIMULATION_DISABLED', erreur: 'Simulation désactivée.' }];
  if (Object.keys(body).sort().join() !== ORDER_KEYS.join() || !/@example\.test$/.test(body.customer?.email))
    return [400, { code: 'INVALID_REQUEST', erreur: 'Demande invalide.' }];
  const content = JSON.stringify(body);
  const known = state.orders.find(o => o.requestId === body.requestId);
  if (known) return known.content === content ? [200, known.answer] : [409, { code: 'IDEMPOTENCY_CONFLICT', erreur: 'Clé déjà utilisée.' }];
  let total = 0, changed = false;
  for (const { productId, quantity, expectedUnitCents } of body.lines) {
    const p = state.products.find(x => x.id === productId);
    if (!p?.available || quantity > (state.stock[productId] ?? 10) || p.priceCents !== expectedUnitCents) changed = true;
    else total += p.priceCents * quantity;
  }
  if (changed || total !== body.expectedTotalCents) return [409, { code: 'CATALOG_CHANGED', erreur: 'Le catalogue a changé.' }];
  const answer = { orderId: body.requestId, reference: 'WEB-TEST' + (state.orders.length + 1), status: 'pending', totalCents: total, currency: 'EUR', mode: 'simulation' };
  state.orders.push({ requestId: body.requestId, content, answer });
  return [201, answer];
}

export function createMock(options = {}) {
  // orders: null = commandes désactivées ; un tableau = simulation ouverte.
  const state = { products: demoProducts, fail: () => false, delay: 0, requests: [], orders: null, posts: [], stock: {}, reply: null, capabilities: null, ...options };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    state.requests.push(url.pathname + url.search);
    const send = (status, type, body) => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    if (Object.hasOwn(FILES, url.pathname)) {
      const file = FILES[url.pathname];
      return send(200, TYPES[file.split('.')[1]] + '; charset=utf-8', readFileSync(new URL('../' + file, import.meta.url)));
    }
    if (url.pathname === '/api/shop/catalog') {
      if (state.delay) await new Promise(done => setTimeout(done, state.delay));
      const limit = Number(url.searchParams.get('limit')), offset = Number(url.searchParams.get('offset'));
      if (state.fail(offset)) return send(503, 'application/json', '{"erreur":"test"}');
      return send(200, 'application/json', JSON.stringify({ products: state.products.slice(offset, offset + limit), hasMore: offset + limit < state.products.length }));
    }
    if (url.pathname === '/api/shop/order-capabilities') {
      const enabled = Boolean(state.orders);
      await state.capabilities?.();
      return send(200, 'application/json', JSON.stringify({ enabled, mode: 'simulation', currency: 'EUR' }));
    }
    if (url.pathname === '/api/shop/orders' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      state.posts.push(body);
      const [status, answer] = await state.reply?.(body, () => placeOrder(state, body)) || placeOrder(state, body);
      if (state.delay) await new Promise(done => setTimeout(done, state.delay));
      return send(status, 'application/json', JSON.stringify(answer));
    }
    const image = /^\/api\/shop\/image\/p(\d+)$/.exec(url.pathname);
    const color = image && ITEMS[(image[1] - 1) % ITEMS.length][3];
    if (color) return send(200, 'image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><path fill="#efe9fc" d="M0 0h400v400H0z"/><circle cx="200" cy="190" r="110" fill="${color}"/><path d="M90 320h220" stroke="#19233e" stroke-width="8"/></svg>`);
    send(404, 'text/plain', 'introuvable');
  });
  return { state, listen: port => new Promise(done => server.listen(port, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`))),
    close: () => { server.closeAllConnections(); server.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('Boutique de test :', await createMock({ orders: [] }).listen(8360) + '/shop');
