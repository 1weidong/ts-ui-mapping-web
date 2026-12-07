/** 旧版草稿只从原有的浏览器键中读取。 */
const storagePrefix = 'ts-ui-mapping-web:pair-draft:1:'

/**
 * 检查旧记录是否包含可打开的编辑字段。
 * @param group 浏览器存储中的旧草稿组。
 * @returns 是否可在编辑器中恢复。
 */
const isLegacyGroup = (group) => {
  if (typeof group?.source !== 'string' || typeof group.target !== 'string') return false
  const { draft } = group
  return (
    typeof draft?.id === 'string' &&
    typeof draft.label === 'string' &&
    typeof draft.reference === 'string' &&
    ['props', 'defaults', 'slots', 'events'].every(
      (kind) => Array.isArray(draft[kind]) && draft[kind].every((row) => row && typeof row === 'object' && !Array.isArray(row)),
    )
  )
}

/**
 * 读取能够恢复的旧草稿，保留原始记录以便确认迁移后清理。
 * @returns 按最近编辑时间排列的旧草稿。
 */
export const readLegacyDrafts = () => {
  try {
    /** 未经确认的旧记录继续保存在原处。 */
    const entries = []
    for (let index = 0; index < localStorage.length; index++) {
      /** 只访问这个网站以前使用的草稿键。 */
      const key = localStorage.key(index)
      if (!key?.startsWith(storagePrefix)) continue
      const text = localStorage.getItem(key)
      try {
        /** 旧版按示例标识和组件库版本记录每个组件对。 */
        const { scope, group } = JSON.parse(text)
        const [demo, tsVersion, tdVersion] = JSON.parse(scope)
        if (!isLegacyGroup(group) || typeof tsVersion !== 'string' || typeof tdVersion !== 'string') continue
        entries.push({ key, text, group, demo, tsVersion, tdVersion })
      } catch {
        continue
      }
    }
    return entries.sort((left, right) => (right.group.updatedAt ?? 0) - (left.group.updatedAt ?? 0))
  } catch {
    return []
  }
}

/**
 * 文件成功写入后清除与本次迁移一致的旧记录。
 * @param entry 开始迁移时读取的原记录。
 */
export const removeLegacyDraft = (entry) => {
  /** 保留从其它旧版页面上刚刚更新的数据。 */
  if (localStorage.getItem(entry.key) === entry.text) localStorage.removeItem(entry.key)
}
