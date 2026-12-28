# VENTE 360 V0.7 — authentification (prévisualisation)

Branche `develop-auth` uniquement. Ne pas fusionner dans `main` ni déployer en production avant validation explicite.

## Déploiement test

- Le binding D1 de prévisualisation doit être `DB → vente360-test`, différent de `vente360-db` en production.
- Conserver le secret `PASSWORD_PEPPER` existant (64 caractères hexadécimaux). Aucun nouveau secret requis pour la connexion.
- Le premier administrateur déjà créé reste inchangé. La page d'initialisation redirige vers la connexion après sa création.
- Lors de la première tentative de connexion, le Worker initialise de façon idempotente les tables `auth_sessions` et `auth_attempts` dans le D1 lié. Il ne modifie pas le schéma ni les lignes de `collaborateurs`.
- Les fichiers de test et ce document ne sont pas servis en tant qu'assets.

## Comportement

- Accès à l'application contrôlé côté Worker, y compris les URL directes des pages statiques.
- Vérification du format PBKDF2/HMAC existant, sel individuel et pepper. Ce format est conservé pour la compatibilité avec les comptes existants; le coût de dérivation est limité par la plateforme. Réévaluation nécessaire avant production.
- Sessions opaques de 8 heures, jeton aléatoire de 256 bits côté navigateur (cookie Secure, HttpOnly, SameSite=Strict, sans Domain), seule son empreinte est conservée dans D1. Révocation à la déconnexion, expiration et contrôle de l'état du compte et du mot de passe à chaque accès.
- POST d'authentification de même origine uniquement; limitation à 10 tentatives par fenêtre fixe de 10 minutes par adresse IP et par e-mail. Cette protection de test doit être évaluée avant mise en production (protections périphériques, défense contre déni de service, supervision, récupération de compte).
- Administrateur : tableau de bord historique et liste réelle des comptes D1 (lecture seule). Collaborateur : espace distinct, sans accès administrateur, en attente des modules commerciaux partagés et des règles d'autorisation métier.
- Les données commerciales restent locales et isolées par identifiant de compte dans le navigateur. Les anciennes clés V0.6 sont laissées telles quelles; export/import manuel possible. Le mécanisme local ne constitue pas un stockage confidentiel contre d'autres personnes qui ont accès au même profil navigateur.
- Aucun mot de passe, jeton de session ou secret n'est inscrit dans les logs applicatifs.

## Vérification

`node --test tests/auth.test.mjs` (Node 24, SQLite intégré). Ces tests utilisent des comptes fictifs locaux et un adaptateur D1 simulé sur SQLite. Ils ne sollicitent pas la base Cloudflare.

Après déploiement, ouvrir la prévisualisation en navigation privée : vérifier redirection vers la connexion, connexion avec le compte existant, identité, liste des collaborateurs, déconnexion et impossibilité d'accéder au tableau de bord sans session. Ne jamais transmettre de mot de passe à un tiers. Conserver toute donnée métier existante jusqu'à décision de migration.

## Gestion des collaborateurs — deuxième étape V0.7

- L'administrateur crée/modifie les comptes réels dans D1, choisit les rôles `administrateur` ou `collaborateur`, active/désactive les comptes et réinitialise leurs mots de passe. Aucun effacement de compte n'est proposé; le compte de l'administrateur connecté est protégé contre l'auto-désactivation ou la rétrogradation.
- Chaque nouveau mot de passe provisoire est haché avec le format existant préfixé par `temporary$`. Aucun changement du schéma D1 requis. Les comptes existants non provisoires conservent leurs identifiants.
- Une session provisoire est limitée au changement de mot de passe et à la déconnexion, même pour un administrateur. L'utilisateur doit choisir un mot de passe différent, puis se reconnecter. Les modifications de comptes et réinitialisations révoquent toutes les sessions de la cible dans une transaction D1. Le changement de son propre mot de passe révoque également toutes ses sessions.
- Les collaborateurs ont un espace personnel limité; les permissions métier (ventes, stocks, etc.) restent à définir lors du passage des données commerciales de localStorage vers D1.
- Tests locaux supplémentaires: création, doublons, autorisations, mot de passe provisoire, désactivation/réactivation, changement de rôle et révocation, réinitialisation. Ne créer aucun compte de démonstration sur la base Cloudflare sans besoin explicite.
