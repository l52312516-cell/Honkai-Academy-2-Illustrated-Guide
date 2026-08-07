import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const catalogFile = path.join(root, "data", "catalog.json")
const manifestFile = path.join(root, "manifest.json")
const releaseDir = path.join(root, "release")
const archiveFile = path.join(releaseDir, "Honkai-Academy-2-Illustrated-Guide.zip")
const catalogBuffer = await fs.readFile(catalogFile)
const catalog = JSON.parse(catalogBuffer.toString("utf8"))
if (!Array.isArray(catalog.entries) || !catalog.entries.length) throw new Error("catalog.json 没有有效条目")

const now = new Date()
const manifest = {
  schemaVersion: 1,
  version: now.toISOString().slice(0, 10).replaceAll("-", "."),
  generatedAt: now.toISOString(),
  catalog: "data/catalog.json",
  resourceRoot: "resources",
  entries: catalog.entries.length,
  catalogSha256: crypto.createHash("sha256").update(catalogBuffer).digest("hex"),
}
await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2) + "\n", "utf8")
await fs.mkdir(releaseDir, { recursive: true })
await fs.rm(archiveFile, { force: true })
const result = spawnSync("tar", ["-a", "-cf", archiveFile, "-C", root, "manifest.json", "data/catalog.json", "resources/img"], {
  stdio: "inherit",
})
if (result.error) throw result.error
if (result.status !== 0) throw new Error(`tar 打包失败: ${result.status}`)
const stat = await fs.stat(archiveFile)
console.log(`图鉴发布包已生成：${archiveFile} (${stat.size} bytes, ${manifest.entries} entries)`)
