// Shows the demo in the theme picked on the docs site. It runs before the first
// paint, and leaves the pick where the room's own theme code reads it.
try {
  const pick = localStorage.getItem("starlight-theme");
  if (pick === "light" || pick === "dark") {
    localStorage.setItem("parley:theme", pick);
    document.documentElement.dataset.theme = pick;
  } else {
    localStorage.removeItem("parley:theme");
  }
} catch {
  // Storage is blocked: follow the system.
}
