// VENTE 360 Shop : vitrine publique (phase 1, sans commande ni paiement).
// Les données du catalogue sont toujours insérées comme texte, jamais comme HTML.

export const PAGE_SIZE = 24;
export const MAX_QUANTITY = 10;
export const MAX_LINES = 100;
const IMAGE_PATH = /^\/api\/shop\/image\/[A-Za-z0-9_-]{1,100}$/;
const MAX_PAGES = 200;
const CART_KEY = 'vente360-shop-panier-v1';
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
    (route.view === 'product' ? $('contenu') : $('catalogueTitle')).focus({ preventScroll: true });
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
  }

  function renderCart() {
    renderCartSummary();
    if (!$('cart').open) return;
    $('cartBody').replaceChildren(cart.size
      ? h('ul', {}, ...[...cart].map(([id, quantity]) => cartLine(id, quantity)))
      : h('div', { class: 'state' }, ...stateBox('Votre panier est vide', 'Ajoutez un produit pour le retrouver ici.',
          'Voir le catalogue', () => { $('cart').close(); if (route.view === 'product') location.hash = lastCatalogue; })));
  }

  /* Affichage et événements */

  function render() {
    const onProduct = route.view === 'product';
    $('product').hidden = !onProduct;
    $('catalogue').hidden = onProduct;
    if (onProduct) { $('hero').hidden = true; renderProduct(); }
    else renderCatalogue();
    const p = onProduct && products.get(route.id);
    document.title = (p ? p.name + ' – ' : '') + 'VENTE 360 Shop';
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
      const same = previous.view === 'product' && catalogueHash(route) === lastCatalogue;
      lastCatalogue = catalogueHash(route);
      if (!same) shown = PAGE_SIZE;
      if (document.activeElement !== $('search')) $('search').value = route.q;
      render();
      if (previous.view === 'product') {
        if (document.activeElement !== $('search')) $('catalogueTitle').focus({ preventScroll: true });
        scrollTo(0, same ? scroll : 0);
      }
    } else {
      render();
      scrollTo(0, 0);
      ($('product').querySelector('h1') || $('contenu')).focus({ preventScroll: true });
    }
  });

  $('skip').addEventListener('click', event => { event.preventDefault(); $('contenu').focus(); });
  $('searchForm').addEventListener('submit', event => { event.preventDefault(); $('search').blur(); });
  $('search').addEventListener('input', () => {
    const q = $('search').value;
    if (route.view === 'product') { location.hash = catalogueHash({ q }); return; }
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
  window.addEventListener('storage', event => {
    if (event.key === CART_KEY || event.key === null) { cart = readCart(event.newValue); renderCart(); }
  });

  if (route.view === 'catalogue') $('search').value = route.q;
  load();
}

if (typeof document !== 'undefined') start();
