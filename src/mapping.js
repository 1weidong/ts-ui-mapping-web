import { attributeName, packages, scalarKind } from './catalog.js'

/** 三种接口使用相同的选择和覆盖规则。 */
export const memberKinds = { props: '属性', slots: '插槽', events: '事件' }

/** 网页保存使用与本地迁移器相同的映射组格式。 */
const schemaVersion = 1
const componentSchemaVersion = 2
const replacementSchemaVersion = 3
const replacementDefaultsSchemaVersion = 4

/**
 * 检查映射组标识能否作为本地规则文件名。
 * @param id 映射组标识。
 * @returns 是否与迁移器的命名规则一致。
 */
const isMappingId = (id) => typeof id === 'string' && id.length <= 80 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)

/**
 * 判断字面量是否符合已解析的属性契约。
 * @param prop 来源或目标属性。
 * @param value 待校验的 JSON 标量。
 * @returns 属性是否接受该值。
 */
export const acceptsValue = (prop, value) =>
  Boolean(
    scalarKind(value) &&
    (prop.values.length ? prop.values.some((item) => Object.is(item, value)) : prop.kinds.includes(scalarKind(value))),
  )

/**
 * 判断目标属性是否有可以直接配置的字面量。
 * @param prop 目标属性。
 * @returns 能否添加补值或值映射。
 */
export const supportsLiteral = (prop) =>
  Boolean(prop?.values.length || prop?.kinds.some((kind) => ['string', 'boolean', 'number', 'null'].includes(kind)))

/** 返回属性所有可穷举的值，使用编辑控件所需的 JSON 文本。 */
export const literalOptions = (prop) => {
  if (!prop) return []
  const { values, kinds } = prop
  if (values.length) return [...new Set(values.map((value) => JSON.stringify(value)))]
  if (!kinds.every((kind) => kind === 'boolean' || kind === 'null')) return []
  return [...(kinds.includes('boolean') ? ['false', 'true'] : []), ...(kinds.includes('null') ? ['null'] : [])]
}

/**
 * 判断值类型能否从源属性原样流向目标属性。
 * @param from 源属性。
 * @param to 目标属性。
 * @returns 是否可以采用同名转发建议。
 */
const canForward = (from, to) =>
  from.values.length
    ? from.values.every((value) => acceptsValue(to, value))
    : from.kinds.length > 0 && !to.values.length && from.kinds.every((kind) => kind !== 'unknown' && to.kinds.includes(kind))

/**
 * 将编辑控件的文本解释为规则组所需的 JSON 字面量。
 * @param raw 用户输入或下拉项的值。
 * @param prop 属性类型。
 * @returns 已解析的数据。
 */
const readValue = (raw, prop) => {
  if (!raw?.trim()) throw new Error('请填写值')
  /** 单一字符串类型允许直接填写文本，并支持双引号表示空字符串。 */
  const textOnly = !prop.values.length && prop.kinds.length === 1 && prop.kinds[0] === 'string'
  /** 其它属性使用 JSON 区分布尔值、数字和字符串。 */
  const value = textOnly && !raw.trimStart().startsWith('"') ? raw : JSON.parse(raw)
  if (!scalarKind(value)) throw new Error('请选择文本、数字、布尔值或 null')
  return Object.is(value, -0) ? 0 : value
}

/**
 * 校验表单中的属性值，并附上可定位的错误。
 * @param raw 编辑中的值。
 * @param prop 对应的属性。
 * @param description 规则中的位置。
 * @param allowUnresolved 是否接受类型未知的源值。
 * @returns 可保存的 JSON 标量。
 */
const checkedValue = (raw, prop, description, allowUnresolved = false) => {
  /** 解析错误定位到对应的映射条件或补值。 */
  let value
  try {
    value = readValue(raw, prop)
  } catch {
    throw new Error(`${description}需要填写有效的值。`)
  }
  if (!(allowUnresolved && !prop.values.length && !prop.kinds.length) && !acceptsValue(prop, value)) {
    throw new Error(`${description}不接受 ${JSON.stringify(value)}。`)
  }
  return value
}

/** 以同一份校验规则将有效源值转为下拉项的键。 */
export const sourceValueKey = (raw, prop) => {
  try {
    return JSON.stringify(checkedValue(raw, prop, prop.name, true))
  } catch {
    return undefined
  }
}

/** 按模板属性名收集已用于替换组件的源值。 */
export const reservedSourceValues = (rows, source) => {
  const reserved = new Map()
  const props = new Map(source.props.map((prop) => [prop.name, prop]))
  for (const row of rows) {
    if (row.mode !== 'replace') continue
    const prop = props.get(row.from)
    if (!prop) continue
    const keys = reserved.get(prop.attribute) ?? new Set()
    for (const { from } of row.entries ?? []) {
      const key = sourceValueKey(from, prop)
      if (key !== undefined) keys.add(key)
    }
    reserved.set(prop.attribute, keys)
  }
  return reserved
}

/** 替换命中的值暂时退出常规映射，取消替换时可恢复当前编辑内容。 */
export const availableValueEntries = (row, prop, reserved) => {
  const entries = row.entries ?? []
  if (!reserved?.size || !['map', 'omit'].includes(row.mode)) return entries
  return entries.filter(({ from }) => !reserved.has(sourceValueKey(from, prop)))
}

/**
 * 生成已明确确认的弃用规则。
 * @param row 编辑中的规则。
 * @param description 规则位置。
 * @returns 可导出的弃用规则。
 */
const discard = (row, description) => {
  if (!row.reason.trim() || !row.confirmed) throw new Error(`${description}需要填写弃用原因并确认。`)
  return { from: row.from, mode: 'discard', reason: row.reason.trim(), confirmed: true }
}

/**
 * 校验一类接口的名称、唯一性和规则内容。
 * @param rows 界面中的原始规则。
 * @param kind 接口类别。
 * @param source 源组件。
 * @param target 目标组件。
 * @param catalog 可用的组件接口目录。
 * @param reserved 已用于替换组件的源值。
 * @returns 可导出的接口映射。
 */
const serializeMembers = (rows, kind, source, target, catalog, reserved = kind === 'props' ? reservedSourceValues(rows, source) : null) => {
  /** 属性按最终模板属性名占用，插槽和事件按公开名称占用。 */
  const fromKeys = new Set()
  const toKeys = new Set()
  const replacementValues = new Map()

  return rows.map((row, index) => {
    /** 用户可以定位需要补齐的规则。 */
    const description = `${memberKinds[kind]}规则 ${index + 1}`
    /** 校验源名称来自选中的组件。 */
    const from = source[kind].find(({ name }) => name === row.from)
    if (!from) throw new Error(`${description}需要选择源${memberKinds[kind]}。`)
    /** 属性别名可能对应同一个模板属性。 */
    const fromKey = from.attribute ?? from.name
    const replaces = kind === 'props' && row.mode === 'replace'
    const taken = reserved?.get(fromKey)
    const entries = availableValueEntries(row, from, taken)
    if (taken?.size && !entries.length && ['map', 'omit'].includes(row.mode)) {
      const options = literalOptions(from)
      if (row.entries?.length || (options.length && options.every((value) => taken.has(value)))) return null
    }
    if (!replaces) {
      if (fromKeys.has(fromKey)) throw new Error(`源${memberKinds[kind]} ${from.name} 已有映射。`)
      fromKeys.add(fromKey)
    }
    if (row.mode === 'discard') return discard(row, `${description}（${from.name}）`)

    if (kind === 'props' && ['omit', 'component', 'replace'].includes(row.mode)) {
      const omit = row.mode === 'omit'
      const condition = omit ? '省略条件' : '组件替换条件'
      if (omit && (!row.reason.trim() || !entries.length)) {
        throw new Error(`省略 ${from.name} 时需要填写原因和对应的旧值。`)
      }
      if (!entries.length) throw new Error(`请为 ${from.name} 选择触发组件替换的源值。`)
      /** 条件值保留原本的 JSON 类型。 */
      const values = entries.map((entry) => checkedValue(entry.from, from, `${from.name} 的${condition}`, true))
      if (new Set(values).size !== values.length) throw new Error(`${from.name} 的${condition}包含重复值。`)
      if (replaces) {
        const replacement = catalog?.components.find(({ name, side }) => side === 'target' && name === row.to)
        if (!replacement) {
          throw new Error(`请为 ${from.name} 的替换条件选择目标组件。`)
        }
        const used = replacementValues.get(fromKey) ?? new Set()
        for (const value of values) {
          if (used.has(value)) throw new Error(`${from.name} 的源值 ${JSON.stringify(value)} 已配置组件替换。`)
          used.add(value)
        }
        replacementValues.set(fromKey, used)
        const defaults = serializeDefaults(row.defaults ?? [], replacement)
        return { from: from.name, mode: 'replace', target: row.to, values, ...(defaults.length ? { defaults } : {}) }
      }
      return { from: from.name, mode: row.mode, values, ...(omit ? { reason: row.reason.trim() } : {}) }
    }

    /** 目标接口必须在当前目标组件的快照中。 */
    const to = target[kind].find(({ name }) => name === row.to)
    if (!to || (kind !== 'props' && !/^[\w-]+(?::[\w-]+)*$/.test(to.name))) {
      throw new Error(`${description}需要选择可用的目标${memberKinds[kind]}。`)
    }
    /** 一个目标接口只能收到一条对应映射。 */
    const toKey = to.attribute ?? to.name
    if (toKeys.has(toKey)) throw new Error(`目标${memberKinds[kind]} ${to.name} 已有映射。`)
    toKeys.add(toKey)
    if (kind !== 'props') return { from: from.name, to: to.name }
    if (row.mode === 'forward') return { from: from.name, to: to.name, mode: 'forward' }
    if (!entries.length) throw new Error(`请添加 ${from.name} 的值映射。`)

    /** 同一个源值只能指向一个目标值。 */
    const values = entries.map((entry) => ({
      from: checkedValue(entry.from, from, `${from.name} 的源值`, true),
      to: checkedValue(entry.to, to, `${to.name} 的目标值`),
    }))
    if (new Set(values.map((entry) => entry.from)).size !== values.length) {
      throw new Error(`${from.name} 的值映射包含重复源值。`)
    }
    return { from: from.name, to: to.name, mode: 'map', values }
  }).filter(Boolean)
}

/**
 * 校验补值的目标、唯一性和字面量。
 * @param rows 目标补值草稿。
 * @param target 目标组件。
 * @returns 可导出的补值列表。
 */
const serializeDefaults = (rows, target) => {
  /** 补值可用于同一个映射目标的兜底。 */
  const defaultKeys = new Set()
  /** 同一补值目标在列表中只能出现一次。 */
  return rows.map((row, index) => {
    /** 补值只写入目标组件支持的属性。 */
    const prop = target.props.find(({ name }) => name === row.prop)
    if (!prop) throw new Error(`补值 ${index + 1} 需要选择目标属性。`)
    if (defaultKeys.has(prop.attribute)) throw new Error(`目标属性 ${prop.name} 已有补值。`)
    defaultKeys.add(prop.attribute)
    return { prop: prop.name, value: checkedValue(row.value, prop, `补值 ${prop.name}`) }
  })
}

/**
 * 统计某类接口已完成的规则和可配置的接口数。
 * @param kind 规则分类。
 * @param rows 该分类的草稿行。
 * @param source 源组件。
 * @param target 目标组件。
 * @param catalog 可用的组件接口目录。
 * @returns 已配置和总数。
 */
export const ruleCoverage = (kind, rows, source, target, catalog) => {
  /** 补值的范围与下拉框一致，其余分类以源接口为准。 */
  const isDefault = kind === 'defaults'
  const members = isDefault ? target.props.filter(supportsLiteral) : source[kind]
  /** 同一个模板接口只计算一次。 */
  const keys = new Map(members.map((member) => [member.name, member.attribute ?? member.name]))
  const configured = new Set()
  const reserved = kind === 'props' ? reservedSourceValues(rows, source) : null

  for (const row of rows) {
    try {
      /** 复用导出校验，单条未完成规则不会影响其它规则的计数。 */
      const [rule] = isDefault ? serializeDefaults([row], target) : serializeMembers([row], kind, source, target, catalog, reserved)
      if (rule) configured.add(keys.get(isDefault ? rule.prop : rule.from))
    } catch {
      continue
    }
  }
  return { configured: configured.size, total: members.length }
}

/**
 * 生成能直接交给本地编辑器导入的规则组。
 * @param draft 在浏览器中编辑的草稿。
 * @param catalog 当前版本的组件接口。
 * @param source 源组件。
 * @param target 目标组件。
 * @returns 通过网页校验的映射组。
 */
export const serializeGroup = (draft, catalog, source, target) => {
  if (!source || !target) throw new Error('请选择源组件和目标组件。')
  /** 组标识也用作 JSON 文件名。 */
  const id = draft.id.trim()
  if (!isMappingId(id)) {
    throw new Error('标识须以小写字母开头，仅使用小写字母、数字和连字符，最多 80 字符。')
  }
  /** 组名称用于本地映射组列表。 */
  const label = draft.label.trim()
  if (!label) throw new Error('请填写规则组名称。')

  /** 补值与接口映射使用各自的校验。 */
  const defaults = serializeDefaults(draft.defaults, target)
  const props = serializeMembers(draft.props, 'props', source, target, catalog)
  const hasReplacementDefaults = props.some((row) => row.mode === 'replace' && row.defaults?.length)
  const hasReplacements = props.some(({ mode }) => mode === 'replace')
  const hasGroupCondition = props.some(({ mode }) => mode === 'component')
  if (hasReplacements && hasGroupCondition) throw new Error('请将旧的整组替换条件改为可选择目标组件的规则。')

  return {
    schemaVersion: hasReplacementDefaults
      ? replacementDefaultsSchemaVersion
      : hasReplacements
        ? replacementSchemaVersion
        : hasGroupCondition
          ? componentSchemaVersion
          : schemaVersion,
    id,
    label,
    source: source.name,
    target: target.name,
    ...(draft.reference ? { reference: draft.reference } : {}),
    versions: { ...catalog.versions },
    props,
    defaults,
    slots: serializeMembers(draft.slots, 'slots', source, target),
    events: serializeMembers(draft.events, 'events', source, target),
  }
}

/**
 * 将映射组中的字面量还原成浏览器编辑框使用的文本。
 * @param value 映射 JSON 中的原始值。
 * @returns 保留原始类型的字面量文本。
 */
const editorValue = (value) => {
  if (!scalarKind(value)) throw new Error('映射组的值必须是文本、数字、布尔值或 null。')
  return JSON.stringify(value)
}

const restoreDefaults = (rows) => {
  if (!Array.isArray(rows)) throw new Error('补值需要提供有效的列表。')
  return rows.map((row) => {
    if (typeof row?.prop !== 'string' || !row.prop.trim()) throw new Error('补值需要指定目标属性。')
    return { prop: row.prop, value: editorValue(row.value) }
  })
}

/**
 * 校验规则文件的结构，并还原编辑字段。
 * @param group 本地 JSON 中的规则组。
 * @returns 可用于编辑的草稿。
 */
export const mappingDraft = (group) => {
  if (![schemaVersion, componentSchemaVersion, replacementSchemaVersion, replacementDefaultsSchemaVersion].includes(group?.schemaVersion)) {
    throw new Error('规则组格式版本不受支持。')
  }
  if (!isMappingId(group.id) || typeof group.label !== 'string' || !group.label.trim()) {
    throw new Error('映射组需要有效的标识和名称。')
  }
  if (typeof group.source !== 'string' || !group.source.trim() || typeof group.target !== 'string' || !group.target.trim()) {
    throw new Error('映射组需要指定源组件和目标组件。')
  }
  if (Object.values(packages).some((name) => typeof group.versions?.[name] !== 'string' || !group.versions[name].trim())) {
    throw new Error('映射组缺少 TS UI 或 TD UI 版本。')
  }
  if (Object.hasOwn(group, 'reference') && (typeof group.reference !== 'string' || !/^El[A-Z]\w*$/.test(group.reference))) {
    throw new Error('对照组件需要使用 Element Plus 的公开组件名。')
  }

  /**
   * 读取规则列表，兼容省略插槽和事件的旧映射组。
   * @param key 规则类别。
   * @returns 可以还原的规则。
   */
  const rows = (key) => {
    if ((key === 'slots' || key === 'events') && !Object.hasOwn(group, key)) return []
    const value = group[key]
    if (!Array.isArray(value) || value.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error(`规则组需要提供有效的 ${key} 列表。`)
    }
    return value
  }

  /**
   * 恢复名称映射和已确认的弃用说明。
   * @param row 一条接口规则。
   * @param mode 表单使用的处理模式。
   * @returns 可继续编辑的规则。
   */
  const restoreRow = (row, mode) => {
    if (typeof row.from !== 'string' || !row.from.trim()) throw new Error('规则需要指定源接口。')
    if (usesTarget({ mode }) && (typeof row.to !== 'string' || !row.to.trim())) {
      throw new Error(`规则 ${row.from} 需要指定目标接口。`)
    }
    /** 弃用和省略需要保留经确认的说明。 */
    const reason = typeof row.reason === 'string' ? row.reason : ''
    if (mode === 'discard') discard({ ...row, reason, confirmed: row.confirmed === true }, row.from)
    if (mode === 'omit' && !reason.trim()) throw new Error(`省略 ${row.from} 时需要填写原因。`)
    return { from: row.from, to: usesTarget({ mode }) ? row.to : '', mode, reason, confirmed: row.confirmed === true }
  }

  return {
    id: group.id,
    label: group.label,
    reference: group.reference ?? '',
    props: rows('props').map((row) => {
      if (!['forward', 'map', 'omit', 'discard', 'component', 'replace'].includes(row.mode)) {
        throw new Error(`属性 ${row.from ?? ''} 的处理方式无效。`)
      }
      if (row.mode === 'component' && group.schemaVersion !== componentSchemaVersion) {
        throw new Error('组件替换条件需要使用规则组格式版本 2。')
      }
      if (row.mode === 'replace') {
        if (![replacementSchemaVersion, replacementDefaultsSchemaVersion].includes(group.schemaVersion) ||
          typeof row.target !== 'string' || !row.target.trim()) {
          throw new Error('可选择目标组件的替换规则需要目标组件和规则组格式版本 3 或 4。')
        }
        if (Object.hasOwn(row, 'defaults') && group.schemaVersion !== replacementDefaultsSchemaVersion) {
          throw new Error('替换组件的补值需要规则组格式版本 4。')
        }
      }
      /** 编辑器中的值条件保留旧值与新值各自的类型。 */
      const values = Array.isArray(row.values) ? row.values : []
      if (['map', 'omit', 'component', 'replace'].includes(row.mode) && !values.length) throw new Error(`规则 ${row.from} 需要填写值条件。`)
      const entries =
        row.mode === 'map'
          ? values.map((pair) => ({ from: editorValue(pair?.from), to: editorValue(pair?.to) }))
          : ['omit', 'component', 'replace'].includes(row.mode)
            ? values.map((value) => ({ from: editorValue(value), to: '' }))
            : []
      return {
        ...restoreRow(row, row.mode),
        ...(row.mode === 'replace' ? { to: row.target, defaults: Object.hasOwn(row, 'defaults') ? restoreDefaults(row.defaults) : [] } : {}),
        entries,
      }
    }),
    defaults: restoreDefaults(rows('defaults')),
    slots: rows('slots').map((row) => restoreRow(row, row.mode === 'discard' ? 'discard' : 'rename')),
    events: rows('events').map((row) => restoreRow(row, row.mode === 'discard' ? 'discard' : 'rename')),
  }
}

/**
 * 在匹配的组件接口目录中校验并打开规则文件。
 * @param group 本地规则组。
 * @param catalog 当前匹配的组件目录。
 * @param source 目录中的源组件。
 * @param target 目录中的目标组件。
 * @returns 草稿及通过校验的映射组。
 */
export const restoreMappingGroup = (group, catalog, source, target) => {
  /** 文件里的名称及值条件在当前目录中验证后才进入编辑。 */
  const draft = mappingDraft(group)
  return { draft, group: serializeGroup(draft, catalog, source, target) }
}

/**
 * 检查当前规则是否占用一个目标成员。
 * @param row 草稿规则。
 * @returns 这条规则是否需要目标接口。
 */
export const usesTarget = (row) => !['discard', 'omit', 'component', 'replace'].includes(row.mode)

/**
 * 获取可采用的同名映射，过滤当前草稿中已占用的成员。
 * @param kind 接口类别。
 * @param rows 当前已配置的规则。
 * @param source 源组件。
 * @param target 目标组件。
 * @param hints 快照中保存的签名核对结果。
 * @returns 可插入草稿的同名规则。
 */
export const sameNameSuggestions = (kind, rows, source, target, hints) => {
  if (!source || !target) return []
  /** 已采用的建议作为普通草稿规则计入占用。 */
  const from = new Set(rows.filter(({ mode }) => mode !== 'replace').map((row) => row.from))
  const to = new Set(rows.filter(usesTarget).map((row) => row.to))
  return source[kind].flatMap((member) => {
    /** 复用迁移工具核对过的同名接口，或检查快照中两份一致的签名。 */
    const match = target[kind].find(({ name }) => name === member.name)
    if (!match || from.has(member.name) || to.has(match.name)) return []
    /** 已确认的接口例外也可以随快照提供。 */
    const sameSignatures = hints?.sameNames?.[kind]
    const compatible =
      kind === 'props'
        ? canForward(member, match)
        : Array.isArray(sameSignatures)
          ? sameSignatures.includes(member.name)
          : member.signature && match.signature === member.signature
    if (!compatible) return []
    return [{ from: member.name, to: match.name }]
  })
}

/**
 * 给已选择的源成员推荐一个当前可用的目标成员。
 * @param kind 接口类别。
 * @param name 源成员名称。
 * @param candidates 已过滤占用情况的目标成员。
 * @param hints 组件接口快照提供的建议。
 * @returns 推荐的目标名称，供用户核对后选择。
 */
export const recommendedTarget = (kind, name, candidates, hints) => {
  if (!name) return ''
  /** 快照可为常用的改名关系提供明确的提示。 */
  const advice = hints?.[kind]?.[name]
  const preferred = typeof advice === 'string' ? advice : advice?.name
  if (candidates.some((member) => member.name === preferred)) return preferred
  if (candidates.some((member) => member.name === name)) return name

  /** 用拆分后的模板名比较共同词，避免给完全无关的名称加推荐。 */
  const words = new Set(attributeName(name).split(/[-:]+/))
  /** 同分时保留组件接口的原有顺序。 */
  let best = ''
  let score = 0
  for (const member of candidates) {
    /** 对短词中的共同片段使用完整词匹配。 */
    const rank = attributeName(member.name)
      .split(/[-:]+/)
      .filter((word) => words.has(word)).length
    if (rank > score) {
      best = member.name
      score = rank
    }
  }
  return best
}
