import { mappingDraft } from './mapping.js'

/** IndexedDB 只记住网页获准访问的目录。 */
const database = 'ts-ui-mapping-web-file-workspace'
const storeName = 'directories'
const directoryKey = 'rules'

/** 检查浏览器是否具备直接读写所选目录的能力。 */
export const supportsRuleDirectory = () => globalThis.isSecureContext && typeof globalThis.showDirectoryPicker === 'function'

/**
 * 在独立的设置对象仓库中读取或更新目录句柄。
 * @param handle 传入句柄时保存，省略时读取。
 * @returns 上次选择的目录句柄。
 */
export const directorySetting = async (handle) => {
  /** 每次操作结束后关闭 IndexedDB 连接。 */
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, handle ? 'readwrite' : 'readonly')
      const store = transaction.objectStore(storeName)
      const request = handle ? store.put(handle, directoryKey) : store.get(directoryKey)
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

/** 直接通过用户点击打开系统目录选择器。 */
export const pickRuleDirectory = () => globalThis.showDirectoryPicker({ id: 'ts-ui-mapping-rules', mode: 'readwrite' })

/**
 * 解析一个磁盘规则文件并核对映射组结构。
 * @param text 原始 JSON 文件内容。
 * @returns 已校验的规则组。
 */
export const parseRuleFile = (text) => {
  /** 兼容 UTF-8 BOM 和旧文件的可选规则列表。 */
  let group
  try {
    group = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('JSON 格式无效。')
  }
  mappingDraft(group)
  return group
}

/**
 * 读取文件的当前实际内容，作为写入前的比较依据。
 * @param directory 已授权的目录。
 * @param name 文件名。
 * @returns 文件内容及其句柄，文件缺失时返回 null。
 */
export const readRuleFile = async (directory, name) => {
  try {
    /** 获取句柄时不创建文件。 */
    const handle = await directory.getFileHandle(name)
    return { name: handle.name, handle, text: await (await handle.getFile()).text() }
  } catch (error) {
    if (error.name === 'NotFoundError') return null
    throw error
  }
}

/**
 * 读取所选目录中的 JSON，逐个记录损坏或名称不一致的文件。
 * @param directory 已授权的目录。
 * @returns 侧栏条目。
 */
export const listRuleFiles = async (directory) => {
  /** 规则文件只在所选目录的第一层。 */
  const files = []
  for await (const handle of directory.values()) {
    if (handle.kind !== 'file' || !/\.json$/i.test(handle.name)) continue
    try {
      const group = parseRuleFile(await (await handle.getFile()).text())
      if (handle.name !== `${group.id}.json`) throw new Error('文件名与规则标识不一致。')
      files.push({ name: handle.name, group })
    } catch (error) {
      files.push({ name: handle.name, error: error.message })
    }
  }
  return files.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN', { numeric: true }))
}

/**
 * 在目录中保存规则，并核对确认覆盖后文件是否又有变化。
 * @param directory 已授权的目录。
 * @param group 准备写入的规则组。
 * @param expected 确认写入时的文件内容，新文件使用 null。
 * @returns 保存结果，文件在确认后被修改时返回 null。
 */
export const writeRuleFile = async (directory, group, expected) => {
  /** 文件名与迁移器使用的规则标识一致。 */
  const name = `${group.id}.json`
  const text = `${JSON.stringify(group, null, 2)}\n`

  /** 浏览器在关闭写入流时提交完整内容。 */
  const write = async () => {
    const current = await readRuleFile(directory, name)
    if ((current?.text ?? null) !== expected || (current && current.name !== name)) return null
    const handle = current?.handle ?? (await directory.getFileHandle(name, { create: true }))
    try {
      const writable = await handle.createWritable()
      try {
        await writable.write(text)
        await writable.close()
      } catch (error) {
        await writable.abort().catch(() => {})
        throw error
      }
    } catch (error) {
      if (!current) {
        /** 清理本次创建后未写入成功的空文件。 */
        const empty = await readRuleFile(directory, name).catch(() => null)
        if (empty?.text === '') await directory.removeEntry(name).catch(() => {})
      }
      throw error
    }
    return { name, text, group }
  }

  /** 同一站点的多个标签页按文件名依次提交写入。 */
  return globalThis.navigator?.locks ? globalThis.navigator.locks.request(`ts-ui-mapping-web:write:${name}`, write) : write()
}

/**
 * 为同名规则分配可用的副本标识。
 * @param directory 已授权的目录。
 * @param id 原始的规则标识。
 * @returns 符合迁移器命名规则的未占用标识。
 */
export const nextCopyId = async (directory, id) => {
  for (let version = 1; ; version++) {
    /** 保留完整后缀及规则标识的 80 字符限制。 */
    const suffix = version === 1 ? '-copy' : `-copy-${version}`
    const copy = id.slice(0, 80 - suffix.length).replace(/-+$/, '') + suffix
    if (!(await readRuleFile(directory, `${copy}.json`))) return copy
  }
}
