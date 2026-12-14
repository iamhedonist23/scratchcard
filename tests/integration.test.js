const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const root = path.join(__dirname, "..");
const adminPassword = "lan-test-admin-password";

async function unusedPort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function cookieFrom(response) {
  const value = response.headers.get("set-cookie");
  assert.ok(value, "login should return a session cookie");
  return value.split(";")[0];
}

async function request(base, route, { method = "GET", cookie, body } = {}) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  return { response, data };
}

test("Secret Santa draws stay private and draft shuffles publish safely", { timeout: 120000 }, async (t) => {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "secret-santa-test-"));
  const dataDirectory = path.join(temporaryDirectory, "data");
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [path.join(root, "server.js")], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDirectory,
      DATABASE_URL: "",
      ADMIN_PASSWORD: adminPassword
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverOutput = "";
  server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
  server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

  t.after(async () => {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Server exited during startup:\n${serverOutput}`);
    try {
      const response = await fetch(`${base}/`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, `Server did not start:\n${serverOutput}`);

  const adminLogin = await request(base, "/api/admin/login", { method: "POST", body: { password: adminPassword } });
  assert.equal(adminLogin.response.status, 200);
  const masterCookie = cookieFrom(adminLogin.response);
  assert.equal(adminLogin.data.isMaster, true);
  const createFirstTeam = await request(base, "/api/admin/teams", {
    method: "POST", cookie: masterCookie, body: { name: "First Team", password: "first-team-admin-password" }
  });
  assert.equal(createFirstTeam.response.status, 201);
  const firstTeam = (await request(base, "/api/teams")).data.teams[0];
  const createSecondTeam = await request(base, "/api/admin/teams", {
    method: "POST", cookie: masterCookie, body: { name: "Second Team", password: "second-team-admin-password" }
  });
  assert.equal(createSecondTeam.response.status, 201);
  const teamList = await request(base, "/api/admin/teams", { cookie: masterCookie });
  assert.equal(teamList.data.teams.length, 2);
  const secondTeam = (await request(base, "/api/teams")).data.teams.find((team) => team.name === "Second Team");
  const firstTeamLogin = await request(base, "/api/admin/team-login", {
    method: "POST", body: { teamId: firstTeam.id, password: "first-team-admin-password" }
  });
  assert.equal(firstTeamLogin.response.status, 200);
  const adminCookie = cookieFrom(firstTeamLogin.response);
  const secondTeamLogin = await request(base, "/api/admin/team-login", {
    method: "POST", body: { teamId: secondTeam.id, password: "second-team-admin-password" }
  });
  assert.equal(secondTeamLogin.response.status, 200);
  const secondTeamCookie = cookieFrom(secondTeamLogin.response);
  const secondTeamGuest = await request(base, "/api/admin/participants", {
    method: "POST", cookie: secondTeamCookie, body: { name: "Other Team Guest" }
  });
  assert.equal(secondTeamGuest.response.status, 201);
  const authenticatedAdminSession = await request(base, "/api/admin/session", { cookie: adminCookie });
  assert.equal(authenticatedAdminSession.data.authenticated, true);
  assert.equal(authenticatedAdminSession.data.isMaster, false);
  assert.equal(authenticatedAdminSession.data.teamId, firstTeam.id);
  const teamAdminCannotManageTeams = await request(base, "/api/admin/teams", { cookie: adminCookie });
  assert.equal(teamAdminCannotManageTeams.response.status, 403);
  const isolatedState = await request(base, "/api/admin/state", { cookie: adminCookie });
  assert.equal(isolatedState.data.total, 0, "another team's guest list is not visible");
  const crossTeamGuestLogin = await request(base, "/api/participant/login", {
    method: "POST",
    body: {
      teamId: firstTeam.id,
      name: "Other Team Guest",
      code: (await request(base, "/api/admin/state", { cookie: secondTeamCookie })).data.participants[0].accessCode
    }
  });
  assert.equal(crossTeamGuestLogin.response.status, 401, "a participant cannot sign in through a different team");

  const unauthenticated = await request(base, "/api/participant/card");
  assert.equal(unauthenticated.response.status, 401);
  const unauthenticatedAdminSession = await request(base, "/api/admin/session");
  assert.equal(unauthenticatedAdminSession.response.status, 200);
  assert.equal(unauthenticatedAdminSession.data.authenticated, false);
  const adminOnly = await request(base, "/api/admin/state");
  assert.equal(adminOnly.response.status, 401);
  const assignmentsDenied = await request(base, "/api/admin/assignments");
  assert.equal(assignmentsDenied.response.status, 401);

  async function revealForGuests(guests) {
    await Promise.all(guests.map(async (guest) => {
      const card = await request(base, "/api/participant/card?participantId=somebody-else", { cookie: guest.cookie });
      assert.equal(card.response.status, 200, `${JSON.stringify(card.data)}\n${serverOutput}`);
      assert.equal(card.data.name, guest.name, "changing a URL parameter cannot change card identity");
      assert.equal(card.data.recipientName, null, "recipient is withheld until the scratch is completed");
      assert.equal("assignments" in card.data, false);
    }));
    await Promise.all(guests.map(async (guest) => {
      const scratched = await request(base, "/api/participant/scratch", {
        method: "POST", cookie: guest.cookie, body: {}
      });
      assert.equal(scratched.response.status, 200);
      assert.equal("recipientName" in scratched.data, false);
    }));
    const reveals = await Promise.all(guests.map(async (guest) => {
      const result = await request(base, "/api/participant/reveal", {
        method: "POST", cookie: guest.cookie, body: {}
      });
      assert.equal(result.response.status, 200, JSON.stringify(result.data));
      assert.equal("assignments" in result.data, false);
      return { guest, recipient: result.data.recipientName };
    }));
    assert.equal(new Set(reveals.map((entry) => entry.recipient)).size, guests.length);
    for (const entry of reveals) assert.notEqual(entry.guest.name, entry.recipient);
    return reveals;
  }

  for (const size of [5, 10, 20, 50, 100]) {
    if (size !== 5) {
      const reset = await request(base, "/api/admin/reset", {
        method: "POST", cookie: adminCookie, body: { confirmation: "RESET EVENT" }
      });
      assert.equal(reset.response.status, 200);
    }

    const names = Array.from({ length: size }, (_, index) => `Holiday Guest ${index + 1}`);
    const added = await request(base, "/api/admin/participants", {
      method: "POST", cookie: adminCookie, body: { names }
    });
    assert.equal(added.response.status, 201);

    const duplicate = await request(base, "/api/admin/participants", {
      method: "POST", cookie: adminCookie, body: { name: names[0].toLowerCase() }
    });
    assert.equal(duplicate.response.status, 409);

    const firstShuffle = await request(base, "/api/admin/shuffle", {
      method: "POST", cookie: adminCookie, body: {}
    });
    assert.equal(firstShuffle.response.status, 201, `draft shuffle should succeed for ${size} guests`);
    const secondShuffle = await request(base, "/api/admin/shuffle", {
      method: "POST", cookie: adminCookie, body: {}
    });
    assert.equal(secondShuffle.response.status, 201, "admins can repeatedly shuffle a private draft");
    let beforePublish = await request(base, "/api/admin/state", { cookie: adminCookie });
    assert.equal(beforePublish.data.drawGenerated, false);
    assert.equal(beforePublish.data.draftReady, true);
    assert.equal("draftAssignments" in beforePublish.data, false);
    if (size === 5) {
      names[0] = "Updated Holiday Guest 1";
      const editWhileDraftExists = await request(base, `/api/admin/participants/${beforePublish.data.participants[0].id}`, {
        method: "PATCH", cookie: adminCookie, body: { name: names[0] }
      });
      assert.equal(editWhileDraftExists.response.status, 200);
      beforePublish = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(beforePublish.data.draftReady, false, "editing participants invalidates a stale draft");
      const refreshedShuffle = await request(base, "/api/admin/shuffle", {
        method: "POST", cookie: adminCookie, body: {}
      });
      assert.equal(refreshedShuffle.response.status, 201);
      beforePublish = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(beforePublish.data.draftReady, true);
    }
    const publishWithoutConfirmation = await request(base, "/api/admin/finalize-draw", {
      method: "POST", cookie: adminCookie, body: {}
    });
    assert.equal(publishWithoutConfirmation.response.status, 400);
    const scheduledActivation = size === 5 ? new Date(Date.now() + 3000).toISOString() : null;
    const publish = await request(base, "/api/admin/finalize-draw", {
      method: "POST",
      cookie: adminCookie,
      body: { confirmation: "PUBLISH DRAW", activationAt: scheduledActivation }
    });
    assert.equal(publish.response.status, 201, "a confirmed draft can be published");

    const adminState = await request(base, "/api/admin/state", { cookie: adminCookie });
    assert.equal(adminState.data.total, size);
    assert.equal(adminState.data.drawGenerated, true);
    assert.equal(adminState.data.draftReady, false);
    assert.equal(adminState.data.status, size === 5 ? "Scheduled" : "Active");
    if (size === 5) assert.equal(adminState.data.activationAt, scheduledActivation);
    assert.equal("assignments" in adminState.data, false, "dashboard should not include assignment mapping");
    const assignmentList = await request(base, "/api/admin/assignments", { cookie: adminCookie });
    assert.equal(assignmentList.response.status, 404, "admin assignment endpoint is not exposed");

    const guestLogins = await Promise.all(names.map(async (name, index) => {
      const login = await request(base, "/api/participant/login", {
        method: "POST", body: { teamId: firstTeam.id, name, code: adminState.data.participants[index].accessCode }
      });
      assert.equal(login.response.status, 200);
      return { name, cookie: cookieFrom(login.response) };
    }));
    if (size === 5) {
      const waitingCard = await request(base, "/api/participant/card", { cookie: guestLogins[0].cookie });
      assert.equal(waitingCard.response.status, 200);
      assert.equal(waitingCard.data.status, "scheduled");
      assert.equal(waitingCard.data.activationAt, scheduledActivation);
      assert.equal("recipientName" in waitingCard.data, false);
      const blockedScratch = await request(base, "/api/participant/scratch", {
        method: "POST", cookie: guestLogins[0].cookie, body: {}
      });
      assert.equal(blockedScratch.response.status, 409, "server blocks scratching before the scheduled time");
      const blockedReveal = await request(base, "/api/participant/reveal", {
        method: "POST", cookie: guestLogins[0].cookie, body: {}
      });
      assert.equal(blockedReveal.response.status, 409, "server blocks revealing before the scheduled time");
      const revisedActivation = new Date(Date.now() + 1500).toISOString();
      const editSchedule = await request(base, "/api/admin/activation", {
        method: "POST", cookie: adminCookie, body: { activationAt: revisedActivation }
      });
      assert.equal(editSchedule.response.status, 200, "a future activation can be edited before it starts");
      const invalidSchedule = await request(base, "/api/admin/activation", {
        method: "POST", cookie: adminCookie, body: { activationAt: new Date(Date.now() - 1000).toISOString() }
      });
      assert.equal(invalidSchedule.response.status, 400, "past activation times are rejected");
      await new Promise((resolve) => setTimeout(resolve, 1650));
      const activatedCard = await request(base, "/api/participant/card", { cookie: guestLogins[0].cookie });
      assert.equal(activatedCard.response.status, 200);
      assert.equal(activatedCard.data.status, "active", "scheduled activation is enforced using server time");
      const activatedState = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(activatedState.data.status, "Active");
      const lateEdit = await request(base, "/api/admin/activation", {
        method: "POST", cookie: adminCookie,
        body: { activationAt: new Date(Date.now() + 60_000).toISOString() }
      });
      assert.equal(lateEdit.response.status, 409, "activation cannot be moved after it starts");
    }
    const reveals = await revealForGuests(guestLogins);
    const recipients = reveals.map((entry) => entry.recipient);
    assert.equal(new Set(recipients).size, size, "every recipient is unique");

    if (size === 5) {
      const addAfterDraw = await request(base, "/api/admin/participants", {
        method: "POST", cookie: adminCookie, body: { name: "Late Guest" }
      });
      assert.equal(addAfterDraw.response.status, 201, "admins can add guests after a draw");
      let changedState = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(changedState.data.total, 6);
      assert.equal(changedState.data.drawGenerated, false, "adding a guest invalidates the active draw");
      assert.equal(changedState.data.draftReady, false);
      assert.equal(changedState.data.revealedCount, 0);
      const oldGuestSession = await request(base, "/api/participant/card", { cookie: guestLogins[0].cookie });
      assert.equal(oldGuestSession.response.status, 401, "roster changes invalidate participant sessions");

      const shuffleChangedRoster = await request(base, "/api/admin/shuffle", {
        method: "POST", cookie: adminCookie, body: {}
      });
      assert.equal(shuffleChangedRoster.response.status, 201);
      const publishChangedRoster = await request(base, "/api/admin/finalize-draw", {
        method: "POST", cookie: adminCookie, body: { confirmation: "PUBLISH DRAW" }
      });
      assert.equal(publishChangedRoster.response.status, 201);
      changedState = await request(base, "/api/admin/state", { cookie: adminCookie });
      const existingGuest = changedState.data.participants.find((participant) => participant.name === names[0]);
      const freshLogin = await request(base, "/api/participant/login", {
        method: "POST", body: { teamId: firstTeam.id, name: existingGuest.name, code: existingGuest.accessCode }
      });
      assert.equal(freshLogin.response.status, 200);
      const deleteAfterDraw = await request(base, `/api/admin/participants/${changedState.data.participants.find((participant) => participant.name === "Late Guest").id}`, {
        method: "DELETE", cookie: adminCookie
      });
      assert.equal(deleteAfterDraw.response.status, 200, "admins can remove guests after a draw");
      changedState = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(changedState.data.total, 5);
      assert.equal(changedState.data.drawGenerated, false, "deleting a guest invalidates the active draw");
      const invalidatedSession = await request(base, "/api/participant/card", { cookie: cookieFrom(freshLogin.response) });
      assert.equal(invalidatedSession.response.status, 401);
    }

    if (size === 100) {
      const refreshed = await Promise.all(guestLogins.map(async (guest) => {
        const card = await request(base, "/api/participant/card", { cookie: guest.cookie });
        assert.equal(card.data.revealed, true);
        assert.equal(card.data.recipientName, reveals.find((entry) => entry.guest.name === guest.name).recipient);
        return card.data.recipientName;
      }));
      assert.equal(new Set(refreshed).size, size, "refresh preserves the original unique assignments");

      const finalState = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(finalState.data.openedCount, size);
      assert.equal(finalState.data.scratchedCount, size);
      assert.equal(finalState.data.revealedCount, size);

      const shuffleAfterReveals = await request(base, "/api/admin/shuffle", {
        method: "POST", cookie: adminCookie, body: {}
      });
      assert.equal(shuffleAfterReveals.response.status, 201);
      const secondShuffleAfterReveals = await request(base, "/api/admin/shuffle", {
        method: "POST", cookie: adminCookie, body: {}
      });
      assert.equal(secondShuffleAfterReveals.response.status, 201);
      const activeDrawState = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(activeDrawState.data.drawGenerated, true);
      assert.equal(activeDrawState.data.draftReady, true);
      assert.equal(activeDrawState.data.revealedCount, size, "shuffling a draft does not disrupt the active draw");
      const oldDrawCard = await request(base, "/api/participant/card", { cookie: guestLogins[0].cookie });
      assert.equal(oldDrawCard.data.recipientName, reveals.find((entry) => entry.guest.name === guestLogins[0].name).recipient);
      const publishReplacement = await request(base, "/api/admin/finalize-draw", {
        method: "POST", cookie: adminCookie, body: { confirmation: "PUBLISH DRAW" }
      });
      assert.equal(publishReplacement.response.status, 201);
      const resetProgress = await request(base, "/api/admin/state", { cookie: adminCookie });
      assert.equal(resetProgress.data.openedCount, 0);
      assert.equal(resetProgress.data.scratchedCount, 0);
      assert.equal(resetProgress.data.revealedCount, 0);
      const cardsAfterPublish = await Promise.all(guestLogins.map(async (guest) => {
        const card = await request(base, "/api/participant/card", { cookie: guest.cookie });
        assert.equal(card.response.status, 200);
        assert.equal(card.data.revealed, false);
        assert.equal(card.data.recipientName, null, "publishing a replacement draw requires a new scratch");
        return guest;
      }));
      const postPublishReveals = await revealForGuests(cardsAfterPublish);
      assert.equal(new Set(postPublishReveals.map((entry) => entry.recipient)).size, size);

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const invalid = await request(base, "/api/participant/login", {
          method: "POST", body: { teamId: firstTeam.id, name: "not a guest", code: "BADCODE1" }
        });
        assert.equal(invalid.response.status, 401);
      }
      const throttled = await request(base, "/api/participant/login", {
        method: "POST", body: { teamId: firstTeam.id, name: "not a guest", code: "BADCODE1" }
      });
      assert.equal(throttled.response.status, 429, "PIN attempts are rate limited");
    }
  }

  const persisted = JSON.parse(await fs.readFile(path.join(dataDirectory, "event.json"), "utf8"));
  assert.equal(Object.keys(persisted.teams.find((team) => team.id === firstTeam.id).assignments).length, 100);
  const storedState = await request(base, "/api/admin/state", { cookie: adminCookie });
  assert.equal(storedState.data.openedCount, 100);
  assert.equal(storedState.data.scratchedCount, 100);
  assert.equal(storedState.data.revealedCount, 100);
  const logout = await request(base, "/api/logout", { method: "POST", cookie: adminCookie });
  assert.equal(logout.response.status, 200);
  assert.match(logout.response.headers.get("set-cookie"), /santa_admin=/);
  assert.match(logout.response.headers.get("set-cookie"), /santa_participant=/);
  const adminAfterLogout = await request(base, "/api/admin/session", { cookie: adminCookie });
  assert.equal(adminAfterLogout.data.authenticated, false);
});
