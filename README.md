# Know Thy Teammate

A live icebreaker game. A host loads teammate profiles, players join a room on their phones, and the group races to answer questions about each person — then spots the lie in a two-truths-and-a-lie round.

Rooms live in memory on the server. Teammate profiles can be typed in by the host, imported from JSON, or collected ahead of time through a submission form backed by MongoDB.

## How a game works

1. The host opens `/host.html`, creates a room, and gets a 4-character code plus a QR code.
2. Players open the join page (or scan the QR code), enter the code and their name, and wait in the lobby. A room holds up to 15 players.
3. The host adds teammates: name, photo, details, truths, a lie, and optional wrong occupations.
4. The host starts the game and rolls the dice to pick a teammate who has not been played yet.
5. Players answer multiple-choice questions about that person (years on the team, department, hometown, occupation, year joined). Blank fields are skipped.
6. Players then pick which statement is the lie.
7. Scores update, the host rolls again, and the game ends when every teammate has been played.

Quiz answers are worth 10 points, plus up to 5 extra points for answering quickly when the timer is on. Spotting the lie is worth 20 points. The default timer is 15 seconds.

If a player drops mid-game, they can rejoin with the same name within 60 seconds and keep their score. If the host disconnects, the room stays up for 30 seconds so the host can reconnect.

## Pages

| URL | Who | What it does |
| --- | --- | --- |
| `/` | Players | Join a room and play |
| `/host.html` | Host | Create a room, manage teammates, run the game |
| `/collect.html` | Teammates | Submit a profile before the event |
| `/admin-collection.html` | Admin | Review, approve, and export submissions |

## Run it locally

Requires Node.js.

```bash
npm install
cp .env.example .env
npm start
```

Then open:

- Host: http://localhost:3000/host.html
- Players: http://localhost:3000

The game itself does not need a database. MongoDB is only required for the collection portal (`/collect.html` and `/admin-collection.html`).

## Environment

Copy `.env.example` to `.env` and set:

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | Server port. Defaults to `3000`. |
| `PUBLIC_URL` | No | Public base URL used in join links and QR codes. Defaults to `http://localhost:PORT`. |
| `MONGODB_URI` | For the collection portal | MongoDB connection string. |
| `ADMIN_TOKEN` | For the admin portal | Secret sent as `x-admin-token` (or `?token=`) on admin API calls. |

`GET /api/health/db` reports whether MongoDB is configured and connected.

## Teammate JSON

The host can import a JSON array, and the admin export (`GET /api/collect/export`) produces the same shape from approved submissions:

```json
[
  {
    "name": "Alex Rivera",
    "photo": null,
    "details": {
      "yearsOnTeam": "3",
      "department": "Engineering",
      "hometown": "Austin",
      "occupation": "Software Engineer",
      "joinedYear": "2023"
    },
    "truths": [
      "I once lived on a houseboat.",
      "I can solve a Rubik's cube in under two minutes."
    ],
    "lie": "I have never been on an airplane.",
    "occupationAlts": ["Designer", "Product Manager", "Data Analyst"]
  }
]
```

`photo` is a base64 data URL or `null`. `occupationAlts` is up to three wrong answers used for the occupation question. If fewer than three are provided, the game fills the rest from other teammates and a built-in pool.

## Collection portal

1. Teammates submit profiles at `/collect.html`. Each submission needs a name, at least one truth, and a lie. New submissions start as `pending`.
2. An admin opens `/admin-collection.html`, enters `ADMIN_TOKEN`, and approves or rejects each one. They can also edit occupation alternatives.
3. Export downloads approved profiles as `members.json`, ready to import on the host page.

Admin routes return `401` without a matching token and `503` when MongoDB is missing or not connected.

## Deploy

The repo includes a `railway.toml` that starts the app with `node server.js`. On Railway, set `MONGODB_URI`, `ADMIN_TOKEN`, and `PUBLIC_URL` (the public app URL) in the service variables. Railway sets `PORT` automatically.
