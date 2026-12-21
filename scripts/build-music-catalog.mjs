import { copyFile, mkdir, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const sourceDir = join(rootDir, "shared-music");
const publicMusicDir = join(rootDir, "public", "shared-music");
const catalogPath = join(publicMusicDir, "catalog.json");

const MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_EXT = new Set([".con", ".rb3con"]);
const r2PublicUrl = (process.env.VITE_R2_PUBLIC_URL || process.env.R2_PUBLIC_URL || "").trim().replace(/\/+$/, "");

function slugifyStem(stem) {
  const cleaned = stem
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "track";
}

function slugifyFilename(filename) {
  const ext = extname(filename).toLowerCase();
  const stem = filename.slice(0, filename.length - ext.length);
  return { stem: slugifyStem(stem), ext };
}

async function collectPackages(dir) {
  const found = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return found;
    throw error;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await collectPackages(fullPath)));
    } else if (entry.isFile() && SUPPORTED_EXT.has(extname(entry.name).toLowerCase())) {
      found.push(fullPath);
    }
  }
  return found;
}

async function renameCaseSafe(fromPath, toPath) {
  if (fromPath === toPath) return;
  if (fromPath.toLowerCase() === toPath.toLowerCase()) {
    const tmpPath = `${fromPath}.renametmp-${Date.now()}`;
    await rename(fromPath, tmpPath);
    await rename(tmpPath, toPath);
  } else {
    await rename(fromPath, toPath);
  }
}

async function main() {
  await mkdir(publicMusicDir, { recursive: true });
  const files = await collectPackages(sourceDir);
  if (!files.length) {
    try {
      await stat(catalogPath);
      console.log("catalog: no .con files found in shared-music/; keeping existing public/shared-music/catalog.json");
      return;
    } catch {
      await writeFile(catalogPath, "[]\n", "utf8");
      console.log("catalog: no .con files found in shared-music/; wrote empty catalog.json");
      return;
    }
  }

  // First pass: determine collision-free URL-safe slug names.
  const usedFlatNames = new Set();
  const usedDirNames = new Map();
  const planned = [];
  for (const filePath of files) {
    const dir = dirname(filePath);
    const currentName = relative(dir, filePath);
    const { stem, ext } = slugifyFilename(currentName);

    let candidate = `${stem}${ext}`;
    let counter = 2;
    while (usedFlatNames.has(candidate.toLowerCase())) {
      candidate = `${stem}-${counter}${ext}`;
      counter++;
    }
    usedFlatNames.add(candidate.toLowerCase());

    const dirSet = usedDirNames.get(dir) ?? new Set();
    let targetName = candidate;
    let dirCounter = 2;
    while (dirSet.has(targetName.toLowerCase())) {
      targetName = `${stem}-${dirCounter}${ext}`;
      dirCounter++;
    }
    dirSet.add(targetName.toLowerCase());
    usedDirNames.set(dir, dirSet);

    planned.push({ filePath, dir, currentName, targetName, targetPath: join(dir, targetName) });
  }

  // Second pass: rename on disk when needed (using temp names for swap safety).
  let renamedCount = 0;
  const toRename = planned.filter(item => item.filePath !== item.targetPath);
  if (toRename.length) {
    const staged = [];
    for (const item of toRename) {
      const tmpPath = join(item.dir, `.wf-slug-tmp-${renamedCount}-${item.targetName}`);
      await rename(item.filePath, tmpPath);
      staged.push({ ...item, tmpPath });
      renamedCount++;
    }
    for (const item of staged) {
      await renameCaseSafe(item.tmpPath, item.targetPath);
      item.filePath = item.targetPath;
    }
  }

  // Third pass: generate catalog.json (and copy <25 MiB files locally only when R2 URL is unset).
  const catalog = [];
  let copiedCount = 0;
  let skippedLargeCount = 0;

  for (const item of planned) {
    const slugFile = item.targetName;
    if (r2PublicUrl) {
      catalog.push(`${r2PublicUrl}/${encodeURIComponent(slugFile)}`);
      continue;
    }

    const info = await stat(item.targetPath);
    if (info.size >= MAX_PAGES_FILE_BYTES) {
      skippedLargeCount++;
      continue;
    }

    const destPath = join(publicMusicDir, slugFile);
    let needsCopy = true;
    try {
      const destInfo = await stat(destPath);
      if (destInfo.size === info.size) needsCopy = false;
    } catch {
      // Destination does not exist yet.
    }
    if (needsCopy) {
      await copyFile(item.targetPath, destPath);
      copiedCount++;
    }
    catalog.push(`/shared-music/${slugFile}`);
  }

  catalog.sort((a, b) => a.localeCompare(b));
  await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");

  const mode = r2PublicUrl ? `R2 (${r2PublicUrl})` : `local fallback (copied ${copiedCount}, skipped ${skippedLargeCount} >= 25 MiB)`;
  console.log(`catalog: ${catalog.length} tracks written to ${relative(rootDir, catalogPath).split(sep).join("/")} (${renamedCount} renamed) [${mode}]`);
}

main().catch(error => {
  console.error("Failed to build music catalog:", error);
  process.exit(1);
});
