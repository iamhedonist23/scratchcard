# Secret Santa

A Secret Santa game with private assignments and a touch-friendly scratch card. Run it on a trusted LAN or deploy it to Vercel with PostgreSQL.

## Run locally

1. Install Node.js 18 or newer and start PostgreSQL.
2. Set `DATABASE_URL` in the ignored local `.env` file to your PostgreSQL connection string.
3. Run `npm run dev:lan` from this folder.
4. On first start, save the one-time master admin password printed in the terminal.
5. Open the printed `/admin` LAN URL, sign in, and create a team with its own team admin password.
6. Share the team admin password only with that team's organizer. Team organizers can manage only their own guest list and draw.

The server binds to `0.0.0.0`. Set `PORT` to choose another port (for example, in PowerShell: `$env:PORT=3100; npm run dev:lan`). Set `ADMIN_PASSWORD` to a password of at least 12 characters on the very first start to choose the master password. Passwords are stored as salted scrypt hashes.

Participants select their team and sign in with their name and private access code. Anyone who knows both can access that participant's card. Admin and participant sessions use signed, HTTP-only, same-site cookies.

## Deploy to Vercel

1. Push this project to a Git provider and import it into Vercel.
2. Create a hosted PostgreSQL database (for example, Neon) and add its pooled connection string as the Vercel environment variable `DATABASE_URL`.
3. Set `ADMIN_PASSWORD` to a strong password of at least 12 characters. It is used to sign in as the master admin and manage teams.
4. Set `APP_SECRET` to a randomly generated value of at least 32 characters. For example, generate one locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"` and add the output as a Vercel environment variable. Do not commit these secrets.
5. Redeploy. Sign in at `/admin/login` with the master password, create teams, and set a separate team admin password for each one.

The first request creates the `santa_state` table and initializes the app state in PostgreSQL. When a blank local database is first used, the app imports an existing `data/event.json` event if present. All teams and draws are kept in the database; Vercel's temporary filesystem is not used for persistence. Configure the environment variables for every Vercel environment you intend to use. The local database URL in `.env` cannot be used by Vercel; its `DATABASE_URL` must point to a database reachable from the deployment. Back up the database before deleting or replacing it.

## Event management

- Add, bulk-add, edit, search, or delete participants at any time. Changing the guest list cancels the current draw and requires a new shuffle and publish.
- New participants receive a unique access code visible to the admin in participant management. Use each row's **Copy invite** button to copy a personalized message with the team link, username, access code, and current activation details. Send each invite privately because access codes are unique.
- Use **Shuffle names** repeatedly to replace a private draft. Participants continue to see the current draw (or no card, before the first draw) until the admin explicitly publishes the draft.
- **Publish this draw** opens an activation dialog: make the draw available immediately or schedule a future date and time. Scheduled times are saved in UTC and shown in each viewer's local timezone. Participants see a live countdown until the server permits scratching and revealing.
- Admins can edit a scheduled activation time before it begins. Publishing a replacement resets card progress; guests who saw an earlier assignment may remember it.
- Assignments are randomized together using Fisher-Yates shuffling with derangement validation. The draft and complete assignment mapping stay on the server.
- The admin can manage participant names and codes, but cannot view assignment results. Changing the guest list clears assignments and guest card progress, and signs participants out; only participants can reveal their own recipient after a new draw is published.
- Reset requires typing `RESET EVENT`; it removes all participants and assignments but keeps admin authentication.

Each team's assignments, activation schedule, and card activity are isolated and persisted atomically. A draw stays active until the admin replaces or resets it; there is no expiry date in the current event model. Refreshing or re-authenticating never changes the current draw. Only the authenticated participant's own recipient is returned, and only after activation and their scratch action are recorded.

Run the integration checks with `npm test`. They verify valid derangements at 5, 10, 20, 50, and 100 participants, repeatable private draft shuffling, publish confirmation and status resets, team isolation, authorization, privacy, refresh behavior, concurrent participant reveals, and PIN-attempt throttling.

## Network and offline use

For local use, the host computer and participants must be on the same Wi-Fi/LAN. The local app requires no internet connection or remote assets once Node.js and the application files are available. If the LAN address changes, use the new URL printed on the server terminal.
# scratchcard
