// VENTE 360 Shop : vitrine publique et commandes de simulation, sans paiement.
// Les données du catalogue sont toujours insérées comme texte, jamais comme HTML.

export const PAGE_SIZE = 24;
export const MAX_QUANTITY = 10;
export const MAX_LINES = 100;
const IMAGE_PATH = /^\/api\/shop\/image\/[A-Za-z0-9_-]{1,100}$/;
const MAX_PAGES = 200;
const CART_KEY = 'vente360-shop-panier-v1';
const ORDER_KEY = 'vente360-shop-derniere-commande-v1';
const ATTEMPT_KEY = 'vente360-shop-envoi-incertain-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NO_CATEGORY = 'Autres produits';

/* ---------- Fonctions pures (testées dans tests/shop-ui.test.mjs) ---------- */

export const normalize = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const formatPrice = cents =>
  (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

// Seul le chemin exact de l'API d'images est accepté, sans réinterprétation d'URL.
export const safeImage = value => typeof value === 'string' && IMAGE_PATH.test(value) ? value : null;

// Ne conserve que les champs du contrat ; un produit invalide est ignoré.
export function readProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'number' ? String(raw.id) : raw.id;
  if (typeof id !== 'string' || !id || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  if (!Number.isSafeInteger(raw.priceCents) || raw.priceCents < 0 || raw.currency !== 'EUR') return null;
  return {
    id,
    name: raw.name.trim(),
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    priceCents: raw.priceCents,
    category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : NO_CATEGORY,
    available: raw.available === true,
    image: safeImage(raw.imageUrl)
  };
}

export function filterProducts(products, { q = '', category = '', onlyAvailable = false, sort = '' } = {}) {
  const words = normalize(q).split(/\s+/).filter(Boolean);
  const list = products.filter(p => {
    if (category && p.category !== category) return false;
    if (onlyAvailable && !p.available) return false;
    const text = normalize(p.name + ' ' + p.category + ' ' + p.description);
    return words.every(word => text.includes(word));
  });
  if (sort === 'price-asc') list.sort((a, b) => a.priceCents - b.priceCents);
  if (sort === 'price-desc') list.sort((a, b) => b.priceCents - a.priceCents);
  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return list;
}

// Le panier ne stocke que des identifiants et des quantités, jamais de prix.
export function readCart(text) {
  const cart = new Map();
  try {
    const rows = JSON.parse(text);
    if (Array.isArray(rows)) for (const row of rows.slice(0, MAX_LINES)) {
      if (typeof row?.id === 'string' && row.id && Number.isInteger(row.quantity) && row.quantity > 0)
        cart.set(row.id, Math.min(row.quantity, MAX_QUANTITY));
    }
  } catch { /* panier illisible : on repart d'un panier vide */ }
  return cart;
}

// Ajoute au panier en respectant les limites ; renvoie 'ok', 'quantity' ou 'lines'.
export function addToCart(cart, id, quantity) {
  if (!cart.has(id) && cart.size >= MAX_LINES) return 'lines';
  const wanted = (cart.get(id) || 0) + quantity;
  cart.set(id, Math.min(wanted, MAX_QUANTITY));
  return wanted > MAX_QUANTITY ? 'quantity' : 'ok';
}

export const writeCart = cart => JSON.stringify([...cart].map(([id, quantity]) => ({ id, quantity })));

export function cartTotal(cart, products) {
  let total = 0;
  for (const [id, quantity] of cart) {
    const p = products.get(id);
    if (p?.available) total += p.priceCents * quantity;
  }
  return total;
}

export function parseRoute(hash) {
  const [path, query = ''] = String(hash).replace(/^#/, '').split('?');
  const match = /^\/produit\/(.+)$/.exec(path);
  if (match) {
    try { return { view: 'product', id: decodeURIComponent(match[1]) }; }
    catch { return { view: 'product', id: '' }; }
  }
  if (path === '/commande') return { view: 'checkout' };
  if (path === '/commande/envoyee') return { view: 'sent' };
  const params = new URLSearchParams(query);
  return { view: 'catalogue', q: (params.get('q') || '').slice(0, 80), category: params.get('categorie') || '' };
}

export function catalogueHash({ q = '', category = '' } = {}) {
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q);
  if (category) params.set('categorie', category);
  const query = params.toString();
  return '#/' + (query ? '?' + query : '');
}

/* Commande */

// Contrat : issue n° 5. Tout ce qui n'est pas explicitement une simulation ouverte est fermé.
export const ordersEnabled = raw => raw?.enabled === true && raw.mode === 'simulation' && raw.currency === 'EUR';

// Vérifie la saisie ; le serveur reste seul juge et refait ces contrôles.
export function checkForm(values) {
  const v = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value ?? '').trim()]));
  const errors = {};
  if (!['pickup', 'shipping'].includes(v.mode)) errors.mode = 'Choisissez le retrait ou la livraison.';
  if (!v.firstName || v.firstName.length > 80) errors.firstName = 'Indiquez un prénom fictif, de 80 caractères au maximum.';
  if (!v.lastName || v.lastName.length > 80) errors.lastName = 'Indiquez un nom fictif, de 80 caractères au maximum.';
  if (!/^[^\s@]+@example\.test$/i.test(v.email || '') || v.email.length > 120)
    errors.email = 'Utilisez une adresse fictive se terminant par @example.test.';
  if (Object.keys(errors).length) return { errors, data: null };
  return { errors, data: {
    customer: { firstName: v.firstName, lastName: v.lastName, email: v.email },
    fulfillment: { mode: v.mode }
  } };
}

// Lignes réellement commandables, et nombre de lignes laissées de côté.
export function orderLines(cart, products) {
  const lines = [];
  for (const [id, quantity] of cart) {
    const p = products.get(id);
    if (p?.available) lines.push({ id, quantity, name: p.name, unitPriceCents: p.priceCents });
  }
  return { lines, skipped: cart.size - lines.length };
}

// Écarts entre le récapitulatif validé et le catalogue relu, en phrases pour l'acheteur.
export function describeChanges(lines, products) {
  return lines.flatMap(line => {
    const p = products.get(line.id);
    if (!p?.available) return [`${line.name} n’est plus disponible.`];
    if (p.priceCents !== line.unitPriceCents)
      return [`${line.name} passe de ${formatPrice(line.unitPriceCents)} à ${formatPrice(p.priceCents)}.`];
    return [];
  });
}

// Le total du reçu doit être celui qui a été envoyé ; sinon l'issue de l'envoi est incertaine.
export function readOrder(raw, expectedCents = raw?.totalCents) {
  if (!raw || raw.mode !== 'simulation' || raw.status !== 'pending' || raw.currency !== 'EUR') return null;
  if (typeof raw.reference !== 'string' || !/^WEB-[A-Za-z0-9_-]{1,60}$/.test(raw.reference)) return null;
  if (!Number.isSafeInteger(raw.totalCents) || raw.totalCents < 0 || raw.totalCents !== expectedCents) return null;
  return { reference: raw.reference, status: raw.status, totalCents: raw.totalCents, currency: raw.currency, mode: raw.mode };
}

// Que devient la clé d'envoi (requestId) selon la réponse ?
//   'drop' : issue certaine, le prochain envoi aura une nouvelle clé ;
//   'keep' : la demande a pu être enregistrée, tout renvoi doit garder cette clé.
// Après un envoi incertain, aucun refus ne prouve rien : la première requête peut être encore
// en cours et s'enregistrer ensuite. La clé reste jusqu'à un reçu ou un choix explicite.
export function attemptFate(httpStatus, code, wasUncertain) {
  const refused = httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && code !== 'IDEMPOTENCY_CONFLICT';
  return refused && !wasUncertain ? 'drop' : 'keep';
}

/* ---------- Interface ---------- */

function start() {
  const $ = id => document.getElementById(id);
  const products = new Map();      // id -> produit, dans l'ordre de l'API
  let status = 'loading';          // loading | ready | error
  let busy = false;                // un seul chargement à la fois
  let epoch = 0;                   // change à chaque rechargement : périme tout le DOM déjà rendu
  let route = parseRoute(location.hash);
  let lastCatalogue = route.view === 'catalogue' ? catalogueHash(route) : '#/';
  let shown = PAGE_SIZE;
  let toastTimer;
  let ordersOpen = false;          // simulation de commande activée par le serveur
  let capabilitiesKnown = false;
  let sending = false;
  let capabilitiesRead = 0;        // numéro de la dernière lecture : une réponse plus ancienne est ignorée
  // Clé d'un envoi sans issue certaine. Seule cette valeur aléatoire est gardée dans l'onglet,
  // jamais le contenu de la demande ni une empreinte.
  let attempt = null;              // { id, uncertain }
  let attemptStored = true;
  try {
    const id = sessionStorage.getItem(ATTEMPT_KEY);
    if (UUID.test(id)) attempt = { id, uncertain: true };
  } catch { attemptStored = false; }
  let cart;
  try { cart = readCart(localStorage.getItem(CART_KEY)); } catch { cart = new Map(); }

  // Création d'éléments : les enfants texte deviennent des nœuds texte.
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'onclick') el.addEventListener('click', value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    el.append(...children.filter(child => child !== null && child !== undefined));
    return el;
  }

  const productHash = id => '#/produit/' + encodeURIComponent(id);

  function media(p, eager = false) {
    const box = h('span', { class: 'media' });
    const initial = () => box.replaceChildren(
      h('span', { class: 'initial', 'aria-hidden': 'true' }, [...p.name][0].toLocaleUpperCase('fr')));
    if (!p.image) { initial(); return box; }
    const img = h('img', { alt: '', loading: eager ? 'eager' : 'lazy', decoding: 'async' });
    img.addEventListener('error', initial, { once: true });
    img.src = p.image;
    box.append(img);
    return box;
  }

  function toast(text) {
    clearTimeout(toastTimer);
    $('toast').textContent = text;
    toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 3500);
  }

  function stateBox(title, text, label, action) {
    return [h('h2', {}, title), h('p', {}, text),
      label ? h('button', { class: 'button', type: 'button', onclick: action }, label) : null].filter(Boolean);
  }

  /* Catalogue */

  // La première page s'affiche dès réception ; les suivantes complètent
  // la recherche et les catégories, que l'API ne filtre pas elle-même.
  // Chaque appel repart de zéro : rien n'est conservé d'une lecture précédente,
  // car un prix, une disponibilité ou une publication a pu changer entre-temps.
  async function load() {
    if (busy) return;
    busy = true;
    epoch++;
    products.clear();
    status = 'loading';
    loadCapabilities();
    render();
    let offset = 0;
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const response = await fetch(`/api/shop/catalog?limit=${PAGE_SIZE}&offset=${offset}`,
          { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (!Array.isArray(data?.products)) throw new Error('Réponse inattendue');
        for (const raw of data.products) {
          const p = readProduct(raw);
          if (p && !products.has(p.id)) products.set(p.id, p);
        }
        offset += data.products.length;
        if (data.hasMore !== true || !data.products.length) { status = 'ready'; break; }
        render();
      }
      if (status === 'loading') status = 'error';
    } catch (error) {
      console.error('VENTE 360 Shop : catalogue indisponible', error?.message);
      status = 'error';
    }
    busy = false;
    render();
  }

  // Le bouton cliqué disparaît pendant le chargement : le focus va au titre.
  function retry() {
    load();
    (route.view === 'catalogue' ? $('catalogueTitle') : $('contenu')).focus({ preventScroll: true });
  }

  function card(p) {
    return h('li', { class: 'item' + (p.available ? '' : ' is-off'), 'data-id': p.id },
      media(p),
      h('h3', {}, h('a', { href: productHash(p.id) }, p.name)),
      h('p', { class: 'cat' }, p.category),
      h('div', { class: 'item-foot' },
        h('span', { class: 'price' }, formatPrice(p.priceCents)),
        p.available
          ? h('button', { class: 'button quiet', type: 'button', 'aria-label': 'Ajouter au panier : ' + p.name, onclick: () => add(p, 1) }, 'Ajouter')
          : h('span', { class: 'off' }, 'Indisponible')));
  }

  const skeleton = () => h('li', { class: 'skeleton', 'aria-hidden': 'true' },
    h('span', { class: 'media' }), h('div', { class: 'bar' }), h('div', { class: 'bar' }));

  function renderCategories() {
    const names = [...new Set([...products.values()].map(p => p.category))].sort((a, b) => a.localeCompare(b, 'fr'));
    if (route.category && !names.includes(route.category)) names.push(route.category);
    const box = $('categories');
    const key = JSON.stringify([names, route.category]);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    const active = box.contains(document.activeElement);
    const pick = category => { location.hash = catalogueHash({ q: route.q, category }); };
    if (names.length > 10) {
      const select = h('select', { 'aria-label': 'Catégorie' }, h('option', { value: '' }, 'Toutes les catégories'),
        ...names.map(name => h('option', { value: name }, name)));
      select.value = route.category;
      select.addEventListener('change', () => pick(select.value));
      box.replaceChildren(select);
      if (active) select.focus();
      return;
    }
    const scroll = box.scrollLeft;
    box.replaceChildren(...['', ...names].map(name => h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(name === route.category), onclick: () => pick(name)
    }, name || 'Tout')));
    box.scrollLeft = scroll;
    if (active) box.querySelector('[aria-pressed=true]').focus();
  }

  function renderCatalogue() {
    const filtering = Boolean(route.q.trim() || route.category || $('onlyAvailable').checked);
    const list = filterProducts([...products.values()],
      { ...route, onlyAvailable: $('onlyAvailable').checked, sort: $('sort').value });
    const visible = list.slice(0, shown);
    const loading = status === 'loading';

    $('hero').hidden = Boolean(route.q.trim() || route.category);
    $('catalogueTitle').textContent = route.category || (route.q.trim() ? 'Résultats de recherche' : 'Catalogue');
    $('filters').hidden = !products.size;
    if (products.size) renderCategories();
    $('partialError').hidden = !(status === 'error' && products.size);
    $('refresh').disabled = loading;
    $('resultCount').textContent = loading
      ? 'Chargement du catalogue…'
      : list.length ? `${list.length} produit${list.length > 1 ? 's' : ''}` : '';

    const grid = $('grid');
    const waiting = loading && !visible.length;
    grid.setAttribute('aria-busy', String(waiting));
    const key = waiting ? 'loading' : JSON.stringify([epoch, visible.map(p => p.id)]);
    if (grid.dataset.key !== key) {
      grid.dataset.key = key;
      // Les cartes déjà affichées sont réutilisées, sans recharger leur image.
      const reusable = grid.dataset.epoch === String(epoch);
      const existing = new Map(reusable ? [...grid.querySelectorAll('.item')].map(el => [el.dataset.id, el]) : []);
      grid.dataset.epoch = epoch;
      const focused = grid.contains(document.activeElement) ? document.activeElement : null;
      grid.replaceChildren(...(waiting
        ? Array.from({ length: 8 }, skeleton)
        : visible.map(p => existing.get(p.id) || card(p))));
      if (focused?.isConnected) focused.focus({ preventScroll: true });
    }
    $('more').hidden = list.length <= shown;

    const box = $('catalogueState');
    box.hidden = loading || visible.length > 0;
    if (box.hidden) return box.replaceChildren();
    if (!products.size && status === 'error') box.replaceChildren(...stateBox('Le catalogue ne répond pas',
      'Vérifiez votre connexion, puis réessayez.', 'Réessayer', retry));
    else if (!products.size) box.replaceChildren(...stateBox('Aucun produit en ligne pour le moment',
      'Les produits apparaîtront ici dès leur publication.'));
    else if (filtering) box.replaceChildren(...stateBox('Aucun produit trouvé',
      'Essayez un autre mot ou une autre catégorie.', 'Voir tout le catalogue', () => {
        $('onlyAvailable').checked = false;
        if (location.hash === '#/' || !location.hash) render(); else location.hash = '#/';
      }));
  }

  /* Fiche produit */

  function quantityControl(name, value, change, min = 1) {
    const output = h('output', { 'aria-live': 'polite' }, String(value));
    const less = h('button', { type: 'button', 'aria-label': 'Diminuer la quantité : ' + name }, '−');
    const more = h('button', { type: 'button', 'aria-label': 'Augmenter la quantité : ' + name }, '+');
    const update = next => {
      value = next;
      output.textContent = String(value);
      less.disabled = value <= min;
      more.disabled = value >= MAX_QUANTITY;
    };
    less.addEventListener('click', () => { update(value - 1); change(value); });
    more.addEventListener('click', () => { update(value + 1); change(value); });
    update(value);
    return h('div', { class: 'qty' }, less, output, more);
  }

  function renderProduct() {
    const box = $('product');
    const p = products.get(route.id);
    const related = p ? [...products.values()].filter(o => o.category === p.category && o.id !== p.id).slice(0, 4) : [];
    const key = p ? JSON.stringify([epoch, p.id, related.map(o => o.id)]) : status;
    if (box.dataset.key === key) return;
    // Les pages suivantes du catalogue ne doivent compléter que les suggestions.
    if (p && box.dataset.product === p.id && box.dataset.epoch === String(epoch)) {
      box.dataset.key = key;
      box.querySelector('.related')?.remove();
      if (related.length) box.append(relatedSection(related));
      return;
    }
    box.dataset.key = key;
    box.dataset.product = p ? p.id : '';
    box.dataset.epoch = epoch;
    const back = h('a', { class: 'back', href: lastCatalogue }, '← Retour au catalogue');
    if (!p) {
      const message = h('div', { class: 'state' });
      if (status === 'loading') message.append(h('p', { role: 'status' }, 'Chargement du produit…'));
      else if (status === 'error') message.append(...stateBox('Le catalogue ne répond pas', 'Vérifiez votre connexion, puis réessayez.', 'Réessayer', retry));
      else message.append(...stateBox('Ce produit n’est plus en ligne', 'Il a peut-être été retiré du catalogue.'));
      box.replaceChildren(back, message);
      return;
    }
    let quantity = 1;
    box.replaceChildren(back,
      h('article', { class: 'sheet' + (p.available ? '' : ' is-off') },
        media(p, true),
        h('div', {},
          h('p', { class: 'cat' }, p.category),
          h('h1', { tabindex: '-1' }, p.name),
          h('p', {}, h('span', { class: 'price' }, formatPrice(p.priceCents)), h('span', {}, 'TTC')),
          h('p', { class: p.available ? 'stock' : 'stock off' }, p.available ? 'Disponible' : 'Indisponible pour le moment'),
          p.available ? h('div', { class: 'buy' },
            quantityControl(p.name, 1, value => { quantity = value; }),
            h('button', { class: 'button', type: 'button', onclick: () => add(p, quantity) }, 'Ajouter au panier')) : null,
          p.description ? h('div', { class: 'about' }, h('h2', {}, 'Description'), h('p', {}, p.description)) : null)),
      ...(related.length ? [relatedSection(related)] : []));
  }

  const relatedSection = list => h('section', { class: 'related' },
    h('h2', {}, 'Dans la même catégorie'), h('ul', { class: 'grid' }, ...list.map(card)));

  /* Panier */

  function saveCart() {
    try { localStorage.setItem(CART_KEY, writeCart(cart)); }
    catch { /* stockage refusé : le panier vit le temps de la page */ }
    renderCart();
  }

  function add(p, quantity) {
    const result = addToCart(cart, p.id, quantity);
    if (result !== 'lines') saveCart();
    toast({
      ok: `Ajouté au panier : ${p.name}`,
      quantity: `Quantité limitée à ${MAX_QUANTITY} par produit : ${p.name}`,
      lines: `Panier limité à ${MAX_LINES} produits différents : retirez-en un pour ajouter ${p.name}`
    }[result]);
  }

  function setQuantity(id, quantity) {
    cart.set(id, quantity);
    try { localStorage.setItem(CART_KEY, writeCart(cart)); } catch { /* voir saveCart */ }
    renderCartSummary();
    const p = products.get(id);
    const line = [...$('cartBody').querySelectorAll('.line')].find(el => el.dataset.id === id);
    if (line && p) line.querySelector('.price').textContent = formatPrice(p.priceCents * quantity);
  }

  function remove(id) {
    cart.delete(id);
    saveCart();
    $('cartTitle').focus();
  }

  function cartLine(id, quantity) {
    const p = products.get(id);
    const label = p ? p.name : 'Produit retiré du catalogue';
    const drop = h('button', { class: 'link', type: 'button', 'aria-label': 'Retirer du panier : ' + label, onclick: () => remove(id) }, 'Retirer');
    if (!p) return h('li', { class: 'line', 'data-id': id }, h('span', { class: 'media' }),
      h('div', {}, h('h3', {}, status === 'ready' ? label : status === 'loading' ? 'Chargement…' : 'Produit momentanément inaccessible'), drop));
    const link = h('a', { href: productHash(id), onclick: () => $('cart').close() }, p.name);
    return h('li', { class: 'line' + (p.available ? '' : ' is-off'), 'data-id': id }, media(p),
      h('div', {}, h('h3', {}, link),
        p.available
          ? h('div', { class: 'line-foot' }, quantityControl(p.name, quantity, value => setQuantity(id, value)),
              h('span', { class: 'price' }, formatPrice(p.priceCents * quantity)))
          : h('p', { class: 'off' }, 'Indisponible, non compté dans le total'),
        drop));
  }

  function renderCartSummary() {
    $('cartCount').textContent = String([...cart.values()].reduce((sum, n) => sum + n, 0));
    $('cartFoot').hidden = !cart.size;
    const partial = status !== 'ready' && [...cart.keys()].some(id => !products.has(id));
    $('totalLabel').textContent = partial ? 'Total TTC provisoire' : 'Total TTC';
    $('cartTotal').textContent = formatPrice(cartTotal(cart, products));
    $('checkoutOpen').disabled = !ordersOpen || !orderLines(cart, products).lines.length;
    $('checkoutOpen').textContent = ordersOpen ? 'Commander (test)' : !capabilitiesKnown ? 'Vérification…' : 'Commande bientôt disponible';
    $('cartNote').textContent = ordersOpen
      ? 'Environnement de test — aucune commande réelle, aucun paiement.'
      : 'Panier de démonstration : aucune commande transmise, aucun paiement. Livraison non incluse.';
    if (route.view === 'checkout') renderCheckout();
  }

  function renderCart() {
    renderCartSummary();
    if (!$('cart').open) return;
    $('cartBody').replaceChildren(cart.size
      ? h('ul', {}, ...[...cart].map(([id, quantity]) => cartLine(id, quantity)))
      : h('div', { class: 'state' }, ...stateBox('Votre panier est vide', 'Ajoutez un produit pour le retrouver ici.',
          'Voir le catalogue', () => { $('cart').close(); if (route.view !== 'catalogue') location.hash = lastCatalogue; })));
  }

  /* Commande */

  // Sans réponse claire du serveur, la boutique reste une vitrine sans commande.
  async function loadCapabilities() {
    const read = ++capabilitiesRead;
    capabilitiesKnown = false;
    ordersOpen = false;
    let open = false;
    try {
      const response = await fetch('/api/shop/order-capabilities', { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      open = response.ok && ordersEnabled(await response.json());
    } catch { /* fermé par défaut */ }
    if (read !== capabilitiesRead) return;
    ordersOpen = open;
    capabilitiesKnown = true;
    $('heroNote').textContent = ordersOpen
      ? 'Parcourez le catalogue, composez votre panier et essayez la commande. Environnement de test — aucune commande réelle, aucun paiement.'
      : 'Parcourez le catalogue et composez votre panier. La boutique est en préparation : la commande en ligne n’est pas encore ouverte.';
    $('footNote').textContent = ordersOpen
      ? 'Environnement de test — aucune commande réelle, aucun paiement. Votre panier reste enregistré sur cet appareil.'
      : 'Boutique en préparation : aucune commande n’est transmise et aucun paiement n’est demandé. Votre panier reste enregistré sur cet appareil.';
    render();
  }

  const form = $('checkoutForm');
  const values = () => Object.fromEntries(new FormData(form));

  function showError(key, message) {
    const box = $('e-' + key);
    if (!box) return;
    box.textContent = message || '';
    box.hidden = !message;
    for (const input of form.querySelectorAll(`[name="${key}"]`))
      if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }

  function showErrors(errors) {
    for (const box of form.querySelectorAll('.error')) showError(box.id.slice(2), errors[box.id.slice(2)]);
    form.querySelector('[aria-invalid=true]')?.focus();
  }

  function alertBox(...content) {
    $('checkoutError').hidden = !content.length;
    $('checkoutError').replaceChildren(h('div', {}, ...content.map(item => typeof item === 'string' ? h('p', {}, item) : item)));
    if (content.length) $('checkoutError').focus();
  }

  function setAttempt(next) {
    attempt = next;
    try {
      if (next) sessionStorage.setItem(ATTEMPT_KEY, next.id); else sessionStorage.removeItem(ATTEMPT_KEY);
      attemptStored = true;
    } catch { attemptStored = false; }
  }

  function renderCheckout() {
    $('checkoutBack').href = lastCatalogue;
    const { lines, skipped } = orderLines(cart, products);
    let state = null;
    // Pendant un rechargement, le formulaire déjà affiché reste en place avec sa saisie.
    const waiting = !capabilitiesKnown || status === 'loading';
    if (waiting && $('checkoutMain').hidden) state = [h('p', { role: 'status' }, 'Chargement de votre commande…')];
    else if (!waiting && !ordersOpen) state = stateBox('La commande en ligne n’est pas ouverte',
      'Votre panier est conservé sur cet appareil.', 'Vérifier à nouveau', retry);
    else if (!waiting && status === 'error') state = stateBox('Le catalogue ne répond pas',
      'Les prix ne peuvent pas être vérifiés pour le moment. Votre saisie est conservée.', 'Réessayer', retry);
    else if (!waiting && !lines.length) state = stateBox('Votre panier ne contient aucun produit disponible',
      'Ajoutez un produit pour passer commande.', 'Voir le catalogue', () => { location.hash = lastCatalogue; });
    $('checkoutState').hidden = !state;
    $('checkoutState').replaceChildren(...(state || []));
    $('checkoutMain').hidden = Boolean(state);
    $('checkoutSend').disabled = waiting || sending;
    $('checkoutSend').textContent = sending ? 'Envoi en cours…' : 'Envoyer la commande de test';
    $('checkoutPending').hidden = sending || !attempt?.uncertain;
    $('checkoutPending').textContent = 'Un envoi précédent est resté sans confirmation : il a peut-être été enregistré. '
      + 'Renvoyez la même commande de test, elle ne sera pas enregistrée deux fois.'
      + (attemptStored ? '' : ' Ne rechargez pas cette page : votre navigateur ne permet pas de garder cette protection.');
    if (state || waiting) return;

    $('recapLines').replaceChildren(...lines.map(line => h('li', {},
      h('span', {}, `${line.quantity} × ${line.name}`), h('span', { class: 'price' }, formatPrice(line.unitPriceCents * line.quantity)))));
    $('recapSkipped').hidden = !skipped;
    $('recapSkipped').textContent = skipped > 1
      ? `${skipped} produits indisponibles de votre panier ne seront pas commandés.`
      : 'Un produit indisponible de votre panier ne sera pas commandé.';
    $('recapTotals').replaceChildren(h('div', { class: 'sum' },
      h('dt', {}, 'Total TTC des articles'), h('dd', {}, formatPrice(cartTotal(cart, products)))));
  }

  async function send(event) {
    event.preventDefault();
    if (sending || !ordersOpen || status !== 'ready') return;
    alertBox();
    const { errors, data } = checkForm(values());
    showErrors(errors);
    if (!data) return;
    const { lines } = orderLines(cart, products);
    if (!lines.length) return;
    const body = {
      lines: lines.map(({ id, quantity, unitPriceCents }) => ({ productId: id, quantity, expectedUnitCents: unitPriceCents })),
      ...data, expectedTotalCents: cartTotal(cart, products)
    };
    // Une clé incertaine sert à nouveau, même si la saisie a changé : le serveur signale alors
    // l'écart au lieu d'enregistrer une seconde commande. Elle est gardée avant l'envoi, car la
    // page peut être rechargée avant la réponse.
    const wasUncertain = Boolean(attempt?.uncertain);
    if (!attempt) setAttempt({ id: crypto.randomUUID(), uncertain: false });
    sending = true;
    renderCheckout();
    let response = null, answer = null;
    try {
      response = await fetch('/api/shop/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ requestId: attempt.id, ...body }), signal: AbortSignal.timeout(30000)
      });
      answer = await response.json();
    } catch { /* réponse perdue ou illisible : traitée comme incertaine ci-dessous */ }
    sending = false;
    const order = response?.ok ? readOrder(answer, body.expectedTotalCents) : null;
    if (order) return finish(order, lines);
    if (attemptFate(response?.status, answer?.code, wasUncertain) === 'drop') setAttempt(null);
    else attempt.uncertain = true;
    renderCheckout();
    await failed(response, answer, lines, wasUncertain);
  }

  function finish(order, lines) {
    setAttempt(null);
    // Seul ce qui a été commandé quitte le panier : un ajout fait entre-temps est conservé.
    for (const { id, quantity } of lines) {
      const left = (cart.get(id) || 0) - quantity;
      if (left > 0) cart.set(id, left); else cart.delete(id);
    }
    form.reset();
    // Aucune coordonnée ici : seulement de quoi réafficher la confirmation.
    lastOrder = order;
    try { sessionStorage.setItem(ORDER_KEY, JSON.stringify(order)); } catch { /* confirmation non conservée */ }
    if ($('cart').open) $('cart').close();
    // La page du formulaire est remplacée : « Précédent » ne ramène pas à une commande déjà envoyée.
    location.replace('#/commande/envoyee');
    saveCart();
  }

  async function failed(response, answer, lines, wasUncertain) {
    const earlier = wasUncertain ? ['Ce refus concerne seulement ce dernier envoi : l’issue du précédent reste inconnue.'] : [];
    const code = response && !response.ok ? answer?.code : '';
    if (code === 'CATALOG_CHANGED') {
      await load();
      if (status !== 'ready') return;   // l'écran propose déjà de réessayer
      const changes = describeChanges(lines, products);
      return alertBox('La commande de test n’a pas été enregistrée, car le catalogue a changé.',
        ...(changes.length ? changes : ['Le stock est peut-être insuffisant : réduisez les quantités dans le panier.']),
        'Vérifiez le récapitulatif, puis envoyez à nouveau.', ...earlier);
    }
    if (code === 'SIMULATION_DISABLED' || response?.status === 404 || response?.status === 405) {
      toast('Commande non envoyée : les commandes de test sont fermées.' + (wasUncertain ? ' L’issue de l’envoi précédent reste inconnue.' : ''));
      return load();
    }
    if (code === 'IDEMPOTENCY_CONFLICT') {
      return alertBox('Votre envoi précédent a bien été enregistré, mais avec un contenu différent. La commande affichée ici n’a pas été enregistrée.',
        'Envoyez-la seulement si vous voulez une seconde commande de test.',
        h('button', { class: 'button quiet', type: 'button', onclick: () => { setAttempt(null); form.requestSubmit(); } },
          'Envoyer une seconde commande de test'));
    }
    if (response?.status === 429)
      return alertBox('Trop d’envois rapprochés : la commande de test n’a pas été enregistrée. Patientez quelques minutes, puis réessayez.', ...earlier);
    if (response && response.status >= 400 && response.status < 500 && response.status !== 408)
      return alertBox('La commande de test a été refusée et n’a pas été enregistrée. Vérifiez les informations saisies, puis réessayez.', ...earlier);
    // Coupure, délai dépassé ou erreur serveur : la demande a pu être enregistrée.
    alertBox('Nous n’avons pas reçu la confirmation de la boutique.');
  }

  let lastOrder = null;
  try { lastOrder = readOrder(JSON.parse(sessionStorage.getItem(ORDER_KEY))); } catch { /* rien à réafficher */ }

  function renderSent() {
    $('checkoutBack').href = lastCatalogue;
    $('checkoutMain').hidden = true;
    $('checkoutState').hidden = false;
    const o = lastOrder;
    $('checkoutState').replaceChildren(...(o ? [
      h('h2', {}, 'Commande de test enregistrée'),
      h('p', {}, 'Référence : ', h('strong', {}, o.reference)),
      h('p', {}, `Total TTC des articles : ${formatPrice(o.totalCents)}`),
      h('p', {}, 'Il s’agit d’une simulation : rien n’est réservé, livré ni facturé.'),
      h('a', { class: 'button', href: lastCatalogue }, 'Retour au catalogue')
    ] : stateBox('Aucune commande récente', 'Aucune commande n’a été envoyée depuis cet onglet.', 'Voir le catalogue', () => { location.hash = lastCatalogue; })));
  }

  /* Affichage et événements */

  function render() {
    const onProduct = route.view === 'product';
    $('product').hidden = !onProduct;
    $('catalogue').hidden = route.view !== 'catalogue';
    $('checkout').hidden = !['checkout', 'sent'].includes(route.view);
    if (route.view !== 'catalogue') $('hero').hidden = true;
    $('checkoutTitle').textContent = route.view === 'sent' ? 'Confirmation' : 'Votre commande';
    if (onProduct) renderProduct();
    else if (route.view === 'checkout') renderCheckout();
    else if (route.view === 'sent') renderSent();
    else renderCatalogue();
    const p = onProduct && products.get(route.id);
    document.title = (p ? p.name + ' – ' : $('checkout').hidden ? '' : $('checkoutTitle').textContent + ' – ') + 'VENTE 360 Shop';
    // Le panier ouvert n'est reconstruit que si une de ses lignes attend le catalogue.
    if ($('cart').open && [...cart.keys()].every(id => products.has(id))
      && !$('cartBody').querySelector('.line > .media:empty')) renderCartSummary();
    else renderCart();
  }

  let catalogueScroll = 0;
  window.addEventListener('scroll', () => { if (route.view === 'catalogue') catalogueScroll = scrollY; }, { passive: true });

  window.addEventListener('hashchange', () => {
    const previous = route;
    const scroll = catalogueScroll;
    route = parseRoute(location.hash);
    if (route.view === 'catalogue') {
      const same = previous.view !== 'catalogue' && catalogueHash(route) === lastCatalogue;
      lastCatalogue = catalogueHash(route);
      if (!same) shown = PAGE_SIZE;
      if (document.activeElement !== $('search')) $('search').value = route.q;
      render();
      if (previous.view !== 'catalogue') {
        if (document.activeElement !== $('search')) $('catalogueTitle').focus({ preventScroll: true });
        scrollTo(0, same ? scroll : 0);
      }
    } else {
      render();
      scrollTo(0, 0);
      (route.view === 'product' ? $('product').querySelector('h1') || $('contenu') : $('checkoutTitle')).focus({ preventScroll: true });
    }
  });

  $('skip').addEventListener('click', event => { event.preventDefault(); $('contenu').focus(); });
  $('searchForm').addEventListener('submit', event => { event.preventDefault(); $('search').blur(); });
  $('search').addEventListener('input', () => {
    const q = $('search').value;
    if (route.view !== 'catalogue') { location.hash = catalogueHash({ q }); return; }
    route = { ...route, q };
    lastCatalogue = catalogueHash(route);
    history.replaceState(null, '', lastCatalogue);   // pas une entrée d'historique par lettre
    shown = PAGE_SIZE;
    scrollTo(0, 0);
    render();
  });
  for (const id of ['sort', 'onlyAvailable']) $(id).addEventListener('change', () => { shown = PAGE_SIZE; render(); });
  $('more').addEventListener('click', () => {
    const first = shown;
    shown += PAGE_SIZE;
    render();
    $('grid').children[first]?.querySelector('a').focus();
  });
  $('partialRetry').addEventListener('click', retry);
  $('refresh').addEventListener('click', load);
  $('cartOpen').addEventListener('click', () => { $('cart').showModal(); renderCart(); $('cartTitle').focus(); });
  $('cartClose').addEventListener('click', () => $('cart').close());
  $('cart').addEventListener('click', event => { if (event.target === $('cart')) $('cart').close(); });
  $('cartClear').addEventListener('click', () => { cart.clear(); saveCart(); $('cartTitle').focus(); });
  $('checkoutOpen').addEventListener('click', () => { $('cart').close(); location.hash = '#/commande'; });
  $('recapEdit').addEventListener('click', () => $('cartOpen').click());
  form.addEventListener('submit', send);
  form.addEventListener('input', event => { showError(event.target.name, ''); });
  window.addEventListener('storage', event => {
    if (event.key === CART_KEY || event.key === null) { cart = readCart(event.newValue); renderCart(); }
  });

  if (route.view === 'catalogue') $('search').value = route.q;
  load();
}

if (typeof document !== 'undefined') start();
