# WebFest online

Run `node online-server.mjs` with Node.js 24 or later and open `http://localhost:4174`. The online server includes the solo game and needs no separate client process.

1. Open **Multiplayer & scores** and choose **Create lobby**.
2. Share the six-character code or choose **Copy invite link**. Open the link in a second browser tab, or enter the code under **Multiplayer & scores**.
3. Each player chooses **Ready**. The host selects the song, instrument, and difficulty, then chooses **Start song**. The round uses the same chart for all players. Finished scores appear in the lobby.

During a multiplayer round, your highway is on the left. The faded highway on the right shows a teammate. In larger lobbies, use the selector above it to switch teammates. The right-hand highway runs about half a second behind so remote note judgments have time to arrive.

To play across devices, run the server on a host everyone can reach. Set `WEBFEST_BIND` to the listening address and `WEBFEST_ORIGIN` to the exact URL players will open. For a LAN setup, use `0.0.0.0` and a URL such as `http://192.168.1.10:4174`. For internet play, use a public HTTPS hostname and forward requests to the Node server behind a TLS reverse proxy. The invite uses the page's current origin.

## Google sign-in

Create a Google OAuth **Web application** client and register the exact redirect URL `<WEBFEST_ORIGIN>/auth/google/callback` (for example, `http://localhost:4174/auth/google/callback`). Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the server environment before starting it. Guest play also works without those values. [Google OpenID Connect server flow](https://developers.google.com/identity/openid-connect/openid-connect)

Signed-in players can see their latest 20 completed runs with scores, accuracy, and best streaks. SQLite stores results per Google account. `WEBFEST_DATABASE` can override the default `.webfest-scores.sqlite` in the server user's home directory. Lobbies and sign-in sessions live in server memory for up to two hours. Play scores come from each browser and are suitable for personal tracking and casual lobbies.
