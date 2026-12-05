# Confidentialité et conformité — checklist

> Ce document n'est pas un avis juridique. Il décrit les garde-fous techniques du MVP et la liste de ce que
> l'administrateur (Relais Web) doit valider **avant** toute utilisation réelle (données réelles, contact de prospects).

## Garde-fous implémentés (vérifiés par tests)

| Exigence | Implémentation | Preuve |
|---|---|---|
| Aucun envoi automatique (courriel, SMS, message) | Aucun connecteur d'envoi. Les brouillons sont à copier, et seulement si le canal est admissible | Code : aucune intégration d'envoi ; `POST /companies/:id/draft` |
| Courriel de prospection seulement avec base LCAP documentée | `emailEligibility` : contact professionnel générique vérifié, permission `VERIFIED` non expirée **revue par une personne**, aucune exclusion/retrait, identification de l'expéditeur + texte de désabonnement configurés, prospect vérifié | AC11 (`crm.test.ts`, `rules.test.ts`) |
| Aucune exemption B2B présumée | Le statut `UNKNOWN` est traité comme interdit | `rules.test.ts` |
| Téléphone : professionnel vérifié, liste interne d'exclusion | `phoneEligibility` ; plages d'appel configurables (`compliance.callWindowStart/End`, 09:00–21:00 par défaut, **à valider**) ; aucun composeur | AC10 |
| Refus / retrait : effet immédiat | Exclusion globale ou par canal ; tâches concernées annulées ; actions bloquées côté serveur ; survit au réimport et à la purge (HMAC de l'identifiant externe) | AC10 (`crm.test.ts`, `import.test.ts`, E2E) |
| Communication entrante sans relance automatique | Activité de direction `INBOUND` : aucune tâche ni relance générée | `crm.test.ts` |
| Relances : tâches internes, J+3 puis J+7, max 2 | Suggestion seulement, après validation | `rules.test.ts` |
| Minimisation | Import : colonnes non mappées ignorées, pas de noms de personnes, préfixe postal seulement ; audits : pas de HTML stocké ; recherche : pas de snippets | `normalize.test.ts`, AC07 |
| Aucune affirmation d'absence de site non validée | Script : « Je n'ai pas trouvé votre site, est-ce que vous en avez un ? » tant que non validé ; `NO_SITE_FOUND` ne compte qu'après validation humaine | `rules.test.ts`, AC05 |
| IA | Désactivée et non branchée ; aucune donnée envoyée à un LLM | ADR-011 |
| Journalisation | `audit_log` sans secret ni contenu personnel ; erreurs sans pile | AC12 |
| Export | Champs de sources non approuvées masqués, aucune coordonnée, injection de formule neutralisée, max 5 000 lignes | AC15 |
| Données démo | Marquées `is_demo`, jamais dans les KPI réels | ADR-015 |
| Secrets | Jamais affichés (état « configuré » seulement), jamais commités | AC12, AC17 |

## Rétention (choix opérationnels configurables, pas des délais légaux)

| Donnée | Défaut | Mécanisme |
|---|---|---|
| Preuves d'audit | 90 jours avant revalidation | `expires_at` ; signal de péremption dans la fiche |
| Prospect inactif | 12 mois avant revue/purge proposée | Paramètres → Rétention (liste) ; suppression admin `DELETE /companies/:id` (purge des dépendances, exclusions conservées) |
| Fichier brut d'import | 7 jours max | Aucun fichier stocké côté serveur (CLI) : supprimer la copie locale |
| Journaux | 30 jours | `POST /retention/purge-logs` (bouton Paramètres) |
| Consentements, exclusions, documents commerciaux | **À définir par le responsable** | Conservés ; non purgés automatiquement |

## À valider par l'administrateur avant usage réel (bloquants de mise en production)

- [ ] Responsable de la protection des renseignements personnels désigné (`compliance.privacyOfficer`).
- [ ] Politique de confidentialité, registre des incidents, processus d'accès/rectification/retrait.
- [ ] Évaluation des facteurs relatifs à la vie privée (Loi 25) si requise, notamment pour les communications hors Québec
      (Cloudflare traite des données hors Québec ; aucune résidence québécoise n'est promise).
- [ ] Licence de réutilisation du CSV RBQ vérifiée ; source approuvée dans Paramètres → Sources.
- [ ] Obligations CRTC/LNNTE vérifiées (`compliance.dnclReviewed`), plages d'appel confirmées, identification de Relais Web.
- [ ] Coordonnées d'expéditeur réelles (adresse postale, courriel/téléphone) et texte de désabonnement (`sender`).
      Traitement des désabonnements dans le délai légal (au plus 10 jours ouvrables) : procédure manuelle à documenter.
- [ ] Contrats/conditions des fournisseurs (Cloudflare ; Brave ou autre si activé ; IA si activée un jour).
- [ ] Durées de conservation des consentements, exclusions et documents commerciaux.
- [ ] Critères de contact approuvés (qui, quand, par quel canal).

Tant que ces points ne sont pas validés : utiliser uniquement les données démo, ne pas importer de données réelles,
ne contacter personne.
