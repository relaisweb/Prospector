# Coûts et quotas

> Aucun prix fournisseur n'est inscrit dans le code ni dans ce document : les tarifs changent. Ils doivent être relevés
> sur les pages officielles au moment de l'activation et saisis dans Paramètres → Fournisseurs.

## Coût du MVP local : 0 $

Développement, tests, seed démo, recherche manuelle, recherche simulée et audit de pages fixtures : aucun appel payant.
La recherche simulée et l'audit fixture enregistrent un coût de 0 (AC19).

## Plafonds applicatifs (défauts, configurables)

| Plafond | Défaut | Où |
|---|---|---|
| Dépenses API externes / mois | 20 CAD | `MAX_MONTHLY_API_COST_CAD`, Paramètres → Budget |
| Dépenses API / job | 2 CAD | `MAX_JOB_API_COST_CAD` |
| Recherches / jour | 100 | `MAX_SEARCHES_PER_DAY` |
| Recherches / entreprise | 2 | `MAX_SEARCHES_PER_COMPANY` (1–5) |
| Appels simultanés / adaptateur | 2 | Paramètres → Budget |
| Pages / audit | 3 (1 Mio, 10 s par page) | Constantes `AUDIT_LIMITS` |
| IA | désactivée | — |

Mécanique : avant chaque appel, une ligne `api_usage` est **réservée atomiquement** (instruction conditionnelle unique
qui vérifie plafonds mensuel, par job, journalier et simultanéité) avec le coût **haut** estimé en micro-CAD. Le coût
réel remplace la réservation à la fin ; un résultat incertain conserve la réservation (approche conservatrice). Plafond
atteint → job en pause + alerte ; aucune bascule vers un autre service payant. Un fournisseur dont le coût par requête
est inconnu (`costPerRequestMicros = null`) **ne peut pas** être appelé.

Testé : 20 réservations concurrentes contre un plafond de 5 → exactement 5 acceptées (AC14).

> Le plafond applicatif n'est pas une garantie contre les frais hors application : configurer aussi les alertes de
> facturation chez chaque fournisseur et utiliser des clés de production distinctes.

## Coûts potentiels après déploiement (à vérifier, non inventés)

| Poste | Variable de coût | Source à consulter |
|---|---|---|
| Cloudflare Workers | requêtes, temps CPU ; plan gratuit ou payant | developers.cloudflare.com/workers/platform/pricing |
| Cloudflare D1 | lignes lues/écrites, stockage | developers.cloudflare.com/d1/platform/pricing |
| Cloudflare Access (Zero Trust) | nombre d'utilisateurs selon plan | page Zero Trust plans |
| Queues (si activées) | opérations | developers.cloudflare.com/queues/platform/pricing |
| Brave Search API (si activée) | par requête selon plan ; droits de stockage selon plan | brave.com/search/api |
| Nom de domaine | annuel | registraire |
| IA (non implémentée) | jetons | contrat du fournisseur |

Ordre de grandeur des volumes pilote : 100–200 entreprises, au plus 2 recherches chacune (≤ 400 requêtes au total),
au plus 3 pages d'audit par site. Les audits HTTP n'ont pas de coût fournisseur, seulement de l'exécution Worker.

## Limites de plateforme pertinentes

D1 : taille de base, nombre d'instructions par batch et de paramètres liés limités (d'où des lots d'import de 25,
ADR-008) ; Workers : temps CPU et sous-requêtes par invocation (d'où le traitement des jobs par petits lots). Valeurs
exactes : pages « limits » officielles listées au §15 du cahier, à relire avant la mise en production.
