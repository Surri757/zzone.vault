// 把 Paymory 网页版同步进本站的静态目录：public/paymory/
// 用法：node scripts/sync-paymory.mjs            （默认源 ../paymory/web）
//       PAYMORY_WEB=D:/paymory/web node scripts/sync-paymory.mjs
// Paymory 是纯静态应用（原生 HTML/CSS/JS，相对路径），放在 public 下即可在 /paymory/ 独立运行，
// 它的 Service Worker 作用域是 ./，不会影响本站其它路由。
import { cp, rm, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const src = path.resolve(process.env.PAYMORY_WEB || path.join(root, "..", "paymory", "web"));
const dest = path.join(root, "public", "paymory");

if (!existsSync(path.join(src, "index.html"))) {
  console.error("找不到 Paymory 的 index.html：", src);
  process.exit(1);
}
await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
await cp(src, dest, { recursive: true, filter: (from) => !/[\\/]\.mimosa([\\/]|$)/.test(from) && !/[\\/]node_modules([\\/]|$)/.test(from) });

let files = 0;
let bytes = 0;
async function walk(dir) {
  for (const name of await readdir(dir)) {
    const p = path.join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) await walk(p);
    else { files += 1; bytes += s.size; }
  }
}
await walk(dest);
console.log(`已同步 ${files} 个文件，${(bytes / 1048576).toFixed(1)} MB → ${path.relative(root, dest)}`);
