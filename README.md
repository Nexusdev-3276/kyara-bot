# kyara-bot

Bot Node.js pour ouvrir les packs gratuits sur kyara.games.

## Installation sur Android (Termux)

```sh
pkg update && pkg upgrade -y
pkg install nodejs git
git clone https://github.com/Nexusdev-3276/kyara-bot.git
cd kyara-bot
npm install
```

## Lancement

```sh
KYARA_TOKEN=ton_token ONCE=1 node kyara-bot.mjs
```

Pour le 24/7, utilise tmux et termux-wake-lock (voir README complet).

## Interface sur PC (Windows) — recommandé pour les mini-jeux

Double-clique **`kyara-farm.bat`** : il installe les dépendances si besoin, lance le
serveur local et ouvre `http://127.0.0.1:8787` dans le navigateur.

En ligne de commande :

```sh
npm install
npm run ui          # = node ui/server.mjs --open
```

L'interface permet de :

- démarrer / arrêter la boucle multi-comptes (cycle réglable, 30 min par défaut) ;
- les mini-jeux choisis s'appliquent à la passe suivante et sont écrits dans le journal ;
- lancer une passe immédiate, sur tous les comptes ou sur un seul ;
- suivre en direct les tickets, la main du jour (étoiles + points), les boosters
  et cartes ouvertes, le chakra et le prochain pack gratuit ;
- lire le journal en direct (couleurs : main du jour, arcade, erreurs) ;
- choisir les **mini-jeux farmés** : packs gratuits (toujours actif), main du jour
  et arcade, chacun activable séparément. Le raid du jour est listé mais pas encore
  automatisable : le site simule le combat côté navigateur (room temps réel), donc
  il n'y a pas de requête HTTP à rejouer comme pour la main du jour ;
- ajouter, modifier ou supprimer les comptes (écrits dans `accounts.json`).

Tout reste en local : le serveur écoute uniquement sur `127.0.0.1` et les tokens
ne sont jamais renvoyés au navigateur (le champ « token » vide conserve le token
existant).



## Plusieurs comptes (3 comptes, toutes les 30 min)

1. Cree `accounts.json` (deja ignore par git) :

```json
{
  "accounts": [
    { "label": "compte-1", "token": "TOKEN_1", "device": "uuid-stable-1" },
    { "label": "compte-2", "token": "TOKEN_2", "device": "uuid-stable-2" },
    { "label": "compte-3", "token": "TOKEN_3", "device": "uuid-stable-3" }
  ]
}
```

Le `device` est optionnel : s'il manque, il est genere une fois puis ecrit dans le fichier.

2. Lance la boucle :

```sh
node run-accounts.mjs            # 1er passage immediat, puis toutes les 30 min
node run-accounts.mjs --once     # une seule passe sur les 3 comptes
CYCLE_MINUTES=15 node run-accounts.mjs
```

Chaque compte ouvre ses packs gratuits (jour + stock + dons) et reclame ses quetes,
puis le script attend la fin du cycle de 30 min.

### 24/7 sur Termux

```sh
tmux new -s kyara
node run-accounts.mjs
# Ctrl+B puis D pour detacher ; tmux attach -t kyara pour revenir
```

## Main du jour (mini-jeu) automatique

`/jouer/main-du-jour` est un jeu de combinaisons : 8 cartes en main, 4 poses de
5 cartes, 3 defausses, avec un paquet de 48 cartes fourni par l’API. Le serveur
rejoue le journal d’actions renvoye (`{actions:[{t:"p",ids:[...]},{t:"d",ids:[...]}]}`)
et attribue les etoiles (2 tickets par etoile, plafond 60 tickets/jour).

Le bot refait la meme partie en local avec les vraies regles (series, rarete,
genre, `pow`, baremes des combinaisons), choisit la meilleure pose et utilise ses
defausses quand cela augmente le score. Il envoie ensuite le journal complet.

Exemple de log :

```
Main du jour: 1513 pts, 3 etoile(s), +16 ticket(s)
Arcade: boosters-5 (-30 tickets, 5 booster(s)) | tickets 41 -> 11 | jour 16/60
```

Le jeu etant journalier, les passages suivants affichent `Main du jour: deja jouee`.
Desactivation : `DAILY=false node run-accounts.mjs`.

## Arcade : tickets -> boosters gratuits

Les mini-jeux de `/jouer` (main du jour, kyara-21, memoire, quiz) tournent sur le
serveur temps reel du site (Colyseus) : ils ne peuvent pas etre rejoues en HTTP simple.
En revanche les tickets gagnes par ces jeux (et deja presents sur les comptes)
s'echangent dans la boutique de l'arcade contre des boosters et des packs.

A chaque passage, le bot :

1. lit `/api/play/arcade` (solde de tickets, lots restants du jour / de la semaine) ;
2. achete dans cet ordre, tant que le solde le permet :
   - `boosters-5` : 5 boosters pour 30 tickets (2x par jour) ;
   - `dores-3` : 3 packs dores pour 60 tickets (1x par semaine) ;
   - `legendaire` : le pack « Lot de la salle » pour 200 tickets (1x par semaine) ;
   - `sceau-mythique` : le pack sceau mythique pour 1000 tickets (1x par mois) ;
3. n'achete jamais de titre ni de cadre (cosmetique) et ne depense aucun chakra.

Pour desactiver ces achats : `ARCADE=false node run-accounts.mjs`.
