import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const catalogFile = path.join(root, "data", "catalog.json")
const sourcesFile = path.join(root, "data", "catalog.sources.json")
const reportFile = path.join(root, "data", "catalog.build-report.json")

function parseArgs(args) {
  const result = { categories: [], pages: [], dryRun: false, noImages: false, replace: false, fullScan: undefined, limit: 0 }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--category") result.categories.push(args[++index])
    else if (arg === "--page") result.pages.push(args[++index])
    else if (arg === "--limit") result.limit = Number(args[++index] || 0)
    else if (arg === "--dry-run") result.dryRun = true
    else if (arg === "--no-images") result.noImages = true
    else if (arg === "--replace") result.replace = true
    else if (arg === "--full") result.fullScan = true
    else if (arg === "--no-full") result.fullScan = false
    else if (arg === "--help") {
      console.log("node scripts/build-catalog.mjs [--category 名称] [--page 图鉴页] [--full|--no-full] [--limit 数量] [--dry-run] [--no-images] [--replace]")
      process.exit(0)
    }
  }
  return result
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")) } catch { return fallback }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const options = parseArgs(process.argv.slice(2))
const sourceConfig = await readJson(sourcesFile, {})
const wikiApi = process.env.BH2_FANDOM_API || sourceConfig.wikiApi || "https://teos2.fandom.com/zh/api.php"
const defaultCategories = Array.isArray(sourceConfig.categories) ? sourceConfig.categories : []
const defaultPages = Array.isArray(sourceConfig.pages) ? sourceConfig.pages : []
const fullScanConfig = sourceConfig.fullScan || {}
const fullScan = options.fullScan ?? Boolean(fullScanConfig.enabled)
const categories = options.categories.length
  ? options.categories.filter(Boolean).map(name => ({ name, type: /武器|装备/i.test(name) ? "weapon" : "character" }))
  : defaultCategories
const pages = options.pages.length
  ? options.pages.filter(Boolean).map(name => ({ name, type: /武器|装备/i.test(name) ? "weapon" : "character" }))
  : defaultPages

if ((process.env.HTTPS_PROXY || process.env.HTTP_PROXY) && process.env.NODE_USE_ENV_PROXY !== "1") {
  console.warn("检测到代理环境变量；Node 24 请同时设置 NODE_USE_ENV_PROXY=1，才能让 fetch 使用该代理。")
}

function describeError(error) {
  const cause = error?.cause
  return [error?.message, cause?.code, cause?.message].filter(Boolean).join(" | ") || "未知网络错误"
}

async function fetchRemote(url, init = {}) {
  let lastError
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fetch(url, {
        ...init,
        headers: { "User-Agent": "bh2-plugin-catalog-builder/0.1", ...(init.headers || {}) },
        signal: AbortSignal.timeout(30000),
      })
    } catch (error) {
      lastError = error
      if (attempt < 3) await sleep(attempt * 1000)
    }
  }
  throw new Error(`网络请求失败，已重试 3 次: ${describeError(lastError)}`)
}

async function fetchJson(params) {
  const url = `${wikiApi}?${new URLSearchParams({ format: "json", origin: "*", ...params })}`
  const response = await fetchRemote(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const json = await response.json()
  if (json.error) throw new Error(`MediaWiki ${json.error.code || "error"}: ${json.error.info || "未知错误"}`)
  return json
}

function inferType(value, fallback = "weapon") {
  return /武器|装备|weapon/i.test(String(value)) ? "weapon" : fallback
}

function imageExtension(url) {
  const extension = String(url).match(/\.(png|jpe?g|webp)(?:\?|$)/i)?.[1]
  return extension ? `.${extension.toLowerCase().replace("jpeg", "jpg")}` : ".jpg"
}

async function downloadImage(url, type) {
  if (!url || options.noImages) return ""
  const name = crypto.createHash("sha1").update(url).digest("hex") + imageExtension(url)
  const relative = path.join("img", type, name).replaceAll("\\", "/")
  const target = path.join(root, "resources", relative)
  try {
    await fs.access(target)
    return relative
  } catch {}
  if (options.dryRun) return relative
  const response = await fetchRemote(url)
  if (!response.ok) throw new Error(`图片 HTTP ${response.status}`)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, Buffer.from(await response.arrayBuffer()))
  return relative
}

function extractAliases(title, extract) {
  const values = new Set([title])
  const match = String(extract || "").match(/(?:别名|别稱|昵称)\s*[:：]\s*([^\n。]{1,80})/i)
  if (match) for (const value of match[1].split(/[、,，/]/)) if (value.trim()) values.add(value.trim())
  return [...values]
}

function pageToEntry(page, type) {
  const title = String(page.title || "").replace(/^崩坏学园2[：:]/, "").trim()
  const imageUrl = page.original?.source || page.thumbnail?.source || ""
  return {
    id: `fandom-${page.pageid}`,
    type: inferType(`${type} ${title}`, type),
    name: title,
    aliases: extractAliases(title, page.extract),
    rarity: "",
    description: String(page.extract || "").replace(/\s+/g, " ").slice(0, 800),
    imageUrl,
    sourceUrl: `https://teos2.fandom.com/zh/wiki/${encodeURIComponent(title.replaceAll(" ", "_"))}`,
  }
}

async function fetchCategoryMembers(name) {
  const members = []
  let continuation = ""
  do {
    const params = {
      action: "query", list: "categorymembers", cmtitle: `Category:${name}`,
      cmtype: "page|subcat", cmlimit: "max",
    }
    if (continuation) params.cmcontinue = continuation
    const json = await fetchJson(params)
    members.push(...(json.query?.categorymembers || []))
    continuation = json.continue?.cmcontinue || ""
    if (continuation) await sleep(250)
  } while (continuation)
  return members
}

async function fetchCategory(category) {
  const result = []
  const maxDepth = Number(fullScanConfig.categoryDepth || 8)
  const queue = [{ name: category.name, depth: 0 }]
  const visited = new Set()

  while (queue.length) {
    const current = queue.shift()
    if (!current?.name || visited.has(current.name)) continue
    visited.add(current.name)
    const members = await fetchCategoryMembers(current.name)
    const pageTitles = members.filter(member => Number(member.ns) === 0 && member.title).map(member => member.title)

    for (let index = 0; index < pageTitles.length; index += 50) {
      const pages = await fetchPagesByTitles(pageTitles.slice(index, index + 50))
      result.push(...pages.map(page => ({ page, type: category.type })))
      await sleep(180)
    }

    if (current.depth < maxDepth) {
      for (const member of members) {
        if (Number(member.ns) !== 14 || !member.title) continue
        queue.push({ name: String(member.title).replace(/^Category:/i, ""), depth: current.depth + 1 })
      }
    }
    console.log(`分类扫描 ${category.name}: ${visited.size} 个分类，${result.length} 个页面`)
    await sleep(180)
  }
  return result
}

async function fetchPage(title, type) {
  const json = await fetchJson({
    action: "query", titles: title, prop: "extracts|pageimages", exintro: "1", explaintext: "1",
    piprop: "thumbnail|original", pithumbsize: "800",
  })
  return Object.values(json.query?.pages || {}).filter(page => page.missing === undefined).map(page => ({ page, type }))
}

function categoryTitles(page) {
  return (page.categories || []).map(category => String(category.title || "").replace(/^Category:/i, ""))
}

function templateTitles(page) {
  return (page.templates || []).map(template => String(template.title || "").replace(/^Template:/i, ""))
}

function isExcludedPage(title) {
  const value = String(title || "")
  const keywords = fullScanConfig.excludeKeywords || ["图鉴", "简表", "地图掉落装备", "装备强化"]
  return keywords.some(keyword => keyword && value.includes(keyword))
}

function fullScanType(page) {
  if (isExcludedPage(page.title)) return ""
  const labels = `${page.title || ""} ${categoryTitles(page).join(" ")} ${templateTitles(page).join(" ")}`
  const characterKeywords = fullScanConfig.characterKeywords || ["角色", "人物", "主角"]
  const weaponKeywords = fullScanConfig.weaponKeywords || ["武器", "装备", "服装", "衣服", "道具"]
  if (characterKeywords.some(keyword => labels.includes(keyword))) return "character"
  if (weaponKeywords.some(keyword => labels.includes(keyword))) return "weapon"
  return ""
}

async function fetchPagesByTitles(titles) {
  if (!titles.length) return []
  const json = await fetchJson({
    action: "query", titles: titles.join("|"), prop: "extracts|pageimages|categories|templates|images", exintro: "1", explaintext: "1",
    piprop: "thumbnail|original", pithumbsize: "800", cllimit: "max", tllimit: "max", imlimit: "1",
  })
  const pages = Object.values(json.query?.pages || {}).filter(page => page.missing === undefined)
  const imageTitles = [...new Set(pages.map(page => page.images?.[0]?.title).filter(Boolean))]
  if (imageTitles.length) {
    const imageJson = await fetchJson({
      action: "query", titles: imageTitles.join("|"), prop: "imageinfo", iiprop: "url", iiurlwidth: "800",
    })
    const imageInfo = new Map(Object.values(imageJson.query?.pages || {}).map(page => [page.title, page.imageinfo?.[0] || {}]))
    for (const page of pages) {
      if (page.original?.source || page.thumbnail?.source) continue
      const info = imageInfo.get(page.images?.[0]?.title)
      if (info?.url) {
        page.original = { source: info.url }
        page.thumbnail = { source: info.thumburl || info.url }
      }
    }
  }
  return pages
}

async function fetchAllCatalogPages() {
  const result = []
  const seenTitles = new Set()
  let continuation = ""
  do {
    const params = { action: "query", list: "allpages", apnamespace: "0", aplimit: "max" }
    if (continuation) params.apcontinue = continuation
    const json = await fetchJson(params)
    for (const page of json.query?.allpages || []) {
      if (page?.title) seenTitles.add(page.title)
    }
    continuation = json.continue?.apcontinue || ""
    if (continuation) await sleep(250)
  } while (continuation)

  const titles = [...seenTitles]
  scanStats.allPages = titles.length
  for (let index = 0; index < titles.length; index += 50) {
    const batch = titles.slice(index, index + 50)
    try {
      const records = await fetchPagesByTitles(batch)
      for (const page of records) {
        const type = fullScanType(page)
        if (type) {
          scanStats.matchedPages++
          result.push({ page, type })
        } else {
          scanStats.unclassifiedPages++
        }
      }
    } catch (error) {
      failures.push({ source: `全页扫描 ${index + 1}-${index + batch.length}`, error: error.message })
    }
    if ((index + batch.length) % 500 === 0 || index + batch.length === titles.length) {
      console.log(`全页扫描 ${Math.min(index + batch.length, titles.length)}/${titles.length}`)
    }
    await sleep(180)
  }
  return result
}

async function fetchIndexLinks(indexPage) {
  const result = []
  const maxDepth = Number(fullScanConfig.indexDepth || 6)
  const queue = [{ title: indexPage.name, depth: 0 }]
  const visited = new Set()
  const isIndexPage = title => /图鉴(?:\s*\([^)]*\))?$/.test(String(title))

  while (queue.length) {
    const current = queue.shift()
    if (!current?.title || visited.has(current.title)) continue
    visited.add(current.title)
    const json = await fetchJson({ action: "parse", page: current.title, prop: "links" })
    const links = Array.isArray(json.parse?.links) ? json.parse.links : []
    const titles = [...new Set(links
      .filter(link => Number(link.ns) === 0 && link["*"] && link["*"] !== current.title)
      .map(link => String(link["*"])))
    ]
    const entryTitles = []
    for (const title of titles) {
      if (isIndexPage(title)) {
        if (current.depth < maxDepth) queue.push({ title, depth: current.depth + 1 })
      } else entryTitles.push(title)
    }
    for (let index = 0; index < entryTitles.length; index += 50) {
      try {
        const records = await fetchPagesByTitles(entryTitles.slice(index, index + 50))
        result.push(...records.map(page => ({ page, type: indexPage.type })))
      } catch (error) {
        failures.push({ source: `${current.title} ${index + 1}-${Math.min(index + 50, entryTitles.length)}`, error: error.message })
      }
      await sleep(180)
    }
    console.log(`索引扫描 ${indexPage.name}: ${visited.size} 个图鉴页，${result.length} 个页面`)
    await sleep(180)
  }
  return result
}

const failures = []
const discovered = []
const scanStats = { allPages: 0, matchedPages: 0, unclassifiedPages: 0 }
for (const category of categories) {
  try { discovered.push(...(await fetchCategory(category))) }
  catch (error) { failures.push({ source: `Category:${category.name}`, error: error.message }) }
}
for (const indexPage of pages) {
  try { discovered.push(...(await fetchIndexLinks(indexPage))) }
  catch (error) { failures.push({ source: indexPage.name, error: error.message }) }
}
if (fullScan) {
  try { discovered.push(...(await fetchAllCatalogPages())) }
  catch (error) { failures.push({ source: "全页扫描", error: error.message }) }
}

const uniqueDiscovered = [...new Map(
  discovered
    .filter(({ page }) => page?.pageid && page?.title && page.missing === undefined)
    .map(item => [item.page.pageid, item]),
).values()]

const existing = options.replace ? [] : (await readJson(catalogFile, { entries: [] })).entries || []
const retained = fullScan
  ? existing.filter(entry => !isExcludedPage(entry.name) && !String(entry.id || "").startsWith("sample-"))
  : existing
const entries = new Map(retained.map(entry => [entry.id, entry]))
let processed = 0
for (const { page, type } of uniqueDiscovered) {
  if (isExcludedPage(page.title)) continue
  if (options.limit && processed >= options.limit) break
  const entry = pageToEntry(page, type)
  try { entry.image = await downloadImage(entry.imageUrl, entry.type) }
  catch (error) { failures.push({ source: entry.name, error: error.message }); entry.image = "" }
  delete entry.imageUrl
  entries.set(entry.id, entry)
  processed++
  if (processed % 10 === 0) console.log(`已处理 ${processed}/${uniqueDiscovered.length}`)
  await sleep(120)
}

const output = {
  version: new Date().toISOString(),
  source: "teos2.fandom.com",
  entries: [...entries.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, "zh-CN")),
}
const report = { generatedAt: output.version, discovered: uniqueDiscovered.length, processed, totalEntries: output.entries.length, scanStats, failures }
if (!options.dryRun) {
  await fs.mkdir(path.dirname(catalogFile), { recursive: true })
  await fs.writeFile(catalogFile, JSON.stringify(output, null, 2), "utf8")
  await fs.writeFile(reportFile, JSON.stringify(report, null, 2), "utf8")
}
console.log(`图鉴构建完成：本次 ${processed} 条，总计 ${output.entries.length} 条，失败 ${failures.length} 条。`)
if (failures.length) console.log(`失败报告：${reportFile}`)
