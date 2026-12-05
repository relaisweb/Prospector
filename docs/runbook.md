# Runbook — jobs, imports, sauvegardes

## Jobs de recherche et d'audit

États job : QUEUED, RUNNING, PAUSED, COMPLETED, PARTIAL, FAILED, CANCELLED. États élément : PENDING, RUNNING, SUCCESS,
RETRYABLE_ERROR, FINAL_ERROR, SKIPPED, CANCELLED.

1. **Préparer** : `/prospects` → sélection (max 100) → « Rechercher » / « Auditer », ou `/jobs`.
2. **Estimer** : `POST /jobs` avec `dryRun: true` (défaut) renvoie seulement l'estimation : éléments, unités max, coût haut, fournisseur et motifs d'exclusion
   (sans domaine validé, déjà recherché 2 fois, exclu…).
3. **Confirmer** : `dryRun: false, confirm: true` crée le job de façon idempotente (clé d'idempotence) ; rien ne part sans confirmation.
4. **Traiter** : bouton « Traiter un lot » (`POST /jobs/:id/process`). Chaque élément est réclamé atomiquement avec un
   bail ; le budget est réservé avant tout appel payant.
5. **Annuler** : `POST /jobs/:id/cancel` arrête les nouveaux éléments ; une requête déjà partie n'est pas annulée.
6. **Pause automatique** : quota/plafond atteint ou fournisseur en 429/quota → `PAUSED` + motif ; aucune bascule vers un
   autre service. **Reprendre** : `POST /jobs/:id/resume` après correction.
7. **Relancer** : `POST /jobs/:id/retry` ne relance que `RETRYABLE_ERROR` (timeout, 429, 5xx ; max 3 tentatives, backoff
   exponentiel + jitter, `Retry-After` respecté). 401/403 et réponses invalides → `FINAL_ERROR`.
8. **Bail expiré** : un élément dont le bail a expiré après un appel potentiellement parti est marqué
   `UNCERTAIN_NEEDS_REVIEW` (aucun second appel, coût réservé conservé). Revue manuelle dans le détail du job.

Réinitialisation admin d'un job bloqué : annuler le job, puis en créer un nouveau sur la sélection (les éléments `SUCCESS`
ne sont pas refaits grâce aux compteurs de recherches et à la fraîcheur des audits).

## Imports RBQ

- Échec en cours d'import : relancer **la même commande** ; la CLI reprend après le dernier lot validé
  (`import_batches`). Un lot rejoué renvoie le résultat mémorisé ; un lot de même numéro au contenu différent est refusé.
- Annuler un import en cours : `POST /imports/:id/cancel` (bouton dans `/imports`) ; les lots déjà appliqués restent.
- Les conflits (`review_items`) sont à traiter dans la fiche prospect ou `/settings` → revues.

## Sauvegardes et restauration

```bash
export BACKUP_PASSPHRASE='…au moins 16 caractères, conservée hors dépôt…'
npm run backup                 # base locale ; --remote pour la base Cloudflare (après déploiement autorisé)
npm run backup:test            # restaure la dernière sauvegarde dans une base D1 vierge en mémoire et compare
```

- Sortie : `backups/d1-<local|remote>-<horodatage>.sql.enc` (AES-256-GCM, clé dérivée par scrypt) + manifeste JSON (SHA-256 du clair,
  taille, source, date). `backups/` est ignoré par git. Sans `BACKUP_PASSPHRASE`, le fichier est en clair : à éviter hors local.
- Le test de restauration vérifie l'empreinte, le nombre de lignes de chaque table et `PRAGMA foreign_key_check`.
- Restauration réelle en production : créer une **nouvelle** base D1, `wrangler d1 execute <NOUVELLE_BASE> --remote --file restauré.sql`,
  vérifier, puis changer `database_id` et redéployer. Ne jamais écraser la base en service.
- Cloudflare D1 offre aussi Time Travel (restauration à un instant) : à vérifier selon le plan au moment du déploiement.

## Base locale

```bash
npm run db:reset:local -- --yes   # efface .wrangler/state (local seulement) et réapplique les migrations
npm run seed -- --reset           # supprime et recrée uniquement les données démo
```

## Incidents

- Fuite de secret : révoquer la clé chez le fournisseur, `wrangler secret put` la nouvelle, consigner au registre des incidents.
- Dépense anormale : passer le fournisseur à `approved: false` (Paramètres → Fournisseurs), annuler les jobs, vérifier
  `api_usage` (`/reports` → dépenses API) et l'alerte de facturation du fournisseur.
- Demande de retrait d'une personne/entreprise : exclusion globale immédiate, puis suppression admin si demandée
  (l'exclusion minimale est conservée pour empêcher la réactivation).
