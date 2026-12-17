import { limits } from "./domain/meeting.js";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const files = readdirSync("ui").sort();
const join = ext => files.filter(name => name.endsWith(ext)).map(name => read("ui/" + name)).join("\n");
const sheet = read("../../web/src/tabletop.css");
const end = sheet.indexOf("/* Reduced motion:");
if (end < 0 || !files.length) throw new Error("Missing Tabletop tokens or UI");
function font(file, family) {
  const data = readFileSync("fonts/" + file + ".woff2").toString("base64");
  return `@font-face{font-family:"${family}";font-weight:100 900;src:url(data:font/woff2;base64,${data})}`;
}
const css = [font("geist", "Geist Variable"), font("geist-mono", "Geist Mono Variable"),
  sheet.slice(0, end), join(".css")].join("\n");
writeFileSync("ui.js", `/* ${read("fonts/OFL.txt")} */
(function () {
"use strict";
const limits = ${JSON.stringify(limits)};
const sheet = document.createElement("style");
sheet.textContent = ${JSON.stringify(css)};
document.head.append(sheet);
${join(".js")}
})();
`);
