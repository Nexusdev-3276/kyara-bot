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

1. Crée `accounts.json` (déjà ignoré par git) :

```json
{
  "accounts": [
    { "label": "compte-1", "token": "TOKEN_1", "device": "uuid-stable-1" },
    { "label": "compte-2", "token": "TOKEN_2", "device": "uuid-stable-2" },
    { "label": "compte-3", "token": "TOKEN_3", "device": "uuid-stable-3" }
  ]
}
```

Le `device` est optionnel : s'il manque, il est généré une fois puis écrit dans le fichier.

2. Lance la boucle :

```sh
node run-accounts.mjs            # 1er passage immédiat, puis toutes les 30 min
node run-accounts.mjs --once     # une seule passe sur les 3 comptes
CYCLE_MINUTES=15 node run-accounts.mjs
```

Chaque compte ouvre ses packs gratuits (jour + stock + dons) et réclame ses quêtes,
puis le script attend la fin du cycle de 30 min.

### 24/7 sur Termux

```sh
tmux new -s kyara
node run-accounts.mjs
# Ctrl+B puis D pour détacher ; tmux attach -t kyara pour revenir
```
