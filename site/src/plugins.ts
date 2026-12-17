import manifest from "../../plugins/lean-coffee/manifest.json";
import release from "./lean-coffee-release.json";
import light from "./assets/lean-coffee-light.png";
import dark from "./assets/lean-coffee-dark.png";

export const listings = [{
  manifest,
  publisher: "Parley",
  origin: "Official",
  prebuilt: manifest.version === release.version ? release : undefined,
  summary: "Let the group rank topics, time each discussion and leave with a recap of decisions and assigned actions.",
  preview: { light, dark, alt: "A five-minute discussion on handoffs with a ranked agenda, a decision and an action assigned to Gus." },
}];
