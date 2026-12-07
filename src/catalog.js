/** 规则组沿用迁移器使用的包名与版本键。 */
export const packages = { source: '@tapstitch/ts-ui', target: '@tapstitch/td-ui' }

/** 这些标签用于三种组件的挑选与对照。 */
export const sideLabels = { source: 'TS UI', target: 'TD UI', reference: 'Element Plus' }

/**
 * 识别迁移规则支持的 JSON 标量。
 * @param value 组件接口声明或示例中的值。
 * @returns 标量的类型。
 */
export const scalarKind = (value) => {
  if (value === null) return 'null'
  if (typeof value === 'number' && Number.isFinite(value)) return 'number'
  if (typeof value === 'string' || typeof value === 'boolean') return typeof value
}

/** 组件名称来自各库的公开导出。 */
const componentNames = { source: /^Ts[A-Z]\w*$/, target: /^Td[A-Z]\w*$/, reference: /^El[A-Z]\w*$/ }

/**
 * 按源码关系和组件名称确定可供对照的 Element Plus 组件。
 * @param source 源组件，批量生成目录时也可以传入单个组件。
 * @param target 目标组件。
 * @returns 优先级从高到低排列的公开组件名。
 */
export const referenceCandidates = (source, target) => {
  /** 组件配对中已知的底层组件优先。 */
  const components = [source, target].filter(Boolean)
  /** 源码中引用的公开组件名来自解析器或接口快照。 */
  const imports = components.flatMap((component) =>
    Array.isArray(component.references)
      ? component.references.filter((name) => typeof name === 'string' && componentNames.reference.test(name))
      : [],
  )
  /** 同名包装组件优先于一同导入的辅助组件。 */
  const sameNames = components.map((component) => `El${component.name.slice(2)}`)
  /** 已知透传给 Web Component 时，仍可手动选择 Element Plus 对照。 */
  const fallback = source?.forwardedElement ? [] : sameNames
  return [...new Set([...sameNames.filter((name) => imports.includes(name)), ...imports, ...fallback])]
}

/**
 * 读取对象形态的记录，以便处理可省略的快照字段。
 * @param value 接口快照字段。
 * @returns 普通记录或空记录。
 */
const record = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

/**
 * 转成模板中使用的属性名。
 * @param name 组件公开属性名。
 * @returns 连字符分隔的属性名。
 */
export const attributeName = (name) => name.replace(/\B([A-Z])/g, '-$1').toLowerCase()

/**
 * 校验接口成员列表，保留网页对照所用的公开字段。
 * @param members 接口成员列表。
 * @param kind 接口类别。
 * @param component 组件名称，用于错误提示。
 * @returns 规整后的接口成员。
 */
const normalizeMembers = (members, kind, component) => {
  if (!Array.isArray(members)) throw new Error(`${component} 需要提供 ${kind} 列表。`)

  /** 同类成员用名称唯一定位。 */
  const names = new Set()
  return members.map((member) => {
    if (typeof member?.name !== 'string' || !member.name.trim() || names.has(member.name)) {
      throw new Error(`${component} 的 ${kind} 中存在空名称或重复名称。`)
    }
    names.add(member.name)

    /** 支持静态声明中的类型、签名和提示。 */
    const common = {
      name: member.name,
      origin: typeof member.origin === 'string' ? member.origin : '',
      required: member.required === true,
      deprecated: member.deprecated === true,
    }
    if (kind !== 'props') return { ...common, signature: typeof member.signature === 'string' ? member.signature : '' }

    /** 字面量集合与类型信息由组件解析器提供。 */
    const values = Array.isArray(member.values) ? member.values.filter(scalarKind) : []
    /** 旧的接口快照也可能没有已解析的类型。 */
    const kinds = Array.isArray(member.kinds) ? member.kinds.filter((kind) => typeof kind === 'string') : []
    /** 默认值可能是可展示的对象，也可能尚未解析。 */
    const defaultValue = record(member.defaultValue)
    return {
      ...common,
      attribute: typeof member.attribute === 'string' && member.attribute ? member.attribute : attributeName(member.name),
      type: typeof member.type === 'string' ? member.type : '',
      kinds,
      values,
      defaultValue: {
        state: ['known', 'absent', 'unknown'].includes(defaultValue.state) ? defaultValue.state : 'unknown',
        ...(Object.hasOwn(defaultValue, 'value') ? { value: defaultValue.value } : {}),
      },
    }
  })
}

/**
 * 接受网页导出脚本生成的目录，以及已有的 `versions + components` 快照。
 * @param data JSON 解析结果。
 * @returns 可用于组件对照和规则校验的版本目录。
 */
export const normalizeCatalog = (data) => {
  if (!data || (Object.hasOwn(data, 'schemaVersion') && data.schemaVersion !== 1) || !Array.isArray(data.components)) {
    throw new Error('无法读取组件接口 JSON。请选择包含 versions 和 components 的快照。')
  }

  /** 版本字段直接传到规则组的 versions 中。 */
  const versions = Object.fromEntries(Object.values(packages).map((name) => [name, data.versions?.[name]]))
  if (Object.values(versions).some((version) => typeof version !== 'string' || !version.trim())) {
    throw new Error('组件接口缺少 TS UI 或 TD UI 的版本。')
  }

  /** 组件必须属于可识别的组件库，且能够按公开名称查询。 */
  const names = new Set()
  /** 仅输出快照所需字段，源文件路径留在本地解析环境。 */
  const components = data.components.map((component) => {
    /** 旧快照也可以通过公开组件名前缀判断所属组件库。 */
    const side = component?.side ?? Object.keys(componentNames).find((side) => componentNames[side].test(component?.name))
    if (
      typeof component?.name !== 'string' ||
      !Object.hasOwn(componentNames, side) ||
      !componentNames[side].test(component.name) ||
      names.has(component.name)
    ) {
      throw new Error('组件接口包含无效或重复的组件名称。')
    }
    names.add(component.name)
    /** 保留对照所需的源码关系，旧目录也可按同名匹配。 */
    const references = Array.isArray(component.references)
      ? component.references.filter((name) => typeof name === 'string' && componentNames.reference.test(name))
      : []
    return {
      name: component.name,
      side,
      ...(references.length ? { references } : {}),
      ...(typeof component.forwardedElement === 'string' && component.forwardedElement
        ? { forwardedElement: component.forwardedElement }
        : {}),
      props: normalizeMembers(component.props, 'props', component.name),
      slots: normalizeMembers(component.slots ?? [], 'slots', component.name),
      events: normalizeMembers(component.events ?? [], 'events', component.name),
    }
  })
  if (!components.some(({ side }) => side === 'source') || !components.some(({ side }) => side === 'target')) {
    throw new Error('组件接口至少需要一个 TS UI 组件和一个 TD UI 组件。')
  }

  return {
    schemaVersion: 1,
    label: typeof data.label === 'string' ? data.label : '',
    demo: data.demo === true,
    versions,
    referenceVersion: typeof data.referenceVersion === 'string' ? data.referenceVersion : '',
    components,
    suggestions: record(data.suggestions),
    examples: Array.isArray(data.examples) ? data.examples.filter((example) => example && typeof example.label === 'string') : [],
  }
}

/**
 * 在目录选择器中标示安装包版本。
 * @param catalog 当前组件接口目录。
 * @returns 便于区分不同版本的名称。
 */
export const versionLabel = (catalog) => `TS UI ${catalog.versions[packages.source]} → TD UI ${catalog.versions[packages.target]}`
