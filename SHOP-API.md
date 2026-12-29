# VENTE 360 Shop V0.9 — contrat API public (branche test)

Coordination avec Claude : issue #2. Base V0.8, branche develop-shop-api. Aucun changement de production, de secret ni de binding D1.

## Publication

L'administrateur coche « Publier dans VENTE 360 Shop » dans la fiche produit. Seuls les produits qui sont à la fois explicitement publiés et de statut Actif figurent dans le catalogue. Le champ booléen `published` est enregistré dans le document produit D1 existant : aucun nouveau schéma ni migration, les anciens produits sont privés par défaut. Les imports de sauvegarde désactivent la publication et un import CSV modifiant des produits publiés demande confirmation. Les fiches masquées sont retirées immédiatement du catalogue et leurs images ne sont plus servies. Une ancienne version V0.8 qui enregistre le catalogue peut supprimer le nouveau drapeau et donc dépublier des produits ; éviter les écritures concurrentes depuis différentes branches de prévisualisation.

## API

- GET `/api/shop/catalog?limit=24&offset=0`. Pagination (limit 1–48, offset 0–3000). Filtres facultatifs `q` et `category` (nom exact de catégorie). Réponse : `{ products: [{id,name,description,priceCents,currency,category,available,imageUrl}], hasMore: boolean }`.
- `priceCents` : TTC, entier; `currency` : EUR; `available` : booléen (stock strictement positif); `imageUrl` : chemin relatif ou null.
- GET `/api/shop/image/:id` : image JPEG, PNG ou WebP, seulement pour un produit publié et actif. Si absente, invalide ou non publique : 404.
- La lecture publique ne crée pas de table ni de compte ni d'enregistrement. Si le catalogue D1 n'est pas encore initialisé : produits vides. Les requêtes publiques ne retournent pas le document interne, le prix d'achat, les fournisseurs, les quantités exactes, les comptes ni les données des clients.
- Les réponses ne sont pas mises en cache pour que la dépublication prenne effet immédiatement. Les protections contre les abus et la charge devront être évaluées avant production.

## Interface Claude

Routes publiques exactes : `/shop`, `/shop.html`, `/shop.css`, `/shop.js` (GET/HEAD, Worker-first). La politique CSP autorise scripts et styles externes de même origine, sans scripts/styles inline, images de même origine et data, connexions de même origine. Aucun code de l'interface Claude n'est livré dans cette branche. Les pages retournent 404 jusqu'à la disponibilité de ses fichiers. Le tableau de bord privé et son CSP restent inchangés.

Le panier de cette phase est une démonstration locale, sans transmission de commande, paiement ni données personnelles. La publication réelle, les commandes, les réservations de stock, la livraison et les mentions réglementaires seront à concevoir et valider avant tout lancement public commercial.

## Tests

`node --test tests/auth.test.mjs` (Node 24) : 32 tests locaux, comptes et produits fictifs dans SQLite en mémoire. Aucun produit réel publié ni ajouté. Tests : catalogue vide jusqu'à publication explicite, filtrage, pagination, DTO minimal, images, dépublication, autorisation et absence d'écritures publiques.
