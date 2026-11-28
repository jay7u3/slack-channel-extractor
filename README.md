# Slack Channel Extractor — Extension Google Chrome

Extension Google Chrome (Manifest V3) permettant d'extraire **tous les messages d'un canal Slack** (canaux publics, privés ou messages directs auxquels vous avez accès) au format **CSV** ou **JSON**.

## Fonctionnalités

- **Détection automatique du canal actif** sur `https://app.slack.com/client/...` (workspace, nom et ID du canal, session active).
- **Export CSV (RFC 4180)** avec BOM UTF-8 (compatible Microsoft Excel / LibreOffice / Google Sheets) et choix du séparateur : virgule (`,`) ou point-virgule (`;` pour Excel FR).
- **Export JSON structuré** incluant les métadonnées du canal, les options utilisées et tous les champs des messages (réactions, pièces jointes, permaliens, fils de discussion).
- **Inclusion des fils de discussion (threads)** : récupère toutes les réponses paginées des messages comportant des réponses.
- **Résolution des utilisateurs** : remplace les identifiants Slack (`U0123...`) par les noms d'affichage, emails et `@mentions` lisibles.
- **Filtrage par plage de dates** (`Du` / `Au`) et limite optionnelle du nombre de messages.
- **Gestion du rate-limiting Slack** : pagination automatique, respect de `Retry-After` (HTTP 429) et reprise sur erreurs transitoires.
- **Exécution en arrière-plan** avec suivi de progression en temps réel, bouton **Annuler** et **re-téléchargement instantané** en CSV ou JSON sans relancer l'extraction.
- **Mode secours (Scroll DOM)** : si l'API n'est pas accessible dans votre environnement, l'extension peut faire défiler le canal dans le navigateur pour collecter les messages affichés.

## Installation dans Google Chrome

Aucune étape de compilation (`npm install` / build) n'est nécessaire : l'extension est directement prête à être chargée.

1. Ouvrez Google Chrome et accédez à `chrome://extensions/`.
2. Activez le **Mode développeur** (interrupteur en haut à droite).
3. Cliquez sur **Charger l'extension non empaquetée** (*Load unpacked*).
4. Sélectionnez ce dossier (`slack_channel_extractor`).
5. Épinglez l'icône **Slack Channel Extractor** dans la barre d'outils Chrome.

## Utilisation

1. Ouvrez Slack Web dans Chrome (`https://app.slack.com`) et naviguez vers le canal à exporter.
2. Cliquez sur l'icône **Slack Channel Extractor**.
3. Vérifiez que le canal est détecté (`#nom-du-canal`).
4. Choisissez le format (**CSV** ou **JSON**) ainsi que vos options (threads, résolution des utilisateurs, dates).
5. Cliquez sur **Extraire et télécharger**.
6. Une fois l'extraction terminée, le fichier est téléchargé automatiquement ; vous pouvez également télécharger immédiatement l'autre format depuis le bandeau de confirmation.

## Colonnes exportées (CSV & JSON)

| Champ | Description |
|---|---|
| `ts` | Horodatage brut Slack (identifiant unique du message) |
| `date_iso` | Date au format ISO-8601 UTC |
| `date_local` | Date et heure locale lisible (`YYYY-MM-DD HH:mm:ss`) |
| `user_id` | Identifiant Slack de l'auteur ou du bot |
| `user_name` | Nom affiché résolu |
| `user_email` | Email du profil Slack (si disponible) |
| `text` | Contenu du message (mentions et liens formatés) |
| `is_thread_reply` | `true` si le message est une réponse de fil de discussion |
| `thread_ts` | `ts` du message parent si le message appartient à un fil |
| `reply_count` | Nombre de réponses dans le fil |
| `subtype` | Sous-type éventuel (`channel_join`, `bot_message`, etc.) |
| `reactions` | Réactions (résumé en CSV, tableau détaillé en JSON) |
| `files` | Fichiers joints (résumé en CSV, tableau détaillé en JSON) |
| `edited` | Indique si le message a été modifié |
| `permalink` | Lien direct vers le message dans Slack |

## Permissions utilisées

- `activeTab` & `scripting` : détecter le canal ouvert sur `app.slack.com` et injecter le script si l'onglet était déjà ouvert.
- `host_permissions` (`https://*.slack.com/*`) : communiquer avec l'API Web de votre workspace Slack en utilisant votre session existante.
- `downloads` : enregistrer le fichier `.csv` ou `.json` dans votre dossier Téléchargements.
- `storage` : mémoriser vos préférences d'export (format, séparateur CSV, options) — aucun token manuel n'est stocké de façon persistante.

## Tests unitaires

Le projet inclut des tests unitaires (Node.js ≥ 18, sans dépendance externe) :

```bash
npm test
```

## Dépannage

- **« Token de session Slack introuvable »** : rechargez l'onglet `app.slack.com`, ou saisissez un token Slack (`xoxp-` / `xoxb-`) dans **Options avancées**, ou basculez la méthode d'extraction sur **Scroll DOM (mode secours)**.
- **Caractères accentués mal affichés dans Excel (Windows)** : choisissez le séparateur **Point-virgule (`;`) — Excel FR** ; le fichier inclut automatiquement un BOM UTF-8.
