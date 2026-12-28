# VENTE 360 V0.8 — données commerciales partagées (test uniquement)

Cette version prolonge V0.7 dans `develop-auth`, sans modifier le binding de D1 ni fusionner dans `main`.

## Modèle de données

Le Worker utilise `v08_workspace` (révision et dernière écriture du commerce) et `v08_records` (enregistrements individuels, par collection : configuration, catégories, fournisseurs, produits, mouvements, clients et ventes). Ces tables sont créées de manière idempotente uniquement à la première lecture authentifiée par un administrateur. Les tables d'authentification existantes ne sont pas modifiées.

L'espace test représente une entreprise partagée entre administrateurs. Les autorisations métier des collaborateurs restent à définir. Les modifications passent par l'API authentifiée et un contrôle de révision; une écriture périmée est refusée au lieu d'écraser la dernière version. Les écritures et les mises à jour de stock liées aux ventes sont réalisées dans un lot transactionnel D1. Le client ne décide pas du prix ou du total de vente.

## Utilisation

Le tableau de bord charge les données D1. Le bouton Actualiser récupère les modifications des autres appareils. Les modifications sont confirmées seulement après réponse du serveur; en cas d'échec, un brouillon non confirmé peut être exporté depuis Sauvegardes, sans écrasement automatique. Le mode hors ligne n'est pas encore implémenté.

Mon entreprise, configuration des activités, familles/catégories, fournisseurs, produits et stocks reprennent les écrans existants. Clients et Ventes disposent de nouveaux écrans simples. Une vente peut contenir plusieurs produits actifs en stock, un client optionnel, un historique avec prix TTC et quantité, et décrémente le stock transactionnellement. Il ne s'agit pas encore d'une facturation réglementaire, d'un système de caisse, d'un paiement, ni d'une gestion comptable. Les ventes validées ne sont pas modifiables ou supprimables dans cette version.

Les clés locales V0.5/V0.6 et V0.7 restent intactes. Aucune migration automatique. L'export des anciennes données locales est disponible dans Sauvegardes; l'import global explicite avant première vente remplace les paramètres et le catalogue/clients, sans importer les anciens collaborateurs fictifs ni les ventes. Il est bloqué dès la première vente. L'export JSON intègre les ventes pour consultation et sauvegarde, mais il n'est pas une procédure complète de restauration transactionnelle. Une stratégie de sauvegarde/restauration devra être finalisée avant production.

## Limites de prévisualisation

Le modèle V0.8 charge le petit espace commercial en entier et contrôle sa révision globale. Limite applicative volontaire : 1,5 Mo de données sérialisées, selon le nombre de produits et photos. La pagination, le stockage d'images séparé, la segmentation des droits métier, la gestion multi-entreprises et la facturation doivent être étudiés avant mise en production.

## Vérification

`node --test tests/auth.test.mjs` (Node 24) : comptes fictifs locaux, SQLite et adaptateur D1 simulé. Inclut contrôles des droits, création des enregistrements, conflits de révision, validation, vente transactionnelle, stock et historique. Vérifier également l'interface dans deux appareils authentifiés : créer des données de test, actualiser l'autre appareil, puis faire une vente fictive et contrôler le stock. Ne pas importer de vraies données dans la prévisualisation sans décision explicite.
