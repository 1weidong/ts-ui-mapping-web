import { scalarKind } from './catalog.js'
import { acceptsValue, memberKinds } from './mapping.js'

/**
 * 转义示例代码里的文本和引号。
 * @param value 示例中显示的字面量。
 * @returns 适合显示在 Vue 代码中的文本。
 */
const escape = (value) =>
  String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/**
 * 从已选组件中读取示例涉及的接口。
 * @param values 随接口快照提供的示例数据。
 * @param members 组件公开接口。
 * @param isValue 可接受的示例值。
 * @returns 可用于预览的接口和值。
 */
const sampleEntries = (values, members, isValue) =>
  new Map(
    members.flatMap((member) =>
      Object.hasOwn(values ?? {}, member.name) && isValue(values[member.name]) ? [[member.name, values[member.name]]] : [],
    ),
  )

/**
 * 将示例接口和值放到 Vue 模板中。
 * @param component 当前一侧的组件。
 * @param props 示例属性。
 * @param slots 示例插槽。
 * @param events 示例事件。
 * @returns 原始或转换后的 Vue 模板片段。
 */
const snippet = (component, props, slots, events) => {
  /** 静态文本和 Vue 绑定根据原有值类型生成。 */
  const attributes = component.props.flatMap(({ name, attribute }) => {
    if (!props.has(name)) return []
    /** 字符串用静态属性，其它标量用绑定表达式。 */
    const value = props.get(name)
    return [typeof value === 'string' ? `${attribute}="${escape(value)}"` : `:${attribute}="${escape(JSON.stringify(value))}"`]
  })
  for (const [name, handler] of events) attributes.push(`@${name}="${escape(handler)}"`)

  /** 无内容的示例使用自闭合组件。 */
  const opening = attributes.length ? `<${component.name}\n  ${attributes.join('\n  ')}\n` : `<${component.name}`
  if (!slots.size) return `${opening}${attributes.length ? '' : ' '}/>`
  /** 插槽示例用命名模板展示迁移前后的名称。 */
  const contents = [...slots].map(([name, text]) => `  <template #${name}>${escape(text)}</template>`)
  return `${opening}>\n${contents.join('\n')}\n</${component.name}>`
}

/**
 * 将确认的规则用于固定示例，列出仍需确认的项。
 * @param group 已校验的映射组。
 * @param source 源组件。
 * @param target 目标组件。
 * @param example 当前选择的样例。
 * @param catalog 可用的组件接口目录。
 * @returns 两侧代码与未匹配项。
 */
export const previewExample = (group, source, target, example, catalog) => {
  /** 快照缺少自带示例时，使用源组件的常见文本属性。 */
  const sample = example ?? {
    props: Object.fromEntries(
      source.props
        .filter((prop) => ['title', 'description', 'label', 'text'].includes(prop.name) && acceptsValue(prop, '示例文案'))
        .map((prop) => [prop.name, '示例文案']),
    ),
  }
  /** 只预览当前快照声明的成员。 */
  const oldProps = sampleEntries(sample.props, source.props, scalarKind)
  const oldSlots = sampleEntries(sample.slots, source.slots, (value) => typeof value === 'string')
  const oldEvents = sampleEntries(sample.events, source.events, (value) => typeof value === 'string')
  const before = snippet(source, oldProps, oldSlots, oldEvents)
  const conditionValue = (name) => {
    if (oldProps.has(name)) return { value: oldProps.get(name) }
    const defaultValue = source.props.find(({ name: prop }) => prop === name)?.defaultValue
    if (defaultValue?.state === 'known') return { value: defaultValue.value }
    return { unknown: defaultValue?.state !== 'absent' }
  }
  const conditions = group.props.filter(({ mode }) => mode === 'component')
  for (const { from, values } of conditions) {
    const { value } = conditionValue(from)
    if (!values.includes(value)) {
      return { before, after: before, issues: [`${from} 的示例值未命中 ${target.name} 的替换条件。`] }
    }
  }
  const replacements = []
  for (const row of group.props.filter(({ mode }) => mode === 'replace')) {
    const { value, unknown } = conditionValue(row.from)
    if (unknown) return { before, after: before, issues: [`无法确认 ${row.from} 的示例值，需核对目标组件。`] }
    if (row.values.includes(value)) replacements.push(row)
  }
  if (replacements.length > 1) return { before, after: before, issues: ['示例同时命中多条组件替换规则。'] }
  const replacement = replacements[0]
  const output = replacement
    ? catalog?.components.find(({ name, side }) => side === 'target' && name === replacement.target)
    : target
  if (!output) return { before, after: before, issues: [`目录中缺少目标组件 ${replacement.target}。`] }
  const replacedAttribute = replacement && source.props.find(({ name }) => name === replacement.from)?.attribute
  /** 每个类别独立收集应用规则后的属性或成员。 */
  const issues = []
  const newProps = new Map()
  const newSlots = new Map()
  const newEvents = new Map()

  for (const [name, value] of oldProps) {
    if (replacedAttribute && source.props.find((prop) => prop.name === name)?.attribute === replacedAttribute) continue
    /** 示例传入的属性需要有明确规则。 */
    const row = group.props.find(({ from, mode }) => from === name && mode !== 'replace')
    if (!row) {
      issues.push(`${name} 尚无属性规则`)
      continue
    }
    if (row.mode === 'discard' || row.mode === 'component') continue
    if (row.mode === 'omit') {
      if (!row.values.some((item) => Object.is(item, value))) issues.push(`${name} 的示例值不满足省略条件`)
      continue
    }
    /** 值映射只转换已配置的示例字面量。 */
    const entry = row.mode === 'map' ? row.values.find(({ from }) => Object.is(from, value)) : undefined
    if (entry?.omit) continue
    const next = row.mode === 'map' ? entry?.to : value
    /** 类型未知的透传需要在实际项目进一步验证。 */
    const prop = output.props.find(({ name }) => name === row.to)
    if (next === undefined) issues.push(`${name} 缺少示例值 ${JSON.stringify(value)} 的映射`)
    else if (!prop) issues.push(`${output.name} 缺少目标属性 ${row.to}`)
    else if (!acceptsValue(prop, next)) issues.push(`${row.to} 需要核对示例值 ${JSON.stringify(next)}`)
    else newProps.set(row.to, next)
  }
  const occupied = new Set(output.props.filter(({ name }) => newProps.has(name)).map(({ attribute }) => attribute))
  for (const { prop, value } of [...(replacement?.defaults ?? []), ...group.defaults]) {
    const member = output.props.find(({ name }) => name === prop)
    if (!member || occupied.has(member.attribute) || !acceptsValue(member, value)) continue
    occupied.add(member.attribute)
    newProps.set(prop, value)
  }

  let hasConflict = false
  for (const [kind, origin, mapped] of [
    ['slots', oldSlots, newSlots],
    ['events', oldEvents, newEvents],
  ]) {
    for (const [name, content] of origin) {
      /** 弃用过的示例成员不生成对应的目标接口。 */
      const row = group[kind].find(({ from }) => from === name)
      if (row?.mode === 'discard') continue
      const to = output[kind].find((member) => member.name === row?.to)
        ?? (kind === 'slots' && name === 'default' ? output.slots.find((member) => member.name === name) : undefined)
      if (!to) {
        issues.push(`${memberKinds[kind]} ${name} 尚无映射规则`)
      } else if (mapped.has(to.name)) {
        hasConflict = true
        issues.push(`目标${memberKinds[kind]} ${to.name} 已有其他${kind === 'slots' ? '内容' : '监听器'}`)
      } else {
        mapped.set(to.name, content)
      }
    }
  }
  return {
    before,
    after: hasConflict ? before : snippet(output, newProps, newSlots, newEvents),
    issues,
  }
}
