import { readFileSync } from "node:fs";
import type { Plugin } from "esbuild";
const source = readFileSync("src/components/email/unified-from-picker.module.css", "utf8");
const classes = Object.fromEntries([...source.matchAll(/\.([A-Za-z][\w-]*)/g)].map(match => [match[1], `from-${match[1]}`]));
export const fromPickerCss = source.replace(/\.([A-Za-z][\w-]*)/g, ".from-$1");
export const fromPickerPlugin: Plugin = { name: "from-picker-css", setup(builder) {
  builder.onLoad({ filter: /unified-from-picker\.module\.css$/ }, () => ({ contents: `export default ${JSON.stringify(classes)}`, loader: "js" }));
} };
