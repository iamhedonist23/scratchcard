const app = document.querySelector("#app");
const snowflakes = ["✦", "❄", "✧", "❅"];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  let result = {};
  try {
    result = await response.json();
  } catch {
    throw new Error("The server returned an unreadable response.");
  }
  if (!response.ok) throw new Error(result.error || "Something went wrong.");
  return result;
}

function setRoute(route) {
  history.pushState({}, "", route);
  render();
}

window.addEventListener("popstate", render);

function brand() {
  return `<a class="brand" href="/" data-route="/" aria-label="Secret Santa home">
    <span class="brand-icon" aria-hidden="true">🎄</span><span>merry<span class="brand-accent"> &amp; bright</span></span>
  </a>`;
}

function snowDecor() {
  return `<div class="snow-decor" aria-hidden="true">${snowflakes.map((flake, index) =>
    `<span class="snowflake snowflake-${index + 1}">${flake}</span>`).join("")}</div>`;
}

function setPage(content, type = "") {
  app.innerHTML = `<main class="page ${type}">${snowDecor()}${content}</main>`;
  app.querySelectorAll("[data-route]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      setRoute(link.dataset.route);
    });
  });
}

function showError(element, error) {
  element.textContent = error.message || String(error);
  element.hidden = false;
}

async function copyToClipboard(value) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const field = document.createElement("textarea");
  field.value = value;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("Could not copy the invite. Please copy the participant details manually.");
}

function welcomePage() {
  setPage(`<header class="topbar">${brand()}<span class="top-note"><span class="online-dot"></span> A little holiday magic</span></header>
    <section class="welcome-layout">
      <div class="welcome-copy">
        <p class="eyebrow"><span class="eyebrow-line"></span> THE MOST WONDERFUL SURPRISE</p>
        <h1>A little joy<br>is <em>on the way.</em></h1>
        <p class="welcome-description">The names are drawn. Your Christmas surprise is just a scratch away.</p>
        <div class="welcome-art" aria-hidden="true">
          <div class="art-glow"></div><span class="art-spark spark-one">✦</span><span class="art-spark spark-two">✧</span>
          <span class="art-tree">🎄</span><span class="art-gift gift-one">🎁</span><span class="art-gift gift-two">🎁</span>
          <span class="art-star">✦</span>
        </div>
        <p class="privacy-note"><span aria-hidden="true">🔒</span> Your surprise is just for you. Keep your access code private.</p>
      </div>
      <section class="login-card" aria-labelledby="welcome-title">
        <div class="card-sparkle" aria-hidden="true">✦</div>
        <p class="eyebrow">YOUR SECRET SANTA CARD</p>
        <h2 id="welcome-title">Ready for a surprise?</h2>
        <p class="form-intro">Enter your name and the access code your organizer gave you.</p>
        <form id="participant-login" class="form-stack">
          <label for="participant-team">Your team</label>
          <select id="participant-team" name="teamId" required><option value="">Loading teams…</option></select>
          <label for="participant-name">Your name</label>
          <input id="participant-name" name="name" autocomplete="name" placeholder="e.g. Alex Morgan" required maxlength="60">
          <label for="participant-code">Your private access code</label>
          <input id="participant-code" name="code" autocomplete="one-time-code" placeholder="8-character code" required maxlength="8" autocapitalize="characters">
          <p class="error-message" id="login-error" role="alert" hidden></p>
          <button class="button button-primary button-wide" type="submit">Open my card <span aria-hidden="true">→</span></button>
        </form>
        <p class="secure-caption"><span aria-hidden="true">✧</span> Just your card. Just your surprise.</p>
      </section>
    </section>
    <footer class="site-footer"><span>Made for a little more Christmas magic</span><a href="/admin/login" data-route="/admin/login">Organizer sign in</a></footer>`, "welcome-page");

  const form = document.querySelector("#participant-login");
  api("/api/teams").then(({ teams }) => {
    const select = form.elements.teamId;
    const selectedTeam = new URLSearchParams(window.location.search).get("team");
    select.innerHTML = `<option value="">Choose your team</option>${teams.map((team) =>
      `<option value="${escapeHtml(team.id)}">${escapeHtml(team.name)}</option>`).join("")}`;
    if (teams.some((team) => team.id === selectedTeam)) select.value = selectedTeam;
    if (!teams.length) select.innerHTML = `<option value="">Your organizer has not created a team yet</option>`;
  }).catch((error) => {
    const message = document.querySelector("#login-error");
    showError(message, error);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = document.querySelector("#login-error");
    const button = form.querySelector("button");
    error.hidden = true;
    button.disabled = true;
    try {
      await api("/api/participant/login", {
        method: "POST",
        body: JSON.stringify({
          teamId: form.elements.teamId.value,
          name: form.elements.name.value,
          code: form.elements.code.value.toUpperCase()
        })
      });
      setRoute("/scratch");
    } catch (reason) {
      showError(error, reason);
      button.disabled = false;
    }
  });
}

function adminShell(content, active, isMaster = false) {
  return `<header class="admin-topbar">${brand()}<span class="admin-top-label">${isMaster ? "MASTER ORGANIZER" : "TEAM ORGANIZER"}</span>
    <button class="button button-quiet" id="admin-logout" type="button">Sign out <span aria-hidden="true">↗</span></button></header>
    <div class="admin-layout"><aside class="admin-sidebar">
      <p class="sidebar-label">${isMaster ? "WORKSPACE" : "YOUR TEAM"}</p>
      ${isMaster ? `<a href="/admin/teams" data-route="/admin/teams" class="sidebar-link ${active === "teams" ? "active" : ""}"><span>♧</span> Manage teams</a>` : ""}
      <a href="/admin" data-route="/admin" class="sidebar-link ${active === "overview" ? "active" : ""}"><span>◫</span> Overview</a>
      <a href="/admin/participants" data-route="/admin/participants" class="sidebar-link ${active === "participants" ? "active" : ""}"><span>♧</span> Participants</a>
      <a href="/admin/draw" data-route="/admin/draw" class="sidebar-link ${active === "draw" ? "active" : ""}"><span>✦</span> Draw &amp; reveal</a>
      <div class="sidebar-help"><span>🎁</span><p><strong>A note on privacy</strong><br>Each guest only sees their own match.</p></div>
    </aside><section class="admin-content">${content}</section></div>`;
}

async function adminPage(route) {
  let state;
  let session;
  try {
    session = await api("/api/admin/session");
    if (!session.authenticated) {
      setRoute("/admin/login");
      return;
    }
    if (session.isMaster && route !== "/admin/teams" && !session.teamId) {
      setRoute("/admin/teams");
      return;
    }
    if (!session.isMaster && route === "/admin/teams") {
      setRoute("/admin");
      return;
    }
    if (route === "/admin/teams") {
      await teamsPage();
      return;
    }
    state = await api("/api/admin/state");
  } catch {
    setRoute("/admin/login");
    return;
  }

  const active = route === "/admin/participants" ? "participants" : route === "/admin/draw" ? "draw" : "overview";
  if (active === "overview") {
    setPage(adminShell(`<div class="admin-heading"><div><p class="eyebrow">${escapeHtml(state.team.name.toLocaleUpperCase())} · THE BIG DAY IS GETTING CLOSER</p><h1>Your team, <em>at a glance.</em></h1><p class="admin-subtitle">A little organization goes a long way toward a magical Christmas.</p></div>
      <a class="button button-primary" href="/admin/participants" data-route="/admin/participants">Manage guests <span>→</span></a></div>
      <div class="stat-grid">
        <article class="stat-card"><span class="stat-icon red">♧</span><p>Total guests</p><strong>${state.total}</strong><span class="stat-hint">on your nice list</span></article>
        <article class="stat-card"><span class="stat-icon gold">✦</span><p>Draw status</p><strong class="stat-status">${state.draftReady ? "Draft ready" : state.drawGenerated ? "Drawn!" : "Not yet"}</strong><span class="stat-hint">${state.draftReady ? "waiting to publish" : state.drawGenerated ? "the secret is set" : "ready when you are"}</span></article>
        <article class="stat-card"><span class="stat-icon green">◉</span><p>Cards opened</p><strong>${state.openedCount}<small> / ${state.total}</small></strong><span class="stat-hint">guests have checked in</span></article>
        <article class="stat-card"><span class="stat-icon gold">✧</span><p>Cards scratched</p><strong>${state.scratchedCount}<small> / ${state.total}</small></strong><span class="stat-hint">guests started revealing</span></article>
        <article class="stat-card"><span class="stat-icon rose">♡</span><p>Reveals complete</p><strong>${state.revealedCount}<small> / ${state.total}</small></strong><span class="stat-hint">surprises discovered</span></article>
      </div>
      <section class="panel overview-panel"><div><span class="panel-icon">🎄</span><div><h2>${state.draftReady ? "Your shuffled draft is ready" : state.drawGenerated ? "The draw is ready!" : "Let the holiday magic begin"}</h2><p>${state.draftReady ? "The draft is private. Participants keep their current draw until you publish this one." : state.drawGenerated ? "Every guest has one unique, private match. Only guests can reveal their own match." : "Add at least two guests, then make the draw when you're ready."}</p></div></div>
        <a href="/admin/draw" data-route="/admin/draw" class="text-link">${state.drawGenerated ? "View draw settings" : "Go to the draw"} <span>→</span></a></section>
      <p class="privacy-footnote"><span>🔒</span> You can manage the guest list, but assignment results are never shown to the admin.</p>`, "admin-page", Boolean(session.isMaster)));
  } else if (active === "participants") {
    participantsPage(state, Boolean(session.isMaster));
  } else {
    drawPage(state, Boolean(session.isMaster));
  }

  document.querySelector("#admin-logout")?.addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" });
    setRoute("/admin/login");
  });
}

async function teamsPage() {
  const { teams } = await api("/api/admin/teams");
  const rows = teams.map((team) => `<tr>
    <td><strong>${escapeHtml(team.name)}</strong></td>
    <td>${team.total} ${team.total === 1 ? "guest" : "guests"}</td>
    <td>${team.drawGenerated ? "Draw published" : "No active draw"}</td>
    <td class="table-actions"><button class="copy-invite manage-team" data-id="${team.id}" type="button">Manage team</button>
      <button class="icon-button edit-team" data-id="${team.id}" data-name="${escapeHtml(team.name)}" type="button" aria-label="Edit ${escapeHtml(team.name)}">✎</button>
      <button class="icon-button delete-team" data-id="${team.id}" data-name="${escapeHtml(team.name)}" type="button">Delete</button></td>
  </tr>`).join("");
  setPage(adminShell(`<div class="admin-heading"><div><p class="eyebrow">YOUR SECRET SANTA GROUPS</p><h1>Manage your <em>teams.</em></h1><p class="admin-subtitle">Each team has its own admin password, guest list, and private draw.</p></div></div>
    <div class="participants-layout">
      <section class="panel add-panel"><div class="panel-title"><span class="mini-icon">✦</span><div><h2>Create a team</h2><p>Set a private admin password for its organizer.</p></div></div>
        <form id="create-team" class="form-stack compact-form"><label for="team-name">Team name</label><input id="team-name" name="name" placeholder="e.g. Marketing" maxlength="60" required>
          <label for="team-password">Team admin password</label><input id="team-password" name="password" type="password" minlength="12" autocomplete="new-password" required>
          <p class="muted-tiny">At least 12 characters. Share it only with that team's organizer.</p>
          <p class="error-message" id="team-error" role="alert" hidden></p><p class="success-message" id="team-success" role="status" hidden></p>
          <button class="button button-primary button-wide" type="submit">Create team <span>＋</span></button></form>
      </section>
      <section class="panel guest-list-panel"><div class="list-toolbar"><div><h2>Your teams</h2><p>Team data and assignments stay separate.</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>TEAM</th><th>GUESTS</th><th>DRAW</th><th>ACTIONS</th></tr></thead><tbody>${rows || `<tr><td class="empty-state" colspan="4">No teams yet. Create your first team to get started. ✨</td></tr>`}</tbody></table></div>
      </section>
    </div>`, "teams", true), "admin-page");
  const form = document.querySelector("#create-team");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = document.querySelector("#team-error");
    const success = document.querySelector("#team-success");
    error.hidden = true;
    success.hidden = true;
    try {
      await api("/api/admin/teams", {
        method: "POST",
        body: JSON.stringify({ name: form.elements.name.value, password: form.elements.password.value })
      });
      await teamsPage();
      const notice = document.querySelector("#team-success");
      notice.textContent = "Team created. Share its admin password securely with the team organizer.";
      notice.hidden = false;
    } catch (reason) {
      showError(error, reason);
    }
  });
  document.querySelectorAll(".manage-team").forEach((button) => button.addEventListener("click", async () => {
    try {
      await api("/api/admin/select-team", { method: "POST", body: JSON.stringify({ teamId: button.dataset.id }) });
      setRoute("/admin");
    } catch (error) {
      window.alert(error.message);
    }
  }));
  document.querySelectorAll(".edit-team").forEach((button) => button.addEventListener("click", async () => {
    const name = window.prompt("Team name:", button.dataset.name);
    if (!name) return;
    const password = window.prompt("Enter a new team admin password, or leave blank to keep the current password:");
    if (password === null) return;
    try {
      await api(`/api/admin/teams/${button.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name, ...(password ? { password } : {}) })
      });
      await teamsPage();
    } catch (error) {
      window.alert(error.message);
    }
  }));
  document.querySelectorAll(".delete-team").forEach((button) => button.addEventListener("click", async () => {
    if (!window.confirm(`Permanently delete the ${button.dataset.name} team and all its participants and draws?`)) return;
    try {
      await api(`/api/admin/teams/${button.dataset.id}`, { method: "DELETE" });
      await teamsPage();
    } catch (error) {
      window.alert(error.message);
    }
  }));
  document.querySelector("#admin-logout")?.addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" });
    setRoute("/admin/login");
  });
}

function participantsPage(state, isMaster) {
  const participantRows = (participants) => participants.map((participant) => `<tr data-name="${escapeHtml(participant.name.toLocaleLowerCase())}">
    <td><span class="avatar">${escapeHtml(participant.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase())}</span><strong>${escapeHtml(participant.name)}</strong></td>
    <td><code class="access-code">${escapeHtml(participant.accessCode)}</code></td>
    <td><span class="status-pill ${participant.opened ? "status-opened" : ""}"><span></span>${participant.revealed ? "Revealed" : participant.scratched ? "Scratched" : participant.opened ? "Opened" : "Waiting"}</span></td>
    <td class="table-actions"><button class="copy-invite" data-name="${escapeHtml(participant.name)}" data-code="${escapeHtml(participant.accessCode)}" type="button">Copy invite</button><button class="icon-button edit-participant" data-id="${participant.id}" data-name="${escapeHtml(participant.name)}" aria-label="Edit ${escapeHtml(participant.name)}">✎</button><button class="icon-button delete-participant" data-id="${participant.id}" data-name="${escapeHtml(participant.name)}" type="button">Delete</button></td>
  </tr>`).join("");
  setPage(adminShell(`<div class="admin-heading"><div><p class="eyebrow">${escapeHtml(state.team.name.toLocaleUpperCase())} · THE GUEST LIST</p><h1>All the <em>good people.</em></h1><p class="admin-subtitle">Add your guests and give each one their own private access code.</p></div>
    <span class="count-badge">${state.total} ${state.total === 1 ? "guest" : "guests"}</span></div>
    <div class="participants-layout">
      <section class="panel add-panel"><div class="panel-title"><span class="mini-icon">✦</span><div><h2>Add a guest</h2><p>One name, or a whole nice list.</p></div></div>
        <form id="add-participant" class="form-stack compact-form"><label for="new-name">Guest name</label><input id="new-name" name="name" placeholder="e.g. Jamie Lee" maxlength="60">
          <button class="button button-primary button-wide" type="submit">Add guest <span>＋</span></button></form>
        <div class="or-divider"><span>OR</span></div>
        <form id="bulk-participants" class="form-stack compact-form"><label for="bulk-names">Add a list</label><textarea id="bulk-names" name="names" rows="5" placeholder="One name per line&#10;Jamie Lee&#10;Taylor Smith"></textarea>
          <p class="muted-tiny">One guest per line. Names must be unique.</p><button class="button button-secondary button-wide" type="submit">Add everyone <span>＋</span></button></form>
        <p class="error-message" id="participant-error" role="alert" hidden></p><p class="success-message" id="participant-success" role="status" hidden></p>
      </section>
      <section class="panel guest-list-panel"><div class="list-toolbar"><div><h2>Your guests</h2><p>Codes are private. Share each code only with its guest.</p></div><div class="search-wrap"><span>⌕</span><input id="participant-search" aria-label="Search guests" placeholder="Search guests"></div></div>
        <div class="table-wrap"><table><thead><tr><th>GUEST</th><th>ACCESS CODE</th><th>CARD STATUS</th><th>ACTIONS</th></tr></thead><tbody id="participant-rows">${participantRows(state.participants) || `<tr><td class="empty-state" colspan="4">Your guest list is waiting for its first name. ✨</td></tr>`}</tbody></table></div>
        ${state.drawGenerated ? `<p class="locked-note">🔒 Editing the guest list cancels the current draw. Shuffle and publish a new draw after making changes.</p>` : ""}
      </section>
    </div>`, "admin-page", isMaster));

  const showFormMessage = (message, isError) => {
    const target = document.querySelector(isError ? "#participant-error" : "#participant-success");
    const other = document.querySelector(isError ? "#participant-success" : "#participant-error");
    other.hidden = true;
    target.textContent = message;
    target.hidden = false;
  };
  const confirmRosterChange = () => !state.drawGenerated || window.confirm(
    "Changing the guest list will cancel the current draw. You will need to shuffle and publish a new draw. Continue?"
  );
  const addNames = async (names) => {
    if (!confirmRosterChange()) return;
    try {
      const result = await api("/api/admin/participants", { method: "POST", body: JSON.stringify({ names }) });
      participantsPage(await api("/api/admin/state"));
      showFormMessage(`${result.added} ${result.added === 1 ? "guest" : "guests"} added. Share each access code privately.`, false);
    } catch (error) {
      showFormMessage(error.message, true);
    }
  };
  document.querySelector("#add-participant").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = event.currentTarget.elements.name.value.trim();
    if (value) addNames([value]);
  });
  document.querySelector("#bulk-participants").addEventListener("submit", (event) => {
    event.preventDefault();
    const names = event.currentTarget.elements.names.value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
    if (names.length) addNames(names);
  });
  document.querySelector("#participant-search").addEventListener("input", (event) => {
    const query = event.target.value.trim().toLocaleLowerCase();
    document.querySelectorAll("#participant-rows tr[data-name]").forEach((row) => {
      row.hidden = !row.dataset.name.includes(query);
    });
  });
  document.querySelectorAll(".edit-participant").forEach((button) => button.addEventListener("click", async () => {
    const name = window.prompt("Update this guest's name:", button.dataset.name);
    if (!name || name.trim() === button.dataset.name) return;
    if (!confirmRosterChange()) return;
    try {
      await api(`/api/admin/participants/${button.dataset.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
      await adminPage("/admin/participants");
    } catch (error) {
      window.alert(error.message);
    }
  }));
  document.querySelectorAll(".delete-participant").forEach((button) => button.addEventListener("click", async () => {
    const warning = state.drawGenerated
      ? " This will cancel the current draw; you will need to shuffle and publish a new one."
      : "";
    if (!window.confirm(`Remove ${button.dataset.name} from the guest list?${warning}`)) return;
    try {
      await api(`/api/admin/participants/${button.dataset.id}`, { method: "DELETE" });
      await adminPage("/admin/participants");
    } catch (error) {
      window.alert(error.message);
    }
  }));
  document.querySelectorAll(".copy-invite").forEach((button) => button.addEventListener("click", async () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "your local timezone";
    const activationMessage = state.status === "Scheduled"
      ? `Your card becomes available ${formatLocalDateTime(state.activationAt)} (${timeZone}). Open the link now to see the countdown.`
      : state.status === "Active"
        ? "Your card is available now. Open the link to scratch and reveal your Secret Santa."
        : "Your organizer has not published the draw yet. You can open the link later to check for updates.";
    const message = `Hi ${button.dataset.name}! 🎄

You're invited to our Secret Santa!
Team: ${state.team.name}
Open your card: ${window.location.origin}/?team=${encodeURIComponent(state.team.id)}
Username: ${button.dataset.name}
Password (access code): ${button.dataset.code}

${activationMessage}
Please keep your access code private—only you should use it.
Happy gifting! 🎁`;
    try {
      await copyToClipboard(message);
      button.textContent = "Copied!";
      window.setTimeout(() => {
        if (button.isConnected) button.textContent = "Copy invite";
      }, 1800);
    } catch (error) {
      window.alert(error.message);
    }
  }));
}

function formatLocalDateTime(value) {
  return value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

function localDateTimeInput(value) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function drawPage(state, isMaster) {
  const drawStatus = state.status || (state.drawGenerated ? "Active" : "Draft");
  setPage(adminShell(`<div class="admin-heading"><div><p class="eyebrow">${escapeHtml(state.team.name.toLocaleUpperCase())} · THE BIG REVEAL</p><h1>One little <em>secret.</em></h1><p class="admin-subtitle">Make a fair draw. Guests see their own match; the organizer never sees the results.</p></div>
      <span class="draw-status ${drawStatus === "Active" ? "draw-status-done" : ""}"><span></span>${state.draftReady ? "Draft ready" : drawStatus}</span></div>
      <div class="draw-columns"><section class="panel draw-main-panel">
        <div class="draw-illustration" aria-hidden="true"><span>🎁</span><i>✦</i><b>🎄</b></div>
        <p class="eyebrow">${state.draftReady ? "PRIVATE DRAFT READY" : state.drawGenerated ? `${drawStatus.toUpperCase()} DRAW` : "READY WHEN YOU ARE"}</p>
        <h2>${state.draftReady ? "Shuffle again or publish." : state.drawGenerated ? `The draw is ${drawStatus.toLocaleLowerCase()}.` : "Ready to shuffle the names?"}</h2>
        <p class="draw-copy">${state.draftReady ? `Draft shuffled ${formatLocalDateTime(state.draftAt)}. Participants ${state.drawGenerated ? "keep the current draw until you publish this one." : "cannot see a result until you publish a draw."}` : state.drawGenerated ? `${drawStatus === "Scheduled" ? `Participants can scratch their cards from ${formatLocalDateTime(state.activationAt)}.` : `Draw published ${formatLocalDateTime(state.drawnAt)}.`} You can shuffle a private replacement draft whenever you need one.` : `${state.total} guests are on the list. Shuffle privately until you are ready to publish a draw.`}</p>
        <button class="button button-primary button-wide" id="shuffle-draw" type="button" ${state.total < 2 ? "disabled" : ""}>${state.total < 2 ? "Add at least two guests first" : state.draftReady ? "Shuffle again" : "Shuffle names"} <span>⤨</span></button>
        <p class="draw-small-note">Each shuffle replaces only the private draft. It does not show names or change the current participant cards.</p>
        ${state.draftReady ? `<button class="button button-secondary button-wide" id="publish-draw" type="button">Schedule draw <span>✦</span></button><p class="draw-small-note">${state.drawGenerated ? "Scheduling replaces the current draw and resets participant card progress." : "Choose the date and time participants can access this draw."}</p>` : ""}
      </section><section class="panel rules-panel"><h2><span>✧</span> A fair little draw</h2>
        <ul><li><span>✓</span> Everyone gives to one person</li><li><span>✓</span> Everyone receives exactly once</li><li><span>✓</span> Nobody draws their own name</li><li><span>✓</span> Matches stay private to each guest</li></ul>
        <div class="rule-divider"></div><p><strong>Drafts stay private</strong><br>Only a published draw is available to participants. The admin never sees who gets whom.</p></section></div>
      <section class="panel schedule-panel"><div class="list-toolbar"><div><h2>Shuffle Card schedule</h2><p>Activation is stored in UTC and displayed in your local timezone.</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>CARD NAME</th><th>ACTIVATION DATE &amp; TIME</th><th>STATUS</th><th>CREATED</th><th>ACTION</th></tr></thead>
          <tbody><tr><td><strong>${escapeHtml(state.team.name)} Secret Santa</strong></td><td>${state.drawGenerated ? state.activationAt ? formatLocalDateTime(state.activationAt) : "Immediately" : "—"}</td>
          <td><span class="schedule-status">${state.drawGenerated ? drawStatus : "Draft"}</span></td><td>${formatLocalDateTime(state.drawnAt)}</td>
          <td>${drawStatus === "Scheduled" ? `<button class="copy-invite" id="edit-activation" type="button">Edit scheduled time</button>` : "—"}</td></tr></tbody></table></div>
      </section>
      <dialog class="activation-modal" id="activation-modal" aria-labelledby="activation-title">
        <form id="activation-form" class="form-stack">
          <button class="modal-close" id="close-activation" type="button" aria-label="Close">×</button>
          <p class="eyebrow">SHUFFLE CARD ACTIVATION</p><h2 id="activation-title">When should this Shuffle Card become available to users?</h2>
          <p class="form-intro">Set when participants can access this draw. Scheduled times are saved as UTC.</p>
          <label class="activation-choice"><input type="radio" name="activationMode" value="later" checked><span><strong>Schedule for later</strong><small>Users see a live countdown until activation.</small></span></label>
          <div id="activation-picker"><label for="activation-time">Activation date and time</label><input id="activation-time" name="activationAt" type="datetime-local"></div>
          <label class="activation-choice"><input type="radio" name="activationMode" value="now"><span><strong>Activate now</strong><small>Users can scratch as soon as the draw is published.</small></span></label>
          <p class="muted-tiny">Dates and times are shown in your device's local timezone.</p>
          <p class="error-message" id="activation-error" role="alert" hidden></p>
          <div class="modal-actions"><button class="button button-secondary" id="cancel-activation" type="button">Cancel</button><button class="button button-primary" id="save-activation" type="submit">Publish draw</button></div>
        </form>
      </dialog>
      ${state.drawGenerated || state.draftReady ? `<div class="draw-actions"><span class="privacy-footnote"><span>🔒</span> Assignment results are hidden from the admin.</span><button class="text-danger" id="reset-event" type="button">Reset entire event</button></div>` : ""}
      ${!state.drawGenerated && !state.draftReady ? `<p class="privacy-footnote"><span>🔒</span> Assignment results are hidden from the admin. Only guests can reveal their own match.</p>` : ""}`, "admin-page", isMaster));
  document.querySelector("#shuffle-draw")?.addEventListener("click", async (event) => {
    event.currentTarget.disabled = true;
    try {
      await api("/api/admin/shuffle", { method: "POST", body: "{}" });
      await adminPage("/admin/draw");
    } catch (error) {
      window.alert(error.message);
      event.currentTarget.disabled = false;
    }
  });
  document.querySelector("#publish-draw")?.addEventListener("click", async (event) => {
    openActivationModal(false);
  });
  document.querySelector("#edit-activation")?.addEventListener("click", () => openActivationModal(true));
  const activationModal = document.querySelector("#activation-modal");
  const activationForm = document.querySelector("#activation-form");
  const activationPicker = document.querySelector("#activation-picker");
  const activationTime = document.querySelector("#activation-time");
  const activationError = document.querySelector("#activation-error");
  function updateActivationOptions() {
    const scheduled = activationForm.elements.activationMode.value === "later";
    activationPicker.hidden = !scheduled;
    activationTime.required = scheduled;
    activationTime.removeAttribute("min");
    activationError.hidden = true;
    document.querySelector("#save-activation").textContent = activationForm.dataset.editing === "true"
      ? "Save activation time"
      : scheduled ? "Schedule draw" : "Publish now";
  }
  function openActivationModal(editing) {
    activationForm.reset();
    activationForm.dataset.editing = String(editing);
    activationForm.elements.activationMode.value = "later";
    activationTime.value = editing ? localDateTimeInput(state.activationAt) : "";
    updateActivationOptions();
    activationModal.showModal();
  }
  activationForm.addEventListener("change", updateActivationOptions);
  document.querySelector("#close-activation").addEventListener("click", () => activationModal.close());
  document.querySelector("#cancel-activation").addEventListener("click", () => activationModal.close());
  activationForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    activationError.hidden = true;
    const editing = activationForm.dataset.editing === "true";
    let activationAt = null;
    if (activationForm.elements.activationMode.value === "later") {
      const selectedTime = new Date(activationTime.value);
      if (!activationTime.value || !Number.isFinite(selectedTime.getTime()) || selectedTime.getTime() <= Date.now()) {
        activationError.textContent = "Choose a future date and time.";
        activationError.hidden = false;
        return;
      }
      activationAt = selectedTime.toISOString();
    }
    const button = document.querySelector("#save-activation");
    button.disabled = true;
    try {
      await api(editing ? "/api/admin/activation" : "/api/admin/finalize-draw", {
        method: "POST",
        body: JSON.stringify(editing ? { activationAt } : { confirmation: "PUBLISH DRAW", activationAt })
      });
      activationModal.close();
      await adminPage("/admin/draw");
    } catch (error) {
      activationError.textContent = error.message;
      activationError.hidden = false;
      button.disabled = false;
    }
  });
  document.querySelector("#reset-event")?.addEventListener("click", async () => {
    const confirmation = window.prompt('This removes all guests and assignments. Type "RESET EVENT" to continue:');
    if (confirmation !== "RESET EVENT") return;
    try {
      await api("/api/admin/reset", { method: "POST", body: JSON.stringify({ confirmation }) });
      await adminPage("/admin/draw");
    } catch (error) {
      window.alert(error.message);
    }
  });
}

function adminLoginPage() {
  setPage(`<header class="topbar">${brand()}<a class="back-link" href="/" data-route="/">← Back to the celebration</a></header>
    <section class="admin-login-wrap"><div class="login-card admin-login-card"><div class="admin-lock-icon">🔐</div><p class="eyebrow">ORGANIZER ACCESS</p><h1>Welcome back, <em>Santa.</em></h1><p class="form-intro">Sign in as the master organizer or a team admin.</p>
      <form id="admin-login-form" class="form-stack"><label for="admin-password">Master admin password</label><input id="admin-password" type="password" name="password" autocomplete="current-password" required>
        <p class="error-message" id="admin-login-error" role="alert" hidden></p><button class="button button-primary button-wide" type="submit">Master sign in <span>→</span></button></form>
      <div class="or-divider"><span>OR</span></div>
      <form id="team-admin-login-form" class="form-stack"><label for="admin-team">Your team</label><select id="admin-team" name="teamId" required><option value="">Loading teams…</option></select>
        <label for="team-admin-password">Team admin password</label><input id="team-admin-password" type="password" name="password" autocomplete="current-password" required>
        <p class="error-message" id="team-admin-login-error" role="alert" hidden></p><button class="button button-secondary button-wide" type="submit">Team sign in <span>→</span></button></form>
      <p class="secure-caption"><span>🔒</span> Team organizers can only manage their own group.</p></div></section>`, "welcome-page");
  api("/api/teams").then(({ teams }) => {
    const select = document.querySelector("#admin-team");
    select.innerHTML = `<option value="">Choose your team</option>${teams.map((team) =>
      `<option value="${escapeHtml(team.id)}">${escapeHtml(team.name)}</option>`).join("")}`;
  }).catch((error) => showError(document.querySelector("#team-admin-login-error"), error));
  document.querySelector("#admin-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const error = document.querySelector("#admin-login-error");
    const button = form.querySelector("button");
    button.disabled = true;
    error.hidden = true;
    try {
      await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password: form.elements.password.value }) });
      setRoute("/admin/teams");
    } catch (reason) {
      showError(error, reason);
      button.disabled = false;
    }
  });
  document.querySelector("#team-admin-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const error = document.querySelector("#team-admin-login-error");
    const button = form.querySelector("button");
    button.disabled = true;
    error.hidden = true;
    try {
      await api("/api/admin/team-login", {
        method: "POST",
        body: JSON.stringify({ teamId: form.elements.teamId.value, password: form.elements.password.value })
      });
      setRoute("/admin");
    } catch (reason) {
      showError(error, reason);
      button.disabled = false;
    }
  });
}

function renderRevealedCard(card) {
  setPage(`<header class="topbar">${brand()}<button class="button button-quiet" id="participant-logout" type="button">Close my card <span>↗</span></button></header>
    <section class="reveal-layout"><p class="eyebrow reveal-eyebrow"><span class="eyebrow-line"></span> YOUR SECRET SANTA SURPRISE <span class="eyebrow-line"></span></p>
      <h1 class="reveal-heading">A little magic,<br><em>just for you.</em></h1>
      <article class="reveal-card" id="reveal-card"><div class="reveal-confetti" aria-hidden="true">✦　❄　✧　✦　❅</div>
        <p class="reveal-card-label">THIS CHRISTMAS, YOU'RE GIFTING...</p><div class="recipient-name">${escapeHtml(card.recipientName)}</div>
        <div class="reveal-divider"><span>✦</span></div><p class="reveal-message">It's time to make their Christmas magical!</p>
        <div class="reveal-card-bottom"><span>🎄</span><span>made with a little holiday magic</span><span>🎁</span></div></article>
      <button class="button button-secondary replay-button" id="replay-reveal" type="button"><span>↻</span> Replay the magic</button>
      <p class="reveal-greeting">Keep it a secret, ${escapeHtml(card.name)}. Happy gifting! <span>♡</span></p></section>`, "scratch-page reveal-page");
  document.querySelector("#participant-logout").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" });
    setRoute("/");
  });
  document.querySelector("#replay-reveal").addEventListener("click", () => {
    const cardElement = document.querySelector("#reveal-card");
    cardElement.classList.remove("celebrate");
    void cardElement.offsetWidth;
    cardElement.classList.add("celebrate");
    window.setTimeout(() => cardElement.classList.remove("celebrate"), 1300);
  });
  document.querySelector("#reveal-card").classList.add("celebrate");
}

function renderCountdownCard(card) {
  setPage(`<header class="topbar">${brand()}<button class="button button-quiet" id="participant-logout" type="button">Sign out <span>↗</span></button></header>
    <section class="countdown-layout">
      <div class="countdown-emblem" aria-hidden="true">🎁</div>
      <p class="eyebrow"><span class="eyebrow-line"></span> A LITTLE SURPRISE FOR ${escapeHtml(card.name.toLocaleUpperCase())} <span class="eyebrow-line"></span></p>
      <h1 class="countdown-heading">Something exciting<br><em>is coming!</em></h1>
      <p class="countdown-intro">This event starts in:</p>
      <div class="countdown-grid" aria-live="polite">
        <div class="countdown-unit"><strong id="countdown-days">00</strong><span>Days</span></div>
        <div class="countdown-unit"><strong id="countdown-hours">00</strong><span>Hours</span></div>
        <div class="countdown-unit"><strong id="countdown-minutes">00</strong><span>Minutes</span></div>
        <div class="countdown-unit"><strong id="countdown-seconds">00</strong><span>Seconds</span></div>
      </div>
      <p class="countdown-scheduled">Your scratch card unlocks ${formatLocalDateTime(card.activationAt)}.</p>
      <p class="scratch-privacy"><span>🔒</span> Keep your access code private. Your card will appear here automatically.</p>
    </section>`, "scratch-page countdown-page");
  let countdownInterval;
  let transitionTimeout;
  let transitioning = false;
  const stopCountdown = () => {
    window.clearInterval(countdownInterval);
    window.clearTimeout(transitionTimeout);
  };
  document.querySelector("#participant-logout").addEventListener("click", async () => {
    stopCountdown();
    await api("/api/logout", { method: "POST" });
    setRoute("/");
  });
  const activationTime = Date.parse(card.activationAt);
  const serverOffset = Date.parse(card.serverTime) - Date.now();
  const updateCountdown = () => {
    const remaining = Math.max(0, activationTime - (Date.now() + serverOffset));
    const totalSeconds = Math.ceil(remaining / 1000);
    const units = {
      days: Math.floor(totalSeconds / 86400),
      hours: Math.floor(totalSeconds % 86400 / 3600),
      minutes: Math.floor(totalSeconds % 3600 / 60),
      seconds: totalSeconds % 60
    };
    for (const [unit, value] of Object.entries(units)) {
      document.querySelector(`#countdown-${unit}`).textContent = String(value).padStart(2, "0");
    }
    if (remaining === 0 && !transitioning) {
      transitioning = true;
      stopCountdown();
      document.querySelector(".countdown-layout")?.classList.add("countdown-exit");
      transitionTimeout = window.setTimeout(() => scratchPage(), 350);
    }
  };
  updateCountdown();
  if (!transitioning) countdownInterval = window.setInterval(updateCountdown, 1000);
}

async function scratchPage() {
  let card;
  try {
    card = await api("/api/participant/card");
  } catch {
    setRoute("/");
    return;
  }
  if (card.status === "scheduled") {
    renderCountdownCard(card);
    return;
  }
  if (card.revealed && card.recipientName) {
    renderRevealedCard(card);
    return;
  }
  setPage(`<header class="topbar">${brand()}<button class="button button-quiet" id="participant-logout" type="button">Sign out <span>↗</span></button></header>
    <section class="scratch-layout"><p class="eyebrow"><span class="eyebrow-line"></span> A CHRISTMAS SURPRISE FOR ${escapeHtml(card.name.toLocaleUpperCase())} <span class="eyebrow-line"></span></p>
      <h1 class="scratch-heading">Your secret is <em>under here.</em></h1>
      <p class="scratch-instruction">Scratch to reveal your Secret Santa surprise!</p>
      <div class="scratch-card" id="scratch-card">
        <div class="scratch-underlay"><div class="underlay-top"><span>❄</span><span>YOUR SECRET SANTA</span><span>✦</span></div>
          <div class="underlay-tree" aria-hidden="true">🎄</div><p class="underlay-title">A surprise<br>is waiting!</p>
          <div class="underlay-bottom"><span>✨</span><span>YOUR CHRISTMAS MATCH</span><span>✨</span></div></div>
        <canvas id="scratch-canvas" aria-label="Scratch this silver card to reveal your Secret Santa recipient"></canvas>
      </div>
      <p class="scratch-hint"><span class="hint-spark">✦</span> Use your finger or mouse to scratch away the silver <span class="hint-spark">✦</span></p>
      <p class="scratch-privacy"><span>🔒</span> Your card is private to you. Keep your access code a secret.</p>
    </section>`, "scratch-page");
  document.querySelector("#participant-logout").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" });
    setRoute("/");
  });
  initializeScratch(card);
}

function initializeScratch(card) {
  const canvas = document.querySelector("#scratch-canvas");
  const cardElement = document.querySelector("#scratch-card");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const bounds = cardElement.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(bounds.width * ratio);
  canvas.height = Math.round(bounds.height * ratio);
  context.scale(ratio, ratio);
  const width = bounds.width;
  const height = bounds.height;
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#e1e2e2");
  gradient.addColorStop(0.28, "#a9acad");
  gradient.addColorStop(0.48, "#f7f7f5");
  gradient.addColorStop(0.71, "#aeb0b1");
  gradient.addColorStop(1, "#d5d5d2");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "rgba(255,255,255,.25)";
  context.lineWidth = 1;
  for (let x = -height; x < width; x += 16) {
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x + height, height);
    context.stroke();
  }
  context.textAlign = "center";
  context.fillStyle = "rgba(73,77,78,.72)";
  context.font = "600 11px Arial, sans-serif";
  context.fillText("✦  SCRATCH TO REVEAL  ✦", width / 2, height * 0.53);
  context.font = "22px Arial, sans-serif";
  context.fillStyle = "rgba(255,255,255,.85)";
  context.fillText("❄", width * 0.15, height * 0.21);
  context.fillText("✧", width * 0.83, height * 0.28);
  context.fillText("❅", width * 0.77, height * 0.79);
  let drawing = false;
  let lastPoint = null;
  let checking = false;
  let completed = false;
  let lastCheck = 0;

  const pointFor = (event) => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const scratch = (event) => {
    if (!drawing) return;
    const point = pointFor(event);
    context.globalCompositeOperation = "destination-out";
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = 34;
    context.beginPath();
    if (lastPoint) {
      context.moveTo(lastPoint.x, lastPoint.y);
    } else {
      context.moveTo(point.x, point.y);
    }
    context.lineTo(point.x, point.y);
    context.stroke();
    context.beginPath();
    context.arc(point.x, point.y, 17, 0, Math.PI * 2);
    context.fill();
    context.globalCompositeOperation = "source-over";
    lastPoint = point;
    const now = Date.now();
    if (now - lastCheck > 700) {
      lastCheck = now;
      checkProgress();
    }
  };
  const checkProgress = () => {
    if (checking || completed) return;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const sampleStep = 4 * 12;
    let transparent = 0;
    let total = 0;
    for (let alphaIndex = 3; alphaIndex < pixels.length; alphaIndex += sampleStep) {
      total += 1;
      if (pixels[alphaIndex] < 16) transparent += 1;
    }
    if (total && transparent / total >= 0.38) reveal();
  };
  const reveal = async () => {
    if (checking || completed) return;
    checking = true;
    try {
      await api("/api/participant/scratch", { method: "POST", body: "{}" });
      const result = await api("/api/participant/reveal", { method: "POST", body: "{}" });
      completed = true;
      renderRevealedCard({ name: card.name, recipientName: result.recipientName });
    } catch (error) {
      checking = false;
      const instruction = document.querySelector(".scratch-instruction");
      if (instruction) instruction.textContent = error.message;
    }
  };
  canvas.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    drawing = true;
    lastPoint = pointFor(event);
    canvas.setPointerCapture(event.pointerId);
    scratch(event);
  });
  canvas.addEventListener("pointermove", scratch);
  const stop = () => {
    drawing = false;
    lastPoint = null;
    checkProgress();
  };
  canvas.addEventListener("pointerup", stop);
  canvas.addEventListener("pointercancel", stop);
  canvas.addEventListener("lostpointercapture", stop);
}

async function render() {
  const route = window.location.pathname;
  if (route === "/") return welcomePage();
  if (route === "/scratch") return scratchPage();
  if (route === "/admin/login") {
    try {
      const session = await api("/api/admin/session");
      if (session.authenticated) return setRoute(session.isMaster ? "/admin/teams" : "/admin");
    } catch {
      return adminLoginPage();
    }
    return adminLoginPage();
  }
  if (["/admin", "/admin/participants", "/admin/draw", "/admin/teams"].includes(route)) return adminPage(route);
  welcomePage();
}

render();
