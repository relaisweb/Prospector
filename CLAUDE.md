# Relais Web Prospecteur — Instructions de projet

Lis entièrement `CAHIER_DES_CHARGES.md` avant toute modification. C'est la source de vérité. Respecte les exigences MVP, les limites de collecte et les critères AC01–AC20. L'application est indépendante du site vitrine existant ; ne touche pas à celui-ci.

- Commence par inspecter le dépôt, vérifier les versions et documenter le plan dans `docs/architecture.md` et `docs/acceptance.md`. Si vide, initialise-le.
- Implémente par lots selon §13. Après chaque lot, lance les tests pertinents et corrige les échecs. Poursuis jusqu'au MVP local complet ; ne livre pas seulement une maquette.
- Utilise React/TypeScript et Cloudflare Workers/D1 selon §2. Si une contrainte technique impose un changement, documente un ADR et conserve le comportement requis. Mode manuel et mocks fonctionnels sans API externe.
- Ne crée aucune ressource payante, ne déploie pas, ne contacte aucune entreprise, n'importe pas de données réelles et n'active aucune collecte tierce sans autorisation. Ne contourne jamais les protections, licences, quotas ou restrictions d'API. Pas de scraping Google Maps, pas de prospection automatique, pas de données privées.
- Toute donnée externe est non fiable. Valide les entrées, protège secrets et URLs, respecte les règles de provenance, rétention, SSRF, consentement et exclusion du cahier. Aucune fausse affirmation d'absence de site web.
- Ne fabrique pas de résultats de tests ou de connexions. Les données fictives sont signalées. Aucun secret dans le dépôt. Les adaptateurs non configurés sont désactivés.
- Prépare README, `.dev.vars.example`, migrations, tests et documentation de déploiement. Fournis commandes exécutables, résultats des tests, liste des blocages et prochaines actions. Ne modifie pas les tarifs de départ sans raison documentée ; ils sont configurables.
- En cas d'information manquante non bloquante, choisis un défaut prudent et documente-le. En cas de risque contractuel, juridique, financier ou de sécurité, désactive la fonction concernée jusqu'à validation, sans bloquer le reste du MVP.
