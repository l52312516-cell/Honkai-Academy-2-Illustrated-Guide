import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const catalogFile = path.join(root, "data", "catalog.json")
const defaultFile = "F:/360\u5b89\u5168\u6d4f\u89c8\u5668\u4e0b\u8f7d/\u5d29\u574f\u5b66\u56ed2.html"

function parseArgs(args) {
  const result = { file: defaultFile, noImages: false }
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--file") result.file = args[++index]
    else if (args[index] === "--no-images") result.noImages = true
    else if (args[index] === "--help") {
      console.log("node scripts/import-moegirl-html.mjs [--file path] [--no-images]")
      process.exit(0)
    }
  }
  return result
}

const options = parseArgs(process.argv.slice(2))
const html = await fs.readFile(options.file, "utf8")
const markers = [...html.matchAll(/<div class="TabLabelText">([\s\S]*?)<\/div>/g)]
const ignored = /^(?:常规图标|LOGO)/
const imageExtension = url => String(url).match(/\.(png|jpe?g|webp)(?:!|\?|$)/i)?.[1]?.replace("jpeg", "jpg") || "png"
const cleanText = value => String(value || "").replace(/<[^>]+>/g, " ").replace(/&#91;|&#93;|&nbsp;/g, " ").replace(/\s+/g, " ").trim()

const records = []
for (let index = 0; index < markers.length; index++) {
  const marker = markers[index]
  const block = html.slice(marker.index, markers[index + 1]?.index ?? html.length)
  const name = cleanText(marker[1])
  const imageUrl = block.match(/<img\b[^>]*\bsrc="([^"]+)"/i)?.[1] || ""
  if (!name || ignored.test(name) || !imageUrl) continue
  const article = block.match(/href="([^\"]*%E5%B4%A9%E5%9D%8F%E5%AD%A6%E5%9B%AD2[^\"]*)"[^>]*title="[^"]*"/i)?.[1]
  records.push({ name, imageUrl, article })
}

const unique = [...new Map(records.map(record => [record.name, record])).values()]
const catalog = JSON.parse(await fs.readFile(catalogFile, "utf8"))
const entries = new Map((catalog.entries || []).map(entry => [entry.id, entry]))
let downloaded = 0
let failed = 0

for (const record of unique) {
  const sourceUrl = record.article
    ? new URL(decodeURIComponent(record.article), "https://mzh.moegirl.org.cn/").toString()
    : "https://mzh.moegirl.org.cn/崩坏学园2"
  const id = `moegirl-${crypto.createHash("sha1").update(sourceUrl + "#" + record.name).digest("hex").slice(0, 16)}`
  const entry = {
    id,
    type: "character",
    name: record.name,
    aliases: [record.name],
    rarity: "",
    description: "",
    sourceUrl,
    image: "",
  }
  if (!options.noImages) {
    const fileName = crypto.createHash("sha1").update(record.imageUrl).digest("hex") + "." + imageExtension(record.imageUrl)
    const relative = `img/character/${fileName}`
    const target = path.join(root, "resources", relative)
    try {
      await fs.access(target)
      entry.image = relative
    } catch {
      try {
        const response = await fetch(record.imageUrl, { signal: AbortSignal.timeout(30000) })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, Buffer.from(await response.arrayBuffer()))
        entry.image = relative
        downloaded++
      } catch (error) {
        failed++
        console.warn(`图片下载失败：${record.name} (${error.message})`)
      }
    }
  }
  entries.set(id, entry)
}

catalog.version = new Date().toISOString()
catalog.source = "teos2.fandom.com + mzh.moegirl.org.cn"
catalog.entries = [...entries.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, "zh-CN"))
await fs.writeFile(catalogFile, JSON.stringify(catalog, null, 2), "utf8")
console.log(`萌娘百科导入完成：${unique.length} 个角色，新增图片 ${downloaded} 张，图片失败 ${failed} 个，总计 ${catalog.entries.length} 条。`)
