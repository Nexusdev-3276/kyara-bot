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
