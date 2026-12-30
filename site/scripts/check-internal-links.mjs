import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";

// Resolve published absolute links and relative links against the docs origin.
const origin = "https://www.letsparley.io";
const firstPartyHosts = new Set([new URL(origin).hostname, "letsparley.io"]);
const dist = process.argv[2] ?? fileURLToPath(new URL("../dist/", import.meta.url));

function readAnchors(html) {
  const ids = new Set();
  const links = [];

  function visit(node) {
    const id = node.attrs?.find(({ name }) => name === "id");
    if (id) ids.add(id.value);
    if (node.tagName === "a") {
      const named = node.attrs.find(({ name }) => name === "name");
      const href = node.attrs.find(({ name }) => name === "href");
      if (named) ids.add(named.value);
      if (href) links.push(href.value);
    }
    node.childNodes?.forEach(visit);
  }

  visit(parse(html));
  return { ids, links };
}

const files = new Set();
const pages = new Map();
for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = join(entry.parentPath, entry.name);
  const path = "/" + relative(dist, file).split(sep).join("/");
  files.add(path);
  if (path.endsWith(".html")) {
    pages.set(path, readAnchors(await readFile(file, "utf8")));
  }
}

// site.yml builds the demo from web/ and adds it after the docs, then runs this
// again. Until then there is no demo/ folder, and links to it are let through.
if (!existsSync(join(dist, "demo"))) files.add("/demo/index.html");

if (!pages.has("/index.html")) throw new Error("No docs homepage found in " + dist);

function unresolved(href, base) {
  let url;
  try {
    url = new URL(href, base);
  } catch {
    return { destination: href, reason: "invalid URL" };
  }
  if (!firstPartyHosts.has(url.hostname) || !["https:", "http:"].includes(url.protocol)) return;

  const destination = url.pathname + url.search + url.hash;
  try {
    // Decode each segment without turning an encoded separator into a route.
    const parts = url.pathname.split("/").map(decodeURIComponent);
    if (parts.some((part) => /[/\\]/.test(part))) {
      return { destination, reason: "invalid path" };
    }
    const path = parts.join("/");
    const target = files.has(path) ? path : path.replace(/\/?$/, "/index.html");
    if (!files.has(target)) return { destination, reason: "missing path" };

    // Text fragments can accompany an ordinary HTML element anchor.
    const fragment = decodeURIComponent(url.hash.slice(1).split(":~:", 1)[0]);
    const page = pages.get(target);
    if (page && fragment && !page.ids.has(fragment) && fragment.toLowerCase() !== "top") {
      return { destination, reason: "missing fragment" };
    }
  } catch {
    return { destination, reason: "invalid URL encoding" };
  }
}

let failed = false;
for (const [path, { links }] of [...pages].sort(([first], [second]) => first.localeCompare(second))) {
  const source = path.replace(/\/index\.html$/, "/");
  const base = new URL(source.split("/").map(encodeURIComponent).join("/"), origin);
  const issues = new Map();
  for (const href of links) {
    const issue = unresolved(href, base);
    if (!issue) continue;
    const key = issue.destination + " (" + issue.reason + ")";
    issues.set(key, (issues.get(key) ?? 0) + 1);
  }
  for (const [issue, count] of issues) {
    console.error(source + " → " + issue + " ×" + count);
    failed = true;
  }
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log("internal-link guard: ok (" + pages.size + " HTML pages)");
}
