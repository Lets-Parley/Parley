/* Tabletop prototype runtime: icons, shell, theme, prototype controls, physics helpers.
   Every view loads this once: <script src="js/proto.js"></script> at the end of <body>. */
(() => {
  /* ---------- Icon set: 20px grid, 1.75 stroke, round caps. <svg class="i"><use href="#name"/></svg> ---------- */
  const P = {
    spaces: '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="11" y="3" width="6" height="6" rx="1.5"/><rect x="3" y="11" width="6" height="6" rx="1.5"/><rect x="11" y="11" width="6" height="6" rx="1.5"/>',
    catalog: '<path d="M4 7.2 10 3.8l6 3.4v5.6L10 16.2l-6-3.4z"/><path d="M4 7.2 10 10.6l6-3.4M10 10.6v5.6"/>',
    admin: '<path d="M10 3.5 15.5 5.5v4c0 3.4-2.3 6-5.5 7-3.2-1-5.5-3.6-5.5-7v-4z"/><path d="m7.6 10 1.7 1.7 3.2-3.4"/>',
    sliders: '<path d="M4 6h7M15 6h1M4 14h2M10 14h6"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="14" r="2"/>',
    link: '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2L10 5.8"/><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1.1-1.1"/>',
    copy: '<rect x="7" y="7" width="9" height="9" rx="2"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"/>',
    check: '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
    plus: '<path d="M10 4.5v11M4.5 10h11"/>',
    x: '<path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/>',
    more: '<circle cx="5" cy="10" r="1" fill="currentColor"/><circle cx="10" cy="10" r="1" fill="currentColor"/><circle cx="15" cy="10" r="1" fill="currentColor"/>',
    "more-v": '<circle cx="10" cy="5" r="1" fill="currentColor"/><circle cx="10" cy="10" r="1" fill="currentColor"/><circle cx="10" cy="15" r="1" fill="currentColor"/>',
    chev: '<path d="m8 5 5 5-5 5"/>',
    "chev-l": '<path d="m12 5-5 5 5 5"/>',
    "chev-d": '<path d="m5 8 5 5 5-5"/>',
    "arrow-l": '<path d="M15.5 10h-11M9 5 4 10l5 5"/>',
    "arrow-r": '<path d="M4.5 10h11M11 5l5 5-5 5"/>',
    external: '<path d="M11 4h5v5M16 4l-7 7M14 11.5V15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3.5"/>',
    download: '<path d="M10 4v8M6.5 8.5 10 12l3.5-3.5M4.5 15.5h11"/>',
    upload: '<path d="M10 13V5M6.5 8.5 10 5l3.5 3.5M4.5 15.5h11"/>',
    search: '<circle cx="9" cy="9" r="4.75"/><path d="m12.5 12.5 3.5 3.5"/>',
    panel: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M8 4v12"/>',
    sun: '<circle cx="10" cy="10" r="3.2"/><path d="M10 2.5v1.6M10 15.9v1.6M2.5 10h1.6M15.9 10h1.6M4.7 4.7l1.1 1.1M14.2 14.2l1.1 1.1M4.7 15.3l1.1-1.1M14.2 5.8l1.1-1.1"/>',
    moon: '<path d="M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z"/>',
    monitor: '<rect x="3" y="4" width="14" height="9" rx="1.5"/><path d="M10 13v3M7 16.5h6"/>',
    volume: '<path d="M4 8h2.5L10 5v10l-3.5-3H4z"/><path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.5 6.5 0 0 1 0 9"/>',
    "volume-off": '<path d="M4 8h2.5L10 5v10l-3.5-3H4z"/><path d="m13 8 4 4M17 8l-4 4"/>',
    eye: '<path d="M2.5 10S5 5 10 5s7.5 5 7.5 5-2.5 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.2"/>',
    "eye-off": '<path d="M4 4l12 12M8.2 5.3A7 7 0 0 1 10 5c5 0 7.5 5 7.5 5a12 12 0 0 1-2 2.6M5.5 7A12 12 0 0 0 2.5 10S5 15 10 15a7 7 0 0 0 3-.7"/>',
    play: '<path d="M7 5l8 5-8 5z"/>',
    rotate: '<path d="M4.5 10a5.5 5.5 0 1 0 1.8-4.1"/><path d="M5 3v3.5h3.5"/>',
    grip: '<circle cx="7.5" cy="5.5" r=".9" fill="currentColor"/><circle cx="12.5" cy="5.5" r=".9" fill="currentColor"/><circle cx="7.5" cy="10" r=".9" fill="currentColor"/><circle cx="12.5" cy="10" r=".9" fill="currentColor"/><circle cx="7.5" cy="14.5" r=".9" fill="currentColor"/><circle cx="12.5" cy="14.5" r=".9" fill="currentColor"/>',
    pencil: '<path d="M4 16l1-4 8.5-8.5a2.1 2.1 0 0 1 3 3L8 15z"/><path d="m12 5 3 3"/>',
    trash: '<path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 9.5a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9L14 6"/>',
    heart: '<path d="M10 15.5S4 12 4 8a3 3 0 0 1 6-1 3 3 0 0 1 6 1c0 4-6 7.5-6 7.5z"/>',
    present: '<rect x="3" y="4" width="14" height="9" rx="1.5"/><path d="m8.5 7 3 1.5-3 1.5z"/><path d="M10 13v3M7 16.5h6"/>',
    split: '<path d="M10 16v-5M10 11 5 6M10 11l5-5M5 9.5V6h3.5M15 9.5V6h-3.5"/>',
    door: '<path d="M3.5 16.5h13M6 16.5V4.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v12"/><path d="M11.3 10.2v.1"/>',
    lock: '<rect x="4.5" y="9" width="11" height="7.5" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
    unlock: '<rect x="4.5" y="9" width="11" height="7.5" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 5.8-1"/>',
    shuffle: '<path d="M4 6h2.5c3 0 4 8 7 8H16M4 14h2.5c1.2 0 2-1.2 2.7-2.6M11 8.5c.7-1.4 1.5-2.5 2.5-2.5H16M14 4l2 2-2 2M14 12l2 2-2 2"/>',
    users: '<circle cx="8" cy="7" r="2.75"/><path d="M3 16c.6-2.8 2.6-4.3 5-4.3s4.4 1.5 5 4.3"/><path d="M13 4.6a2.6 2.6 0 0 1 0 5M14.5 11.9c1.3.6 2.2 1.9 2.5 4.1"/>',
    user: '<circle cx="10" cy="7" r="3"/><path d="M4.5 16.5c.7-3 3-4.6 5.5-4.6s4.8 1.6 5.5 4.6"/>',
    clock: '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.5 1.5"/>',
    calendar: '<rect x="3.5" y="4.5" width="13" height="12" rx="2"/><path d="M3.5 8.5h13M7 3v3M13 3v3"/>',
    flag: '<path d="M5 17V4M5 4h9l-2 3.5 2 3.5H5"/>',
    alert: '<path d="M10 3.5 17 16H3z"/><path d="M10 8.5v3.5M10 14.2v.1"/>',
    info: '<circle cx="10" cy="10" r="6.5"/><path d="M10 9.5v4M10 6.8v.1"/>',
    filter: '<path d="M3.5 5h13M6 10h8M8.5 15h3"/>',
    sort: '<path d="M7 4v12M4 7l3-3 3 3M13 16V4M10 13l3 3 3-3"/>',
    list: '<path d="M7.5 5.5h9M7.5 10h9M7.5 14.5h9M3.5 5.5h.1M3.5 10h.1M3.5 14.5h.1"/>',
    history: '<path d="M4 10a6 6 0 1 0 1.8-4.3"/><path d="M4 4v3h3M10 7v3.2l2.2 1.3"/>',
    coffee: '<path d="M4 8h10v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/><path d="M14 9h1.5a2 2 0 0 1 0 4H14M7 3.5c0 1 1 1 1 2M10 3.5c0 1 1 1 1 2"/>',
    sparkle: '<path d="M10 3v3M10 14v3M3 10h3M14 10h3M5.4 5.4l2 2M12.6 12.6l2 2M5.4 14.6l2-2M12.6 7.4l2-2"/>',
    smile: '<circle cx="10" cy="10" r="6.5"/><path d="M7.3 11.6a3.3 3.3 0 0 0 5.4 0M7.6 8h.1M12.4 8h.1"/>',
    mic: '<rect x="7.5" y="3" width="5" height="9" rx="2.5"/><path d="M5 10a5 5 0 0 0 10 0M10 15v2.5"/>',
    baton: '<circle cx="10" cy="10" r="3.2" fill="currentColor"/><circle cx="10" cy="10" r="6.5"/>',
    puzzle: '<path d="M8 4h4v2a1.5 1.5 0 0 0 3 0V4h1v5h-2a1.5 1.5 0 0 0 0 3h2v4h-5v-2a1.5 1.5 0 0 0-3 0v2H4v-4h2a1.5 1.5 0 0 0 0-3H4V4z"/>',
    palette: '<path d="M10 3.5a6.5 6.5 0 0 0 0 13c1 0 1.4-.8 1-1.6-.5-1 .1-2 1.2-2H14a2.5 2.5 0 0 0 2.5-2.5c0-3.8-2.9-6.9-6.5-6.9z"/><circle cx="6.8" cy="9" r=".9" fill="currentColor"/><circle cx="9" cy="6.3" r=".9" fill="currentColor"/><circle cx="12.4" cy="6.8" r=".9" fill="currentColor"/>',
    shield: '<path d="M10 3.5 15.5 5.5v4c0 3.4-2.3 6-5.5 7-3.2-1-5.5-3.6-5.5-7v-4z"/>',
    key: '<circle cx="7" cy="12" r="3"/><path d="M9.2 9.8 15.5 3.5M13 6l2 2"/>',
    signout: '<path d="M11 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H11"/><path d="M14 13l3-3-3-3M8.5 10H17"/>',
    refresh: '<path d="M15.5 8A6 6 0 0 0 4.6 7M4.5 12a6 6 0 0 0 10.9 1"/><path d="M15.5 4v4h-4M4.5 16v-4h4"/>',
    wifi: '<path d="M3 8a10 10 0 0 1 14 0M5.5 10.8a6.5 6.5 0 0 1 9 0M8 13.5a3 3 0 0 1 4 0"/><circle cx="10" cy="16" r=".8" fill="currentColor"/>',
    skip: '<path d="M4.5 5.5 10 10l-5.5 4.5zM10.5 5.5 16 10l-5.5 4.5z"/>',
    "thumb-up": '<path d="M6.5 9v7.5H4V9zM6.5 9l3-5.5a1.8 1.8 0 0 1 2 2.2L11 8.5h4a1.5 1.5 0 0 1 1.5 1.8l-1.1 5A1.5 1.5 0 0 1 14 16.5H6.5"/>',
    "thumb-down": '<g transform="rotate(180 10 10)"><path d="M6.5 9v7.5H4V9zM6.5 9l3-5.5a1.8 1.8 0 0 1 2 2.2L11 8.5h4a1.5 1.5 0 0 1 1.5 1.8l-1.1 5A1.5 1.5 0 0 1 14 16.5H6.5"/></g>',
    chat: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3A1.5 1.5 0 0 1 4 11.5z"/>',
    stack: '<path d="M10 3.5 17 7l-7 3.5L3 7z"/><path d="m3 10.5 7 3.5 7-3.5M3 14l7 3.5 7-3.5"/>',
    pause: '<path d="M7.5 5v10M12.5 5v10"/>',
    "arrow-u": '<path d="M10 15.5v-11M5 9l5-5 5 5"/>',
    "arrow-d": '<path d="M10 4.5v11M5 11l5 5 5-5"/>',
    org: '<rect x="4" y="3.5" width="8" height="13" rx="1"/><path d="M12 8h3a1 1 0 0 1 1 1v7.5M2.5 16.5h15M7 7h2M7 10h2M7 13h2"/>',
    keyboard: '<rect x="2.5" y="5.5" width="15" height="9" rx="1.5"/><path d="M5.5 8.5h.1M8.5 8.5h.1M11.5 8.5h.1M14.5 8.5h.1M6.5 11.5h7"/>',
    // product marks (fill-based, colored)
    "k-poker": '<rect x="5" y="2.5" width="10" height="15" rx="2.2" fill="#1B2440" stroke="#F0B429" stroke-width="1.5"/><path d="M10 6.6 12.6 10 10 13.4 7.4 10z" fill="#F0B429" stroke="none"/>',
    "k-standup": '<circle cx="10" cy="10" r="6.6" stroke="currentColor" stroke-width="1.75"/><circle cx="10" cy="3.4" r="2.1" fill="#F0B429" stroke="none"/><circle cx="15.7" cy="13.3" r="2.1" fill="currentColor" stroke="none"/><circle cx="4.3" cy="13.3" r="2.1" fill="currentColor" stroke="none"/>',
    "k-retro": '<rect x="3" y="4" width="6" height="12" rx="1.5" stroke="currentColor" stroke-width="1.75"/><rect x="11" y="4" width="6" height="7" rx="1.5" fill="#F0B429" stroke="none"/><path d="M11 14h6" stroke="currentColor" stroke-width="1.75"/>',
    mark: '<rect x="3.5" y="1.5" width="13" height="17" rx="2.6" fill="none" stroke="none"/><path d="M10 5.2 13.4 10 10 14.8 6.6 10z" fill="#F0B429" stroke="none"/>',
  };
  const sprite = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
    Object.entries(P).map(([k, v]) => `<symbol id="${k}" viewBox="0 0 20 20">${k.startsWith("k-") || k === "mark" ? v : v.replace(/<(path|circle|rect)(?![^>]*fill="currentColor")/g, '<$1 vector-effect="non-scaling-stroke"')}</symbol>`).join("") + "</defs></svg>";
  document.body.insertAdjacentHTML("afterbegin", sprite);
  const icon = (n, cls = "") => `<svg class="i ${cls}" aria-hidden="true"><use href="#${n}"/></svg>`;

  /* ---------- Cast (synthetic demo people) ---------- */
  const CAST = {
    dana:   { name: "Dana Whitfield", short: "Dana",   av: "ada",  h: 30 },
    ben:    { name: "Ben Alvarez",    short: "Ben",    av: "bo",   h: 200 },
    priya:  { name: "Priya Raman",    short: "Priya",  av: "kit",  h: 120 },
    marcus: { name: "Marcus Okonjo",  short: "Marcus", av: "otto", h: 280 },
    nina:   { name: "Nina Kowalski",  short: "Nina",   av: "mira", h: 340 },
    tomas:  { name: "Tomas Herrera",  short: "Tomas",  av: "zeke", h: 60 },
    sam:    { name: "Sam Ortega",     short: "Sam",    av: "wren", h: 170 },
  };
  const av = (id, size = "sm", extra = "") => {
    const p = CAST[id];
    return `<span class="av ${size} ${extra}" style="--h:${p.h}"><img src="assets/av/${p.av}.svg" alt="${p.name}"></span>`;
  };

  /* ---------- Prototype params ---------- */
  const Q = new URLSearchParams(location.search);
  const root = document.documentElement;
  if (Q.has("capture")) root.classList.add("capture");
  if (Q.get("motion") === "reduced") root.classList.add("reduce");
  const reduced = () => root.classList.contains("reduce") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const calm = () => reduced() || localStorage.getItem("tt-calm") === "1";

  /* ---------- Theme: light | dark | system ---------- */
  const mqDark = matchMedia("(prefers-color-scheme: dark)");
  const setTheme = (pref) => {
    const t = pref === "system" ? (mqDark.matches ? "dark" : "light") : pref;
    root.dataset.theme = t; root.dataset.themePref = pref; localStorage.setItem("tt-theme", pref);
    document.querySelectorAll("[data-theme-icon] use").forEach(u => u.setAttribute("href", t === "dark" ? "#sun" : "#moon"));
    document.dispatchEvent(new CustomEvent("themechange", { detail: { pref, theme: t } }));
  };
  mqDark.addEventListener("change", () => { if (root.dataset.themePref === "system") setTheme("system"); });
  setTheme(Q.get("theme") || localStorage.getItem("tt-theme") || "light");
  document.addEventListener("click", (e) => { if (e.target.closest("[data-theme-toggle]")) setTheme(root.dataset.theme === "dark" ? "light" : "dark"); });

  /* ---------- Role (prototype state): owner | member | guest ---------- */
  const role = Q.get("role") || document.body.dataset.role || "owner";
  document.body.dataset.role = role;
  const ROLE_LABEL = { owner: "Admin", member: "Member", guest: "Guest" };
  const ME = { owner: "dana", member: "ben", guest: "sam" }[role] || "dana";

  /* ---------- Shell: rail + phone tab bar, rendered from <nav class="rail" data-rail="spaces|catalog|admin"> ---------- */
  document.querySelectorAll("nav.rail[data-rail]").forEach((rail) => {
    const cur = rail.dataset.rail;
    const admin = rail.dataset.admin !== "false" && role === "owner";
    const link = (id, href, label, ic) => `<a class="rail-link" href="${href}" ${cur === id ? 'aria-current="page"' : ""}><span class="ic">${icon(ic)}</span>${label}</a>`;
    rail.innerHTML = `<a class="logo" href="home.html" aria-label="Parley home"><svg class="i"><use href="#mark"/></svg></a>
      ${link("spaces", "home.html", "Spaces", "spaces")}
      ${link("catalog", "catalog.html", "Catalog", "catalog")}
      ${admin ? link("admin", "admin-spaces.html", "Admin", "admin") : ""}
      <button class="rail-me" data-menu="user-menu" aria-label="Your account: ${CAST[ME].name}">${av(ME, "md")}</button>`;
    const frame = rail.closest(".frame");
    if (frame && !frame.querySelector(".tabbar")) {
      const tl = (id, href, label, ic) => `<a href="${href}" ${cur === id ? 'aria-current="page"' : ""}>${icon(ic)}${label}</a>`;
      frame.insertAdjacentHTML("beforeend", `<nav class="tabbar" aria-label="Main">${tl("spaces", "home.html", "Spaces", "spaces")}${tl("catalog", "catalog.html", "Catalog", "catalog")}${admin ? tl("admin", "admin-spaces.html", "Admin", "admin") : ""}<a href="#" data-menu="user-menu">${icon("user")}You</a></nav>`);
    }
  });
  if (role === "guest") {
    const main = document.querySelector(".frame > .main");
    main?.insertAdjacentHTML("afterbegin", `<div class="guest-banner" role="status">${icon("link", "s16")}<span><strong>Guest link</strong> · ${document.body.dataset.guestScope || "this room only"} · link expires in 24 hours</span></div>`);
  }

  /* Back crumb on phone: the last link before the current page becomes "‹ Parent" */
  const backCrumb = (c) => {
    c.querySelectorAll(".back").forEach(x => { x.classList.remove("back"); x.querySelector(".back-ic")?.remove(); });
    const cur = c.querySelector('[aria-current="page"]'); if (!cur) return;
    let p = cur.previousElementSibling; while (p && p.classList.contains("sep")) p = p.previousElementSibling;
    const self = p && p.tagName === "A" && new URL(p.href, location.href).pathname === location.pathname && !p.search;
    if (p && p.tagName === "A" && !self) { p.classList.add("back"); p.setAttribute("aria-label", "Back to " + p.textContent.trim()); p.innerHTML = `<span class="back-ic">${icon("chev-l", "s16")}</span><span class="back-t">${p.innerHTML}</span>`; }
  };
  // Guests stay in their room: crumbs above it are plain text, no org switcher, no back link.
  if (role === "guest") document.querySelectorAll(".crumbs a, .crumbs .org-switch").forEach((a) => { const s = document.createElement("span"); s.className = "crumb-text"; s.textContent = a.textContent.trim(); a.replaceWith(s); });
  else document.querySelectorAll(".crumbs").forEach(backCrumb);

  /* User menu and org menu (shared, one each) */
  document.body.insertAdjacentHTML("beforeend", `<div class="menu" id="user-menu" hidden role="menu" aria-label="Your account" style="width:260px">
    <div style="display:flex;gap:10px;align-items:center;padding:8px 10px 10px">${av(ME, "md")}<div><div style="font:700 14px var(--font-display)">${CAST[ME].name}</div><div class="mute">Default · ${ROLE_LABEL[role]}</div></div></div>
    <hr><a role="menuitem" href="profile.html">${icon("user")}Profile and avatar</a>
    <button role="menuitem" data-theme-toggle data-theme-icon>${icon("moon")}<span>Theme</span><span class="spacer"></span><kbd class="mute">⇧D</kbd></button>
    <a role="menuitem" href="profile.html#sounds">${icon("volume")}Sounds</a>
    <hr><a role="menuitem" href="landing.html">${icon("signout")}Sign out</a></div>
  <div class="menu" id="org-menu" hidden role="menu" aria-label="Organizations" style="width:240px">
    <div class="menu-label">Organizations</div>
    <a role="menuitem" href="home.html" aria-current="true">${icon("check")}Default</a>
    <a role="menuitem" href="home.html?org=guild" style="padding-left:40px">Platform Guild</a>
    ${role === "owner" ? `<hr><a role="menuitem" href="admin-spaces.html">${icon("admin")}Org admin</a>` : ""}</div>`);

  /* ---------- Menus and popovers: [data-menu="id"] toggles #id under the trigger. Keyboard: arrows, Home/End, Esc returns focus ---------- */
  let openMenu = null, openTrigger = null;
  const items = (m) => [...m.querySelectorAll('a[href], button:not([disabled]), input:not([type=hidden]), select, textarea')].filter(x => x.offsetParent !== null);
  const closeMenu = (refocus) => {
    if (!openMenu) return;
    openMenu.hidden = true; openTrigger?.setAttribute("aria-expanded", "false");
    if (refocus) openTrigger?.focus();
    openMenu = openTrigger = null;
  };
  const placeMenu = (t, m) => {
    const r = t.getBoundingClientRect(); const w = m.offsetWidth, h = m.offsetHeight;
    let x = r.left, y = r.bottom + 6;
    if (x + w > innerWidth - 8) x = r.right - w;
    if (y + h > innerHeight - 8) y = r.top - h - 6;
    if (t.closest(".rail")) { x = r.right + 8; y = Math.min(r.top, innerHeight - h - 8); }
    m.style.position = "fixed"; m.style.left = Math.max(8, x) + "px"; m.style.top = Math.max(8, y) + "px";
  };
  const openMenuFor = (t) => {
    const m = document.getElementById(t.dataset.menu); if (!m) return;
    if (openMenu === m) return closeMenu(true);
    closeMenu();
    m.hidden = false; openMenu = m; openTrigger = t; t.setAttribute("aria-expanded", "true");
    placeMenu(t, m);
    (items(m)[0])?.focus({ preventScroll: true });
  };
  document.querySelectorAll("[data-menu]").forEach(t => { t.setAttribute("aria-haspopup", document.getElementById(t.dataset.menu)?.getAttribute("role") === "menu" ? "menu" : "dialog"); t.setAttribute("aria-expanded", "false"); });
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-menu]");
    if (t) { e.preventDefault(); return openMenuFor(t); }
    if (openMenu && !e.target.closest(".menu")) closeMenu();
    else if (openMenu && e.target.closest('.menu[role="menu"] a, .menu[role="menu"] button:not(.keep-open)')) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (openMenu) {
      const list = items(openMenu), i = list.indexOf(document.activeElement);
      const isMenu = openMenu.getAttribute("role") === "menu";
      if (e.key === "Escape") { e.preventDefault(); return closeMenu(true); }
      if (e.key === "Tab" && isMenu) return closeMenu();
      if (isMenu && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) && list.length) {
        e.preventDefault();
        const n = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
        return list[n].focus();
      }
    }
    if (e.key === "D" && e.shiftKey && !e.target.closest("input,textarea,select")) setTheme(root.dataset.theme === "dark" ? "light" : "dark");
    if (e.key === "\\" && (e.metaKey || e.ctrlKey)) toggleNav();
  });

  /* Dialogs: [data-dialog="id"] opens <dialog id>, [data-close] closes. Titles are wired to aria-labelledby. */
  const labelDialog = (d) => {
    if (d.hasAttribute("aria-labelledby")) return;
    const h = d.querySelector("h1,h2,h3"); if (!h) return;
    h.id ||= d.id + "-title"; d.setAttribute("aria-labelledby", h.id);
  };
  document.querySelectorAll("dialog").forEach(labelDialog);
  document.addEventListener("click", (e) => {
    const o = e.target.closest("[data-dialog]"); if (o) { e.preventDefault(); closeMenu(); const d = document.getElementById(o.dataset.dialog); labelDialog(d); d.showModal(); }
    const c = e.target.closest("[data-close]"); if (c) c.closest("dialog").close();
  });

  /* Space nav toggle (persisted on desktop) and phone drawer (focus moves in, returns to trigger) */
  const isPhone = () => matchMedia("(max-width:760px)").matches;
  let navTrigger = null;
  const toggleNav = (trigger) => {
    const f = document.querySelector(".frame:not(.no-nav)"); if (!f) return;
    const next = f.dataset.nav === "closed" || (isPhone() && f.dataset.nav !== "open") ? "open" : "closed";
    f.dataset.nav = next;
    if (!isPhone()) localStorage.setItem("tt-nav", next);
    const nav = f.querySelector(":scope > .nav");
    if (isPhone() && next === "open") { navTrigger = trigger || document.activeElement; setTimeout(() => items(nav)[0]?.focus(), 30); }
    if (isPhone() && next === "closed") navTrigger?.focus();
  };
  document.addEventListener("click", (e) => { const t = e.target.closest("[data-nav-toggle]"); if (t) toggleNav(t); });
  const f0 = document.querySelector(".frame:not(.no-nav)");
  if (f0 && !isPhone()) f0.dataset.nav = localStorage.getItem("tt-nav") || "open";

  /* Phone pane toggle (Table | Queue) */
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-pane]"); if (!b || b.classList.contains("frame")) return;
    const f = b.closest(".frame") || document.querySelector(".frame"); f.dataset.pane = b.dataset.pane;
    b.parentElement.querySelectorAll("[data-pane]").forEach(x => x.setAttribute("aria-pressed", x === b));
  });

  /* ---------- Copy: confirm only after the clipboard accepts ---------- */
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy]"); if (!b) return;
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(b.dataset.copy);
    } catch {
      const sel = b.dataset.copySelect && document.querySelector(b.dataset.copySelect);
      if (sel?.select) { sel.focus(); sel.select(); }
      return toast("Couldn't copy. Select the text and press Ctrl+C.", "alert");
    }
    const use = b.querySelector("use"); const prev = use?.getAttribute("href");
    b.setAttribute("data-copied", ""); use?.setAttribute("href", "#check");
    spring(b.querySelector(".i") || b, { from: 0.4, prop: "scale" });
    if (!reduced()) b.querySelectorAll(".hop").forEach((c, i) => c.animate([{ transform: "translateY(0)" }, { transform: "translateY(-3px)" }, { transform: "translateY(0)" }], { duration: 260, delay: i * 30, easing: "cubic-bezier(.3,.7,.4,1)" }));
    toast(b.dataset.copyToast || "Copied");
    setTimeout(() => { b.removeAttribute("data-copied"); if (prev) use.setAttribute("href", prev); }, 1600);
  });
  // One persistent live region; only its text changes, so screen readers announce every toast.
  const toastEl = document.createElement("div"); toastEl.className = "toast"; toastEl.setAttribute("role", "status"); toastEl.hidden = true;
  document.body.append(toastEl);
  let toastT;
  function toast(msg, ic = "check") {
    clearTimeout(toastT); toastEl.hidden = false;
    toastEl.innerHTML = icon(ic) + `<span>${msg}</span>`;
    if (!reduced()) toastEl.animate([{ opacity: 0, transform: "translate(-50%, 12px)" }, { opacity: 1, transform: "translate(-50%, 0)" }], { duration: 260, easing: "cubic-bezier(.16,1,.3,1)" });
    toastT = setTimeout(() => { toastEl.hidden = true; toastEl.textContent = ""; }, 2400);
  }

  /* ---------- Shared dialogs: confirm (destructive, optional typed word) and plugin consent ---------- */
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function modal(html) {
    const d = document.createElement("dialog"); d.className = "dialog"; d.innerHTML = html; document.body.append(d);
    labelDialog(Object.assign(d, { id: d.id || "dlg-" + Math.random().toString(36).slice(2, 7) }));
    d.addEventListener("close", () => setTimeout(() => d.remove(), 0)); d.showModal(); return d;
  }
  // TT.confirm({ title, body, word, action, icon, danger }) -> Promise<boolean>
  function confirmDlg({ title, body = "", word = "", action = "Delete", icon: ic = "trash", danger = true, blocked = false }) {
    return new Promise((res) => {
      const d = modal(`<form method="dialog"><div class="dialog-head"><h2>${esc(title)}</h2><button class="btn icon" value="no" aria-label="Close">${icon("x")}</button></div>
        <div class="dialog-body">${body}${word ? `<label class="field"><span>Type <code>${esc(word)}</code> to confirm</span><input class="input" data-word autocomplete="off" spellcheck="false"></label>` : ""}</div>
        <div class="dialog-foot"><button class="btn" value="no">Cancel</button><button class="btn ${danger ? "danger solid" : "piece"}" value="yes" ${word || blocked ? "disabled" : ""}>${icon(ic)}${esc(action)}</button></div></form>`);
      const inp = d.querySelector("[data-word]"), ok = d.querySelector('[value="yes"]');
      inp?.addEventListener("input", () => { ok.disabled = blocked || inp.value.trim() !== word; });
      (inp || (blocked ? d.querySelector('[value="no"].btn:not(.icon)') : ok)).focus();
      d.addEventListener("close", () => res(d.returnValue === "yes"));
    });
  }
  // TT.consent({ plugin, version, from, org, mode: "install"|"upgrade", grants: [{ name, desc, added }] }) -> Promise<boolean>
  function consent({ plugin, version, from, org = "Default", mode = "install", grants = [] }) {
    const up = mode === "upgrade", added = grants.filter(g => g.added).length;
    return new Promise((res) => {
      const d = modal(`<form method="dialog"><div class="dialog-head"><h2>${up ? `Upgrade ${esc(plugin)} to ${esc(version)}?` : `Install ${esc(plugin)} ${esc(version)}?`}</h2><button class="btn icon" value="no" aria-label="Close">${icon("x")}</button></div>
        <div class="dialog-body"><p class="soft">In <strong>${esc(org)}</strong>, it can:${up && added ? ` <span class="badge signal">${added} new</span>` : ""}</p>
        <ul class="grants">${grants.map(g => `<li class="${up && g.added ? "added" : ""}">${icon(g.icon || "key", "s16")}<div><div class="g-name">${esc(g.name)}</div>${g.desc ? `<div class="g-desc">${esc(g.desc)}</div>` : ""}</div>${up && g.added ? '<span class="badge outline">New</span>' : ""}</li>`).join("")}</ul>
        ${up ? `<p class="mute">Until you accept, ${esc(org)} keeps running ${esc(from)}.</p>` : ""}</div>
        <div class="dialog-foot"><button class="btn" value="no">Not now</button><button class="btn piece" value="yes">${icon(up ? "refresh" : "download")}${up ? "Upgrade" : "Install"}</button></div></form>`);
      d.querySelector('[value="yes"]').focus();
      d.addEventListener("close", () => res(d.returnValue === "yes"));
    });
  }

  /* ---------- Shared room toolbar: <div class="room-tools" data-room-tools data-kind="poker|standup|retro" data-room="…"></div> in .top ----------
     Fires `roomaction` on document with detail { action: "csv" | "handoff" | "end" | "calm" | "sound" }. */
  const ROOM = { space: "Platform Team", code: "K7QM4P", host: "parley.acme.dev", slug: "platform-team" };
  if (Q.get("name")) {
    const nm = Q.get("name"), cur = document.querySelector('.crumbs [aria-current="page"]');
    document.querySelectorAll("[data-room-tools]").forEach(el => el.dataset.room = nm);
    if (cur) cur.textContent = nm;
    document.querySelectorAll("[data-room-name]").forEach(el => el.textContent = nm);
    document.title = nm + " · Parley";
  }
  document.querySelectorAll("[data-room-tools]").forEach((el) => {
    const kind = el.dataset.kind || "poker", room = el.dataset.room || "Sprint 34 planning";
    const invite = `https://${ROOM.host}/o/default/s/${ROOM.slug}?code=${ROOM.code}`;
    const canPresent = kind === "poker" || kind === "standup"; // Retro has no shared-screen view yet; add one before offering Present there.
    el.classList.add("room-tools");
    el.innerHTML = `
      <button class="btn piece sm" data-menu="room-invite" data-hide="guest">${icon("link", "s16")}Invite</button>
      ${canPresent ? "" : "<!--"}<a class="btn sm hide-phone" href="present.html?kind=${kind}" target="_blank" rel="noopener" aria-label="Present on a shared screen (opens a new tab)" data-hide="guest">${icon("present", "s16")}<span class="hide-phone">Present</span></a>${canPresent ? "" : "-->"}
      <button class="btn icon" data-sound aria-pressed="true" aria-label="Sounds" data-tip="Sounds">${icon("volume")}</button>
      <button class="btn icon hide-phone" data-theme-toggle data-theme-icon aria-label="Theme" data-tip="Theme">${icon(root.dataset.theme === "dark" ? "sun" : "moon")}</button>
      <button class="btn icon" data-menu="room-more" aria-label="Room options" data-tip="Room options">${icon("more")}</button>`;
    document.body.insertAdjacentHTML("beforeend", `
      <div class="menu" id="room-invite" hidden role="dialog" aria-label="Invite to ${esc(room)}" style="width:340px;padding:14px">
        <label class="field" for="ri-link">Invite link<span class="hint">Opens ${esc(ROOM.space)}; the code is built in.</span></label>
        <div style="display:flex;gap:6px;margin-top:6px"><input class="input" id="ri-link" readonly value="${invite}"><button class="btn piece" data-copy="${invite}" data-copy-select="#ri-link" data-copy-toast="Invite link copied">${icon("copy", "s16")}Copy</button></div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px"><span class="mute">Join code</span><button class="btn code sm" data-copy="${ROOM.code}" data-copy-toast="Join code copied">${ROOM.code}${icon("copy", "s16")}</button></div>
        <hr class="divider" style="margin:12px 0">
        <button class="btn block" data-dialog="guest-link-dlg" data-hide="member">${icon("user", "s16")}Guest link for this room</button>
      </div>
      <div class="menu" id="room-more" hidden role="menu" aria-label="Room options">
        ${canPresent ? `<a role="menuitem" class="phone-only" href="present.html?kind=${kind}" target="_blank" rel="noopener" data-hide="guest">${icon("present")}Present</a>` : ""}
        <button role="menuitem" data-room-action="csv">${icon("download")}Export CSV</button>
        <label class="toggle-row keep-open phone-only"><span style="display:flex;gap:10px;align-items:center">${icon("volume")}Sounds</span><input type="checkbox" class="switch" data-sound-switch checked></label>
        <label class="toggle-row keep-open"><span style="display:flex;gap:10px;align-items:center">${icon("sparkle")}Calm celebrations</span><input type="checkbox" class="switch" data-calm ${calm() && !reduced() ? "checked" : ""}></label>
        <hr data-hide="guest member">
        <button role="menuitem" data-room-action="handoff" data-hide="guest member">${icon("baton")}Hand off the room…</button>
        <button role="menuitem" class="danger" data-room-action="end" data-hide="guest member">${icon("flag")}End room</button>
      </div>
      <dialog class="dialog" id="guest-link-dlg"><div class="dialog-head"><h2>Guest link for ${esc(room)}</h2><button class="btn icon" data-close aria-label="Close">${icon("x")}</button></div>
        <div class="dialog-body" data-gl-form>
          <p class="soft">Guests get this room only. The link expires in 24 hours and works for up to 25 joins.</p>
          <p class="mute">Revoke any time in Space settings.</p>
        </div>
        <div class="dialog-body" data-gl-done hidden>
          <label class="field" for="gl-link">Guest link</label>
          <div style="display:flex;gap:6px"><input class="input" id="gl-link" readonly><button class="btn piece" data-gl-copy data-copy-select="#gl-link" data-copy-toast="Guest link copied">${icon("copy", "s16")}Copy</button></div>
        </div>
        <div class="dialog-foot"><button class="btn" data-close>Cancel</button><button class="btn piece" data-gl-create>${icon("link", "s16")}Create link</button></div></dialog>`);
  });
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-room-action]");
    if (a) { const ev = new CustomEvent("roomaction", { detail: { action: a.dataset.roomAction }, cancelable: true }); if (document.dispatchEvent(ev)) toast({ csv: "CSV downloaded", handoff: "Pick who runs the room next", end: "Room ended" }[a.dataset.roomAction] || "Done", a.dataset.roomAction === "csv" ? "download" : "check"); }
    const s = e.target.closest("[data-sound]");
    if (s) { const on = s.getAttribute("aria-pressed") !== "true"; s.setAttribute("aria-pressed", on); s.querySelector("use").setAttribute("href", on ? "#volume" : "#volume-off"); document.dispatchEvent(new CustomEvent("roomaction", { detail: { action: "sound", on } })); }
    if (e.target.closest("[data-gl-create]")) {
      const d = e.target.closest("dialog"), t = Math.random().toString(36).slice(2, 12);
      const url = `https://${ROOM.host}/link#t=${t}`;
      d.querySelector("#gl-link").value = url; d.querySelector("[data-gl-copy]").dataset.copy = url;
      d.querySelector("[data-gl-form]").hidden = true; d.querySelector("[data-gl-done]").hidden = false;
      e.target.closest("[data-gl-create]").hidden = true; d.querySelector(".dialog-foot [data-close]").textContent = "Done";
      d.querySelector("[data-gl-copy]").focus();
    }
  });
  document.addEventListener("close", (e) => {
    const d = e.target; if (d.id !== "guest-link-dlg") return;
    d.querySelector("[data-gl-form]").hidden = false; d.querySelector("[data-gl-done]").hidden = true;
    d.querySelector("[data-gl-create]").hidden = false; d.querySelector(".dialog-foot [data-close]").textContent = "Cancel";
  }, true);
  document.addEventListener("change", (e) => {
    if (e.target.matches("[data-calm]")) { localStorage.setItem("tt-calm", e.target.checked ? "1" : "0"); document.dispatchEvent(new CustomEvent("roomaction", { detail: { action: "calm", on: e.target.checked } })); }
  });

  /* ---------- Join code cells: <div class="code-cells" data-code-input> with 6 <input>s (an optional <span class="gap"> between).
     Accepts typing, backspace, arrows, and a pasted code or invite link (?code=). Fires `codecomplete` { code } on the container. ---------- */
  document.querySelectorAll("[data-code-input]").forEach((box) => {
    const ins = [...box.querySelectorAll("input")];
    ins.forEach((x, i) => { x.maxLength = 1; x.autocomplete = i ? "off" : "one-time-code"; x.inputMode = "text"; x.setAttribute("aria-label", `Character ${i + 1} of ${ins.length}`); });
    const val = () => ins.map(x => x.value).join("");
    const fill = (str, from = 0) => {
      const chars = str.toUpperCase().replace(/[^A-Z0-9]/g, "").split("");
      chars.slice(0, ins.length - from).forEach((c, k) => { ins[from + k].value = c; ins[from + k].classList.add("filled"); });
      const next = ins.find(x => !x.value); (next || ins[ins.length - 1]).focus();
      if (val().length === ins.length) box.dispatchEvent(new CustomEvent("codecomplete", { detail: { code: val() } }));
    };
    box.addEventListener("input", (e) => { const i = ins.indexOf(e.target); if (i < 0) return; const v = e.target.value; e.target.value = ""; e.target.classList.remove("filled"); if (v) fill(v, i); });
    box.addEventListener("paste", (e) => {
      e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData("text");
      const m = t.match(/[?&#]code=([A-Za-z0-9]+)/); const code = m ? m[1] : t.replace(/[^A-Za-z0-9]/g, "").slice(-ins.length);
      ins.forEach(x => { x.value = ""; x.classList.remove("filled"); }); fill(code, 0);
    });
    box.addEventListener("keydown", (e) => {
      const i = ins.indexOf(e.target); if (i < 0) return;
      if (e.key === "Backspace" && !e.target.value && i > 0) { e.preventDefault(); ins[i - 1].value = ""; ins[i - 1].classList.remove("filled"); ins[i - 1].focus(); }
      if (e.key === "ArrowLeft" && i > 0) ins[i - 1].focus();
      if (e.key === "ArrowRight" && i < ins.length - 1) ins[i + 1].focus();
    });
    box.reset = () => { ins.forEach(x => { x.value = ""; x.classList.remove("filled"); }); ins[0].focus(); };
  });

  /* ---------- Physics (no library). All respect reduced motion. ---------- */
  // Damped spring sampled into keyframes (x: 1 -> 0).
  function springFrames(stiffness = 520, damping = 20, mass = 1, steps = 40, dt = 1 / 60) {
    let x = 1, v = 0; const out = [];
    for (let i = 0; i < steps; i++) { const a = (-stiffness * x - damping * v) / mass; v += a * dt; x += v * dt; out.push(x); }
    out.push(0); return out;
  }
  function spring(el, { from = 0.5, prop = "scale", stiffness = 520, damping = 20 } = {}) {
    if (reduced() || !el?.animate) return;
    const f = springFrames(stiffness, damping);
    const kf = f.map(x => prop === "scale" ? { transform: `scale(${1 - from * x})` } : { transform: `translateY(${-from * x}px)` });
    return el.animate(kf, { duration: f.length * 16.7, easing: "linear" });
  }
  // Impact squash on a landed element: compress along the hit axis, then a damped rebound to rest.
  function squash(el, { amount = 0.14, stiffness = 700, damping = 18 } = {}) {
    if (reduced() || !el?.animate) return;
    const f = springFrames(stiffness, damping, 1, 34);
    return el.animate(f.map(x => ({ transform: `scale(${1 + amount * 0.6 * x}, ${1 - amount * x})`, transformOrigin: "50% 100%" })), { duration: f.length * 16.7, easing: "linear", composite: "add" });
  }
  // Projectile: constant horizontal velocity, constant gravity, one angular velocity. Linear time, so the curve IS the physics.
  // land: target element squashes on contact with the impact.
  function throwTo(el, target, { arc = 120, spin = 18, duration = 620, land = true } = {}) {
    const a = el.getBoundingClientRect(), b = target.getBoundingClientRect();
    const dx = (b.left + b.width / 2) - (a.left + a.width / 2), dy = (b.top + b.height / 2) - (a.top + a.height / 2);
    if (reduced()) return el.animate([{ transform: `translate(${dx}px,${dy}px)` }], { duration: 1, fill: "forwards" });
    const N = 30, kf = [], dir = dx < 0 ? -1 : 1, rot0 = (Math.random() * 6 - 3) * dir, w = spin * 2 * dir; // degrees over the flight
    for (let i = 0; i <= N; i++) {
      const u = i / N; // y(u) = dy*u - 4*arc*u*(1-u): second derivative constant = gravity
      kf.push({ transform: `translate(${dx * u}px,${dy * u - 4 * arc * u * (1 - u)}px) rotate(${rot0 + w * u}deg)`, offset: u });
    }
    const anim = el.animate(kf, { duration, easing: "linear", fill: "forwards" });
    if (land) anim.finished.then(() => squash(target)).catch(() => {});
    return anim;
  }
  // Impact: a stamp that drops with gravity and squashes on contact, then neighbors hop outward.
  function stamp(el, { neighbors = [], origin } = {}) {
    if (reduced()) return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
    const anim = el.animate([
      { transform: "translateY(-40px) scale(1.6)", opacity: 0 },
      { transform: "translateY(-6px) scale(1.12)", opacity: 1, offset: 0.62, easing: "cubic-bezier(.55,0,1,.45)" },
      { transform: "translateY(0) scale(1.04,.94)", offset: 0.76 },
      { transform: "translateY(0) scale(.99,1.01)", offset: 0.88 },
      { transform: "translateY(0) scale(1)" },
    ], { duration: 520, fill: "backwards" });
    const o = origin || el.getBoundingClientRect();
    const ox = o.left + o.width / 2, oy = o.top + o.height / 2;
    neighbors.forEach((n) => {
      const r = n.getBoundingClientRect(), nx = r.left + r.width / 2 - ox, ny = r.top + r.height / 2 - oy;
      const d = Math.hypot(nx, ny) || 1, k = Math.max(0.3, 1 - d / 700);
      n.animate([{ transform: "translate(0,0)" }, { transform: `translate(${(nx / d) * 4 * k}px,${(ny / d) * 4 * k - 3 * k}px)` }, { transform: "translate(0,0)" }],
        { duration: 300, delay: 300 + d * 0.35, easing: "cubic-bezier(.3,.7,.4,1)" });
    });
    return anim;
  }
  // Card flip (face-down -> face-up) in perspective, lifting off the felt. Swaps at edge-on. Returns a Promise that resolves when settled.
  function flip(el, faceHTML, { delay = 0 } = {}) {
    const swap = () => { el.classList.add("face"); el.innerHTML = faceHTML; const l = el.getAttribute("aria-label"); if (l && / has played$/.test(l)) el.setAttribute("aria-label", l.replace(/ has played$/, " played " + (el.textContent.trim() || (faceHTML.includes("#coffee") ? "coffee break" : "a card")))); };
    if (reduced()) return new Promise(r => setTimeout(() => { swap(); r(); }, delay));
    const a = el.animate([{ transform: "perspective(500px) rotateY(0) translateZ(0)" }, { transform: "perspective(500px) rotateY(90deg) translateZ(14px)" }], { duration: 170, delay, easing: "cubic-bezier(.55,0,1,.45)", fill: "forwards" });
    return a.finished.then(() => { swap(); return el.animate([{ transform: "perspective(500px) rotateY(-90deg) translateZ(14px)" }, { transform: "perspective(500px) rotateY(0) translateZ(0)" }], { duration: 300, easing: "cubic-bezier(.16,1,.3,1)", fill: "forwards" }).finished; }).then(() => squash(el, { amount: 0.06 }));
  }
  // Confetti: real ballistic particles clipped to a region (default: the nearest .felt). They fall out of the region; nothing fades mid-air.
  function confetti(x, y, { count = 70, within, colors } = {}) {
    if (calm()) return;
    const box = (within || document.querySelector(".felt"))?.getBoundingClientRect() || { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const cs = getComputedStyle(root);
    colors ||= [cs.getPropertyValue("--signal"), cs.getPropertyValue("--felt-ink"), cs.getPropertyValue("--card-face")].map(s => s.trim());
    const c = document.createElement("canvas"); const dpr = devicePixelRatio || 1;
    c.width = box.width * dpr; c.height = box.height * dpr;
    Object.assign(c.style, { position: "fixed", left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px", pointerEvents: "none", zIndex: 20, borderRadius: getComputedStyle(within || document.querySelector(".felt") || document.body).borderRadius });
    document.body.append(c);
    const ctx = c.getContext("2d"); ctx.scale(dpr, dpr);
    const ox = x - box.left, oy = y - box.top;
    const ps = Array.from({ length: count }, () => ({ x: ox, y: oy, vx: (Math.random() - .5) * 12, vy: -Math.random() * 12 - 4, r: Math.random() * 6.28, vr: (Math.random() - .5) * .35, w: 6 + Math.random() * 5, h: 3 + Math.random() * 4, c: colors[(Math.random() * colors.length) | 0] }));
    let last = performance.now();
    (function step(now) {
      const k = Math.min(2, (now - last) / 16.7); last = now; ctx.clearRect(0, 0, box.width, box.height);
      let alive = 0;
      ps.forEach(p => {
        p.vy += 0.4 * k; p.vx *= Math.pow(0.99, k); p.vy *= Math.pow(0.99, k); p.x += p.vx * k; p.y += p.vy * k; p.r += p.vr * k;
        if (p.y - 10 > box.height) return; alive++;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 0.5); ctx.restore();
      });
      if (alive) requestAnimationFrame(step); else c.remove();
    })(last);
  }


  /* ---------- Poker result model (one source for poker and present) ----------
     Unanimous is Consensus. Anything else names the split: count on the most-picked card, the spread, the specials. No mean of the deck. */
  const FIB = ["1", "2", "3", "5", "8", "13", "21", "34", "?", "coffee"];
  const listNames = (a) => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  function tally(votes, voterIds, deck = FIB) {
    const NUM = deck.filter(v => !isNaN(+v));
    const vs = voterIds.filter(id => votes[id] != null).map(id => votes[id]);
    const missing = voterIds.filter(id => votes[id] == null);
    const nums = vs.filter(v => NUM.includes(v)), unsure = vs.filter(v => v === "?").length, coffee = vs.filter(v => v === "coffee").length;
    const counts = {}; nums.forEach(v => counts[v] = (counts[v] || 0) + 1);
    const base = { n: vs.length, unsure, coffee, missing, counts };
    if (!nums.length) return { ...base, none: true, kind: "No numbers", modes: [], value: null };
    const top = Math.max(...Object.values(counts)), modes = NUM.filter(v => counts[v] === top);
    const played = NUM.filter(v => counts[v]), lo = played[0], hi = played[played.length - 1];
    const unanimous = vs.length >= 2 && !missing.length && !unsure && !coffee && lo === hi;
    const kind = unanimous ? "Consensus" : lo === hi && !unsure && !coffee ? "Not everyone voted" : modes.length > 1 ? "Tie" : "No consensus";
    return { ...base, unanimous, kind, modes, value: modes.length === 1 ? modes[0] : null, top, lo, hi,
      dist: played.sort((a, b) => counts[b] - counts[a] || +a - +b).map(v => `${counts[v]}×${v}`) };
  }
  function resultLine(r, nameFn = (id) => CAST[id]?.short || id) {
    if (r.unanimous) return `<b>All ${r.n}</b> on ${r.value}`;
    const parts = [];
    if (!r.none) parts.push(r.modes.map(m => `<b>${r.top} on ${m}</b>`).join(", "));
    if (!r.none && r.lo !== r.hi) parts.push(`spread ${r.lo} to ${r.hi}`);
    const sp = [r.unsure && `${r.unsure} unsure`, r.coffee && `${r.coffee} coffee`].filter(Boolean).join(", ");
    if (sp) parts.push(sp);
    if (r.missing.length) parts.push(`no card from ${listNames(r.missing.map(nameFn))}`);
    return parts.join(" · ");
  }

  /* ---------- Prototype controls (not product UI): states, role, theme ----------
     <body data-states="voting:Voting,revealed:Revealed"> -> body[data-state] + `statechange`.
     <body data-roles> adds an Owner | Member | Guest switch (reloads with ?role=). */
  const states = (document.body.dataset.states || "").split(",").filter(Boolean).map(s => s.split(":"));
  const initial = Q.get("state") || states[0]?.[0];
  if (initial) document.body.dataset.state = initial;
  const bar = document.createElement("div");
  bar.className = "proto-bar"; bar.setAttribute("aria-label", "Prototype controls");
  const roleBtns = "roles" in document.body.dataset ? `<span class="sep"></span>` + ["owner:Owner", "member:Member", "guest:Guest"].map(s => s.split(":")).map(([k, l]) => `<button data-role-set="${k}" aria-pressed="${k === role}">${l}</button>`).join("") : "";
  bar.innerHTML = `<a href="index.html" title="All views">${icon("list", "s16")}Views</a>` +
    (states.length ? `<span class="sep"></span>` + states.map(([k, l]) => `<button data-state-set="${k}" aria-pressed="${k === initial}">${l}</button>`).join("") : "") +
    roleBtns + `<span class="sep"></span><button data-theme-toggle data-theme-icon title="Theme">${icon(root.dataset.theme === "dark" ? "sun" : "moon", "s16")}</button>`;
  document.body.append(bar);
  bar.addEventListener("click", (e) => {
    const r = e.target.closest("[data-role-set]");
    if (r) { const u = new URL(location); u.searchParams.set("role", r.dataset.roleSet); location.href = u; return; }
    const b = e.target.closest("[data-state-set]"); if (!b) return;
    document.body.dataset.state = b.dataset.stateSet;
    bar.querySelectorAll("[data-state-set]").forEach(x => x.setAttribute("aria-pressed", x === b));
    const u = new URL(location); u.searchParams.set("state", b.dataset.stateSet); history.replaceState(null, "", u);
    document.dispatchEvent(new CustomEvent("statechange", { detail: b.dataset.stateSet }));
  });
  const st = document.createElement("style");
  st.textContent = `.proto-bar{position:fixed;left:50%;transform:translateX(-50%);bottom:14px;z-index:100;display:flex;align-items:center;gap:2px;padding:4px;border-radius:12px;background:#0B0D10;color:#E9EBEF;font:600 12px/1 system-ui,sans-serif;box-shadow:0 8px 24px rgb(0 0 0/.35);outline:1px dashed #F0B42966;outline-offset:2px}
  .proto-bar a,.proto-bar button{all:unset;cursor:pointer;display:inline-flex;gap:6px;align-items:center;padding:7px 10px;border-radius:8px;color:#C9CDD5}
  .proto-bar a:hover,.proto-bar button:hover{background:#1E2229;color:#fff}.proto-bar [aria-pressed=true]{background:#F0B429;color:#14171F}
  .proto-bar .sep{width:1px;height:18px;background:#2C313A;margin:0 4px}
  @media (max-width:760px){.proto-bar{bottom:auto;top:58px;max-width:calc(100vw - 16px);overflow-x:auto;opacity:.92}}
  html.capture .proto-bar{display:none}`;
  document.head.append(st);

  window.TT = { icon, av, CAST, ROOM, toast, spring, springFrames, squash, throwTo, stamp, flip, confetti, reduced, calm, setTheme, role, confirm: confirmDlg, consent, closeMenu, backCrumb, tally, resultLine, FIB };
})();
