import { generateGuestHookTypes } from "../src/index.js";

generateGuestHookTypes({
  protocol: 1,
  hooks: [{ export: "export_csv", typeName: "ExportCSV", input: "string", output: "string", optional: true }],
});
