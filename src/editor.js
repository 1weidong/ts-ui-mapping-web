import { attributeName, normalizeCatalog, packages, referenceCandidates, sideLabels, versionLabel } from './catalog.js'
import {
  literalOptions,
  literalValueKey,
  memberKinds,
  recommendedTarget,
  restoreMappingGroup,
  ruleCoverage,
  sameNameSuggestions,
  serializeGroup,
  supportsLiteral,
  usesTarget,
} from './mapping.js'
import { previewExample } from './preview.js'
import { readLegacyDrafts, removeLegacyDraft } from './draft-store.js'
import {
  directorySetting,
  listRuleFiles,
  nextCopyId,
  parseRuleFile,
  pickRuleDirectory,
  readRuleFile,
  supportsRuleDirectory,
  writeRuleFile,
} from './rule-directory.js'

/** 规则文件保存在授权目录，当前编辑内容保留在页面内存。 */
const state = {
  catalogs: [],
  catalogIndex: -1,
  directory: null,
  directoryLoading: true,
  directoryRemembered: true,
  readAccess: false,
  writeAccess: false,
  files: [],
  busy: false,
  activeFile: null,
  activeLegacy: null,
  legacy: readLegacyDrafts(),
  legacyOffered: false,
  selection: { source: '', target: '' },
  draft: null,
  kind: 'props',
  ruleKind: 'props',
  sample: 0,
  dirty: false,
  open: new Map(),
  output: null,
}

/** 规则和值条件都有稳定的焦点标识。 */
let nextKey = 0

/** 确定前端允许编辑的四种规则分类。 */
const sections = { props: '属性映射', defaults: '目标属性补值', slots: '插槽映射', events: '事件映射' }

/** 模式的名称与迁移器使用的 JSON 值对应。 */
const modes = {
  forward: '保留原值',
  map: '按值映射',
  component: '整组替换条件',
  replace: '映射到新组件',
  rename: '映射名称',
  discard: '弃用',
}
const isComponentCondition = (mode) => mode === 'component' || mode === 'replace'
const valueModes = ['map', 'component', 'replace']
const detailLabels = { map: '值映射', component: '组件替换条件', replace: '组件替换条件', discard: '弃用说明' }

/**
 * 查找页面入口中的控件。
 * @param id 元素标识。
 * @returns 页面元素。
 */
const byId = (id) => document.getElementById(id)

/**
 * 构建 DOM 元素。接口数据和文本都通过文本属性显示。
 * @param tag HTML 标签。
 * @param properties 属性与事件。
 * @param children 子内容。
 * @returns 已生成的元素。
 */
const element = (tag, properties = {}, children = []) => {
  /** 先生成选项，再填充选择值。 */
  const node = document.createElement(tag)
  node.append(...children)
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'text') node.textContent = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  return node
}

/**
 * 创建可复用的按钮。
 * @param text 操作名称。
 * @param action 点击后的处理。
 * @param properties 可用状态等按钮属性。
 * @returns 操作按钮。
 */
const button = (text, action, properties = {}) =>
  element('button', { type: 'button', className: 'button compact', text, onclick: action, ...properties })

/**
 * 构建字段与关联的可访问标签。
 * @param label 字段名称。
 * @param control 输入控件。
 * @param className 字段在规则行中的位置。
 * @returns 标签和控件。
 */
const field = (label, control, className = '') =>
  element('label', { className: `field ${className}` }, [element('span', { text: label }), control])

/**
 * 填充控件的候选项。
 * @param control 下拉框。
 * @param items 候选值和标签。
 * @param value 当前选择。
 * @param placeholder 未选择时的说明。
 */
const fillSelect = (control, items, value, placeholder) => {
  control.replaceChildren(
    ...(placeholder ? [element('option', { value: '', text: placeholder })] : []),
    ...items.map(([value, text]) => element('option', { value, text })),
  )
  control.value = value
}

/**
 * 使用统一的方式生成草稿下拉框。
 * @param id 控件标识，用于恢复焦点。
 * @param items 候选值和标签。
 * @param value 草稿已选择的值。
 * @param change 选择变化后的回调。
 * @param placeholder 空白项文案。
 * @returns 草稿选择控件。
 */
const choice = (id, items, value, change, placeholder) => {
  /** 部件重绘不改变当前草稿选择。 */
  const control = element('select', { id, onchange: (event) => change(event.target.value) })
  fillSelect(control, items, value, placeholder)
  return control
}

/** 搜索文本只筛选候选项，确认选项后才写入草稿。 */
const replacementComponentPicker = (id, components, current, change) => {
  const list = element('div', { id: `${id}-options`, role: 'listbox', 'aria-label': '可选组件' })
  const empty = element('p', { className: 'muted component-picker-empty', role: 'status', text: '暂无匹配组件', hidden: true })
  const menu = element('div', { className: 'component-picker-menu', hidden: true }, [list, empty])
  let matches = []
  let active = -1

  const close = () => {
    menu.hidden = true
    input.value = current
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
  }
  const commit = (name) => {
    close()
    if (name !== current) change(name)
  }
  const activate = (index) => {
    list.children[active]?.removeAttribute('data-active')
    const option = list.children[index]
    active = option ? index : -1
    if (!option) {
      input.removeAttribute('aria-activedescendant')
      return
    }
    option.setAttribute('data-active', '')
    input.setAttribute('aria-activedescendant', option.id)
    option.scrollIntoView({ block: 'nearest' })
  }
  const show = (query = '') => {
    const search = query.trim().toLowerCase()
    matches = components.filter(({ name }) => name.toLowerCase().includes(search)).map(({ name }) => name)
    if (!search && current) matches.unshift('')
    list.replaceChildren(...matches.map((name, index) => element('div', {
      id: `${id}-option-${index}`,
      className: 'component-picker-option',
      role: 'option',
      'aria-selected': String(name === current),
      text: name || '清除选择',
      onmousedown: (event) => event.preventDefault(),
      onclick: () => commit(name),
    })))
    empty.hidden = matches.length > 0
    menu.hidden = false
    menu.scrollTop = 0
    input.setAttribute('aria-expanded', 'true')
    activate(Math.max(0, matches.indexOf(current)))
  }
  const input = element('input', {
    id,
    type: 'text',
    className: 'mono',
    value: current,
    placeholder: '搜索组件名',
    autocomplete: 'off',
    spellcheck: false,
    role: 'combobox',
    'aria-label': '目标组件',
    'aria-autocomplete': 'list',
    'aria-controls': list.id,
    'aria-expanded': 'false',
    onfocus: (event) => event.currentTarget.select(),
    onclick: () => {
      if (menu.hidden) {
        input.select()
        show()
      }
    },
    oninput: (event) => show(event.currentTarget.value),
    onblur: close,
    onkeydown: (event) => {
      if (event.isComposing) return
      if (event.key === 'Escape' && !menu.hidden) {
        event.preventDefault()
        close()
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (menu.hidden) show()
        else activate(Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))))
      } else if (event.key === 'Enter') {
        event.preventDefault()
        if (menu.hidden) show()
        else if (active >= 0) commit(matches[active])
      }
    },
  })
  return element('div', { className: 'rule-to component-picker' }, [input, menu])
}

/**
 * 绘制可以独立收起的区块。
 * @param key 折叠状态的标识。
 * @param className 区块样式。
 * @param title 标题内容。
 * @param body 区块正文。
 * @param options 数量信息及初始展开状态。
 * @returns 可折叠的区块。
 */
const disclosure = (key, className, title, body, { count, open = true } = {}) => {
  /** 使用原生 details，保留键盘操作和展开状态。 */
  const summary = element('summary', { className: 'row-heading' }, [
    title,
    ...(count === undefined ? [] : [element('span', { className: 'count', text: count })]),
  ])
  return element(
    'details',
    {
      className,
      open: state.open.get(key) ?? open,
      ontoggle: (event) => {
        const details = event.currentTarget
        if (details.isConnected) state.open.set(key, details.open)
      },
    },
    [summary, body],
  )
}

/** 从已加载的目录中读取当前版本和选中的组件。 */
const context = () => {
  /** 组件声明以当前选中的快照为准。 */
  const catalog = state.catalogs[state.catalogIndex]?.catalog
  return {
    catalog,
    source: catalog?.components.find(({ name }) => name === state.selection.source),
    target: catalog?.components.find(({ name }) => name === state.selection.target),
  }
}

/**
 * 提示组件接口目录读入的结果。
 * @param message 状态文案。
 * @param error 是否显示为错误。
 */
const catalogFeedback = (message, error = false) => {
  /** 目录错误不覆盖草稿本身的校验结果。 */
  const result = byId('catalog-feedback')
  result.textContent = message
  result.hidden = !message
  result.dataset.state = error ? 'error' : 'ok'
}

/**
 * 构建一种规则的空行，可用已确认的名称初始化。
 * @param kind 规则类别。
 * @param initial 初始映射。
 * @returns 带独立标识的规则行。
 */
const newRow = (kind, initial = {}) => ({
  key: ++nextKey,
  ...(kind === 'defaults' ? { prop: '', value: '' } : { from: '', to: '', mode: kind === 'props' ? 'forward' : 'rename' }),
  reason: '',
  confirmed: false,
  entries: [],
  ...initial,
})

/** 原值和目标值都先保留编辑文本，校验时解析数据类型。 */
const newValue = (from = '', to = '', omit = false) => ({ key: ++nextKey, from, to, omit })

/**
 * 打开一份已读入的规则，或按当前组件对初始化新草稿。
 * @param options 文件来源、已恢复的规则或示例选择。
 */
const beginDraft = ({ draft, file, legacy, demo = false } = {}) => {
  /** 新组件对决定组名和默认的对照组件。 */
  const { catalog, source, target } = context()
  const references = new Set(componentOptions(catalog, 'reference').map(([name]) => name))
  const reference = referenceCandidates(source, target).find((name) => references.has(name)) ?? ''
  state.draft = {
    id: draft?.id ?? (source ? attributeName(source.name) : ''),
    label: draft?.label ?? (source && target ? `${source.name} → ${target.name}` : ''),
    reference: draft?.reference ?? reference,
    props: [],
    defaults: [],
    slots: [],
    events: [],
  }
  if (draft) {
    for (const kind of Object.keys(sections)) {
      /** 读到磁盘或旧草稿中的规则时重建控件标识。 */
      state.draft[kind] = (draft[kind] ?? []).map(({ key, entries, ...row }) => {
        let values = Array.isArray(entries) ? entries.filter(Boolean) : []
        if (kind === 'props' && row.mode === 'omit') {
          row.mode = 'map'
          row.to = ''
          values = values.map(({ from }) => ({ from, omit: true }))
        }
        const prop = kind === 'props' && row.mode === 'map' ? source?.props.find(({ name }) => name === row.from) : null
        const listed = literalOptions(prop)
        if (listed.length) {
          /** 固定选项已覆盖旧草稿中尚未设置目标的空行。 */
          values = values
            .map((entry) => ({ ...entry, from: typeof entry.from === 'string' ? entry.from.trim() : entry.from }))
            .filter(({ from, to, omit }) => omit || to || (from && !listed.includes(from)))
        }
        const defaults = row.mode === 'replace' ? (row.defaults ?? []).map(({ prop, value }) => newRow('defaults', { prop, value })) : null
        return newRow(kind, { ...row, entries: values.map(({ from, to, omit }) => newValue(from, to, omit)), ...(defaults ? { defaults } : {}) })
      })
    }
  } else if (demo && source?.name === 'TsAlert' && target?.name === 'TdAlert') {
    state.draft.props = [newRow('props', { from: 'activeText', to: 'actionLabel' })]
  }
  state.activeFile = file ?? null
  state.activeLegacy = legacy ?? null
  state.dirty = Boolean(legacy)
  state.sample = 0
  state.kind = 'props'
  state.ruleKind = 'props'
  state.open = new Map()
  byId('group-id').value = state.draft.id
  byId('group-label').value = state.draft.label
  for (const side of ['source', 'target', 'reference']) byId(`${side}-filter`).value = ''
  render()
}

/**
 * 获取指定侧的可选组件。
 * @param catalog 当前目录。
 * @param side 组件所在侧。
 * @returns 可供选择的组件名称和文案。
 */
const componentOptions = (catalog, side) =>
  (catalog?.components ?? []).filter((component) => component.side === side).map(({ name }) => [name, name])

/**
 * 为源组件选择之前使用或当前目录中最接近的目标。
 * @param catalog 当前接口目录。
 * @param source 源组件名。
 * @returns 可以打开的目标组件名。
 */
const targetForSource = (catalog, source) => {
  /** 使用目录生成时已从实际组件库确认的配对建议。 */
  const suggested = Object.keys(catalog.suggestions)
    .find((key) => key.startsWith(`${source}/`))
    ?.split('/')[1]
  /** 所有默认选择都要出现在目标库的下拉框中。 */
  const targets = new Set(componentOptions(catalog, 'target').map(([name]) => name))
  return [suggested, `Td${source.slice(2)}`].find((name) => targets.has(name)) ?? targets.values().next().value
}

/**
 * 在选定目录中以默认组件对进入编辑。
 * @param index 目录索引。
 */
const selectCatalog = (index) => {
  state.catalogIndex = index
  /** 打开磁盘文件时由文件选择其对应的目录和组件对。 */
  const catalog = state.catalogs[index].catalog
  state.selection.source = componentOptions(catalog, 'source')[0][0]
  state.selection.target = targetForSource(catalog, state.selection.source)
  beginDraft({ demo: catalog.demo })
}

/**
 * 刷新一侧的组件下拉框，并按名称过滤完整目录。
 * @param side 源、目标或 Element Plus 对照所在侧。
 */
const renderComponentSelect = (side) => {
  /** 当前选择始终保留在候选中，方便连续检索其它组件。 */
  const { catalog } = context()
  const options = componentOptions(catalog, side)
  const selected = side === 'reference' ? state.draft.reference : state.selection[side]
  /** 在完整目录里按组件名搜索。 */
  const filter = byId(`${side}-filter`)
  filter.hidden = options.length < 2
  const query = filter.value.trim().toLowerCase()
  const filtered = options.filter(([name]) => name === selected || name.toLowerCase().includes(query))
  /** Element Plus 只参与接口对照。 */
  const control = byId(`${side}-component`)
  fillSelect(
    control,
    filtered,
    filtered.some(([name]) => name === selected) ? selected : '',
    filtered.length ? '请选择组件' : '暂无匹配组件',
  )
  control.disabled = !filtered.length
  /** 组件库版本跟随各下拉框所用的接口目录。 */
  const version = side === 'reference' ? catalog?.referenceVersion : catalog?.versions[packages[side]]
  byId(`${side}-library`).textContent = [sideLabels[side], version].filter(Boolean).join(' ')
  if (side === 'reference') byId('reference-field').hidden = !options.length
}

/** 根据加载目录与组件状态刷新选择区。 */
const renderSelection = () => {
  /** 目录名称同时包含版本，避免选择相似的不同安装包。 */
  const { catalog, source, target } = context()
  fillSelect(
    byId('catalog-select'),
    state.catalogs.map(({ catalog, title }, index) => [String(index), `${title} · ${versionLabel(catalog)}`]),
    catalog ? String(state.catalogIndex) : '',
    catalog ? undefined : '请选择组件接口目录',
  )
  byId('catalog-select').disabled = !state.catalogs.length
  for (const side of ['source', 'target', 'reference']) renderComponentSelect(side)

  /** 文案展示当前接口的来源，区分示例和团队真实快照。 */
  const origin = byId('catalog-origin')
  origin.textContent = state.catalogs[state.catalogIndex]?.origin ?? ''
  origin.hidden = !catalog
  for (const id of ['group-label', 'group-id', 'reset-group']) byId(id).disabled = !source || !target
  /** 已打开文件的名称固定，避免编辑时隐式生成另一份文件。 */
  byId('group-id').readOnly = Boolean(state.activeFile)
}

/**
 * 读取源接口对应的 Element Plus 透传来源。
 * @param member 组件的属性、事件或插槽。
 * @returns 要标注的底层组件来源。
 */
const elementPlusOrigin = (member) => (/^El[A-Z]\w* 透传$/.test(member.origin) ? member.origin : '')

/** 刷新当前接口类别及两侧组件的对照表。 */
const renderInterfaces = () => {
  /** 展示明确选择的接口类别。 */
  const kind = state.kind
  for (const tab of byId('interface-tabs').querySelectorAll('button')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.kind === kind))
  }

  /** Element Plus 对照使用和其它组件相同的属性、插槽与事件视图。 */
  const { catalog, source, target } = context()
  const reference = catalog?.components.find(({ name }) => name === state.draft.reference)
  /** 分开列出各组件的成员数量。 */
  const cards = [source, target, reference].filter(Boolean).map((component) => {
    /** 已声明的默认值包括空字符串和 false。 */
    const rows = component[kind].map((member) => {
      /** 区分插槽与事件的模板名称。 */
      const prefix = kind === 'slots' ? '#' : kind === 'events' ? '@' : ''
      /** 对照组件属性类型和插槽、事件签名。 */
      const metadata =
        kind === 'props' ? member.values.map((value) => JSON.stringify(value)).join(' | ') || member.type : member.signature
      /** 属性默认值来自发布包类型或声明。 */
      const defaultValue = member.defaultValue
      const origin = component.side === 'source' && elementPlusOrigin(member)
      return element('tr', {}, [
        element('td', {}, [
          element('code', { text: prefix + member.name }),
          ...(origin ? [element('span', { className: 'member-note', text: origin })] : []),
          ...(member.required || member.deprecated
            ? [
                element('span', {
                  className: 'member-note',
                  text: [member.required && '必填', member.deprecated && '已弃用'].filter(Boolean).join(' · '),
                }),
              ]
            : []),
        ]),
        element('td', { className: 'interface-details' }, [
          element('span', { text: metadata || '待确认' }),
          ...(defaultValue?.state === 'known'
            ? [element('span', { className: 'member-note', text: `默认 ${JSON.stringify(defaultValue.value) ?? 'undefined'}` })]
            : []),
        ]),
      ])
    })
    /** 控制长接口列表的滚动范围。 */
    const header = element('span', {}, [
      element('span', { className: 'interface-role', text: `${sideLabels[component.side]} ` }),
      element('code', { text: component.name }),
    ])
    const table = rows.length
      ? element('div', { className: 'interface-table', tabIndex: 0 }, [
          element('table', {}, [
            element('thead', {}, [
              element('tr', {}, [
                element('th', { text: memberKinds[kind] }),
                element('th', { text: kind === 'props' ? '类型及默认值' : '签名' }),
              ]),
            ]),
            element('tbody', {}, rows),
          ]),
        ])
      : element('p', { className: 'muted', text: `快照中暂无${memberKinds[kind]}声明。` })
    return disclosure(`interface-${component.side}`, 'interface-card', header, table, { count: rows.length })
  })
  if (catalog && !reference) {
    /** 标出可手动选择的对照目录，以及缺少对照接口的旧目录。 */
    const text = componentOptions(catalog, 'reference').length
      ? '选择一个 Element Plus 组件查看接口。'
      : '当前目录未包含 Element Plus 接口。可加载带对照组件的接口 JSON。'
    cards.push(element('div', { className: 'interface-card' }, [element('p', { className: 'muted', text })]))
  }
  byId('interfaces').replaceChildren(
    ...(cards.length ? cards : [element('p', { className: 'muted', text: '选择组件后查看接口。' })]),
  )
}

/**
 * 对筛选条件和规则变更统一刷新。
 * @param change 草稿修改。
 * @param focusId 完成操作后聚焦的控件。
 */
const updateRules = (change, focusId = document.activeElement?.id) => {
  change()
  state.dirty = true
  renderRules()
  renderOutput()
  if (focusId) byId(focusId)?.focus({ preventScroll: true })
}

/**
 * 更新草稿里的输入文本，尽量保留编辑焦点。
 * @param row 正在修改的行。
 * @param key 当前字段。
 * @param value 新值。
 */
const updateText = (row, key, value) => {
  row[key] = value
  state.dirty = true
  renderSectionCoverage()
  renderOutput()
}

const selectedLabel = (label, selected) => selected ? `${label} · 已选` : label
const memberKey = (member) => member.attribute ?? member.name

/** 按模板名称标记其他规则中已选的成员。 */
const usedMemberKeys = (kind, row, side, component) => {
  const key = side === 'source' ? 'from' : 'to'
  const keys = new Map(component[kind].map((member) => [member.name, memberKey(member)]))
  return new Set(
    state.draft[kind]
      .filter((item) => item !== row && (side === 'source' || usesTarget(item)))
      .map((item) => keys.get(item[key])),
  )
}

/** 同一个模板属性在相关规则中选择的值。 */
const relatedValueEntries = (component, prop, side, exceptRow) => {
  if (!prop) return []
  const names = new Set(component.props.filter((member) => member.attribute === prop.attribute).map(({ name }) => name))
  return state.draft.props
    .filter((row) => row !== exceptRow && names.has(row[side]) && (side === 'from' ? valueModes.includes(row.mode) : row.mode === 'map'))
    .flatMap((row) => row.entries)
}

const usedValueKeys = (entries, prop, side, except) =>
  new Set(entries.filter((entry) => entry !== except).map((entry) => literalValueKey(entry[side], prop)))

/**
 * 创建属性值的输入或枚举选项。
 * @param id 控件标识。
 * @param prop 值所属属性。
 * @param current 正在填写的值。
 * @param change 值修改回调。
 * @param options 可选的空值提示、已选择的值及附加选项。
 * @returns 值控件。
 */
const literalControl = (id, prop, current, change, { used, placeholder, extraChoices = [] } = {}) => {
  const values = literalOptions(prop)
  if (values.length || extraChoices.length) {
    return choice(
      id,
      [...values.map((value) => [value, selectedLabel(value, used?.has(value))]), ...extraChoices],
      literalValueKey(current, prop) ?? current,
      (value) => {
        change(value)
        renderRules()
        byId(id)?.focus({ preventScroll: true })
      },
      placeholder ?? '请选择值',
    )
  }
  /** 字符串属性允许直接填文案，其它输入可使用 JSON 标量。 */
  const textOnly = prop?.kinds.join() === 'string'
  return element('input', {
    id,
    type: 'text',
    className: 'mono',
    autocomplete: 'off',
    value: current,
    disabled: !prop,
    placeholder: !prop && placeholder ? placeholder : textOnly ? '留空文本可填 ""' : '例如 "值" 或 123',
    oninput: (event) => change(event.target.value),
  })
}

/** 弃用作为处理方式保存，和文本、null 等实际目标值区分。 */
const renderTargetValue = (id, label, prop, entry, used, change) => {
  const omitChoice = ['omit', '弃用']
  const setChoice = (value) => change(value === 'omit' ? '' : value, value === 'omit')
  if (literalOptions(prop).length || !supportsLiteral(prop)) {
    return field(label, literalControl(
      id,
      prop,
      entry?.omit ? 'omit' : entry?.to ?? '',
      setChoice,
      { used, placeholder: prop ? '未配置' : '先选择目标属性或弃用', extraChoices: [omitChoice] },
    ))
  }
  const modeId = `${id}-mode`
  return element('div', { className: 'value-target' }, [
    field(`${label}处理方式`, choice(modeId, [['', '填写值'], omitChoice], entry?.omit ? 'omit' : '', (value) => {
      setChoice(value)
      renderRules()
      byId(modeId)?.focus({ preventScroll: true })
    })),
    ...(entry?.omit ? [] : [field(label, literalControl(id, prop, entry?.to ?? '', (value) => change(value, false)))]),
  ])
}

const ruleArrow = () => element('span', { className: 'rule-arrow', 'aria-hidden': 'true', text: '→' })

/** 列出可用作组件替换条件的源值。 */
const renderComponentChoices = (row, from, values, source) => {
  const selected = usedValueKeys(row.entries, from, 'from')
  const used = usedValueKeys(relatedValueEntries(source, from, 'from', row), from, 'from')
  return element(
    'div',
    { className: 'component-choices', role: 'group', 'aria-label': '触发组件替换的源值' },
    values.map((value, index) => {
      const id = `condition-${row.key}-${index}`
      return element('label', { className: 'confirmation component-choice' }, [
        element('input', {
          id,
          type: 'checkbox',
          checked: selected.has(value),
          onchange: (event) => {
            const entries = event.target.checked
              ? [...row.entries, newValue(value)]
              : row.entries.filter((entry) => literalValueKey(entry.from, from) !== value)
            updateRules(() => (row.entries = entries), id)
          },
        }),
        element('code', { text: selectedLabel(value, used.has(value)) }),
      ])
    }),
  )
}

/** 绘制值映射和需要输入的源值条件。 */
const renderValues = (row, from, to, listedValues, source, target) => {
  const addId = `values-${row.key}-add`
  const sourceEntries = relatedValueEntries(source, from, 'from')
  const targetEntries = row.mode === 'map' ? relatedValueEntries(target, to, 'to') : []
  const entriesByValue = new Map()
  const manualEntries = []
  for (const entry of row.entries) {
    const key = literalValueKey(entry.from, from)
    if (listedValues.includes(key) && !entriesByValue.has(key)) entriesByValue.set(key, entry)
    else manualEntries.push(entry)
  }
  const listed = listedValues.map((sourceValue, index) => {
    let entry = entriesByValue.get(sourceValue)
    const id = `values-${row.key}-option-${index}`
    const setTarget = (value, omit) => {
      if (!value && !omit) {
        updateText(row, 'entries', row.entries.filter((item) => item !== entry))
        entry = undefined
      } else if (entry) {
        entry.omit = omit
        updateText(entry, 'to', value)
      } else {
        entry = newValue(sourceValue, value, omit)
        updateText(row, 'entries', [...row.entries, entry])
      }
    }
    const usedSource = usedValueKeys(sourceEntries, from, 'from', entry)
    return element('div', { className: 'value-row', 'data-mode': 'map', 'data-listed': 'true' }, [
      element('code', { className: 'value-source', text: selectedLabel(sourceValue, usedSource.has(sourceValue)) }),
      ruleArrow(),
      renderTargetValue(
        id,
        `源值 ${sourceValue} 的目标值`,
        to,
        entry,
        usedValueKeys(targetEntries, to, 'to', entry),
        setTarget,
      ),
    ])
  })
  const manual = manualEntries.map((entry, index) => {
    const used = usedValueKeys(sourceEntries, from, 'from', entry)
    const id = `value-${entry.key}`
    return element('div', { className: 'value-row', 'data-mode': row.mode }, [
      field(
        '源值',
        literalControl(`${id}-from`, from, entry.from, (value) => updateText(entry, 'from', value), { used }),
      ),
      ...(row.mode === 'map'
        ? [
            ruleArrow(),
            renderTargetValue(
              `${id}-to`,
              '目标值',
              to,
              entry,
              usedValueKeys(targetEntries, to, 'to', entry),
              (value, omit) => {
                entry.omit = omit
                updateText(entry, 'to', value)
              },
            ),
          ]
        : []),
      button(
        '移除',
        () => {
          const next = manualEntries[index + 1] ?? manualEntries[index - 1]
          const focusId = next ? `value-${next.key}-from` : listed.length ? `rule-${row.key}-mode` : addId
          updateRules(() => (row.entries = row.entries.filter((item) => item !== entry)), focusId)
        },
        { 'aria-label': `移除条件 ${index + 1}` },
      ),
    ])
  })
  return element('div', { className: 'value-list' }, [
    ...listed,
    ...manual,
    ...(!listed.length
      ? [
          button(
            isComponentCondition(row.mode) ? '添加替换条件' : '添加值映射',
            () => {
              const entry = newValue()
              updateRules(() => row.entries.push(entry), `value-${entry.key}-from`)
            },
            { id: addId },
          ),
        ]
      : []),
  ])
}

/** 移除后将焦点移到相邻规则或添加按钮。 */
const removeRule = (kind, row) => {
  const rows = state.draft[kind]
  const index = rows.indexOf(row)
  const next = rows[index + 1] ?? rows[index - 1]
  updateRules(() => rows.splice(index, 1), next ? `rule-${next.key}-${kind === 'defaults' ? 'prop' : 'from'}` : 'add-rule')
}

/**
 * 绘制单条源成员映射或弃用规则。
 * @param kind 接口类别。
 * @param row 草稿规则。
 * @param source 源组件。
 * @param target 目标组件。
 * @param hints 接口快照保存的核对结果。
 * @param components 可选的目标组件。
 * @returns 可编辑的映射关系和对应的值条件。
 */
const renderMemberRule = (kind, row, source, target, hints, components) => {
  /** 属性支持值映射和组件替换，插槽及事件使用名称映射。 */
  const allowedModes = kind === 'props'
    ? ['forward', 'map', 'replace', 'discard', ...(row.mode === 'component' ? ['component'] : [])]
    : ['rename', 'discard']
  const usedOrigins = usedMemberKeys(kind, row, 'source', source)
  const usedTargets = usedMemberKeys(kind, row, 'target', target)
  const origins = kind === 'props' ? source.props : source[kind].filter((member) => !usedOrigins.has(memberKey(member)))
  const unusedTargets = target[kind].filter((member) => !usedTargets.has(memberKey(member)))
  /** 能够给出具体名称时，将推荐放到第一位，等待用户确认。 */
  const recommended = recommendedTarget(kind, row.from, unusedTargets, hints)
  /** 显示推荐顺序时保持其它选项顺序。 */
  const choices = [
    ...(recommended ? [[recommended, row.to === recommended ? recommended : `${recommended}（推荐）`]] : []),
    ...target[kind].filter(({ name }) => name !== recommended).map((member) => [
      member.name,
      selectedLabel(member.name, usedTargets.has(memberKey(member))),
    ]),
  ]
  /** 模板中的语义名称用于生成标签。 */
  const kindLabel = memberKinds[kind]
  const id = `rule-${row.key}`
  const detailsId = `${id}-details`
  const replacesComponent = isComponentCondition(row.mode)
  const hasTarget = usesTarget(row)
  const hasDetails = Object.hasOwn(detailLabels, row.mode)
  /** 当前成员决定条件控件的可选值。 */
  const from = source[kind].find(({ name }) => name === row.from)
  const to = target[kind].find(({ name }) => name === row.to)
  const replacement = row.mode === 'replace' ? components.find(({ name }) => name === row.to) : null
  const sourceValues = kind === 'props' ? literalOptions(from) : []
  const listedValues = row.mode === 'map' ? sourceValues : []
  const fields = [
    field(
      `源${kindLabel}`,
      choice(
        `${id}-from`,
        origins.map((member) => [
          member.name,
          selectedLabel([member.name, elementPlusOrigin(member)].filter(Boolean).join(' · '), usedOrigins.has(memberKey(member))),
        ]),
        row.from,
        (value) => {
          updateRules(() => {
            row.from = value
            if (row.mode !== 'replace') row.to = ''
            row.confirmed = false
            const listValues = (row.mode === 'map' || replacesComponent) && literalOptions(origins.find(({ name }) => name === value)).length
            row.entries = listValues || replacesComponent ? [] : row.entries.map((entry) => ({ ...entry, from: '' }))
            if ((row.mode === 'map' || replacesComponent) && !listValues && !row.entries.length) row.entries.push(newValue())
            if (hasDetails) state.open.set(detailsId, true)
          })
        },
        `选择源${kindLabel}`,
      ),
      'rule-from',
    ),
    field(
      '处理方式',
      choice(
        `${id}-mode`,
        allowedModes.map((mode) => [mode, modes[mode]]),
        row.mode,
        (value) => {
          updateRules(() => {
            const convertsOldCondition = row.mode === 'component' && value === 'replace'
            if (row.mode === 'replace' && value !== 'replace') delete row.defaults
            row.mode = value
            row.confirmed = false
            if (!usesTarget(row) || replacesComponent) row.to = ''
            if (!convertsOldCondition && (replacesComponent || isComponentCondition(value))) row.entries = []
            if (value === 'map' && sourceValues.length) row.entries = row.entries.filter(({ to, omit }) => to || omit)
            else if (valueModes.includes(value) && !(isComponentCondition(value) && sourceValues.length) && !row.entries.length) {
              row.entries.push(newValue())
            }
            if (isComponentCondition(value)) state.sample = 0
            if (Object.hasOwn(detailLabels, value)) state.open.set(detailsId, true)
          })
        },
      ),
      'rule-mode',
    ),
    ...(hasTarget || replacesComponent ? [ruleArrow()] : []),
    hasTarget
      ? field(
          `目标${kindLabel}`,
          choice(
            `${id}-to`,
            choices,
            row.to,
            (value) => {
              updateRules(() => {
                row.to = value
                if (listedValues.length) {
                  row.entries = row.entries.filter(({ omit }) => omit)
                } else {
                  for (const entry of row.entries) entry.to = ''
                }
                if (hasDetails) state.open.set(detailsId, true)
              })
            },
            `选择目标${kindLabel}`,
          ),
          'rule-to',
        )
      : row.mode === 'replace'
        ? replacementComponentPicker(`${id}-to`, components, row.to, (value) => {
            updateRules(() => {
              row.to = value
              state.open.set(detailsId, true)
            }, `${id}-to`)
          })
        : replacesComponent
        ? element('div', { className: 'rule-to rule-component-target' }, [
            element('span', { text: '目标组件' }),
            element('code', { text: target.name }),
          ])
        : element('span', { className: 'rule-to rule-no-target', text: `不生成目标${kindLabel}` }),
    button('移除', () => removeRule(kind, row), {
      className: 'button compact rule-remove',
      'aria-label': `移除${kindLabel}规则${row.from ? ` ${row.from}` : ''}`,
    }),
  ]
  /** 弃用原因和确认随规则导出。 */
  const omitsValues = row.mode === 'map' && row.entries.some(({ omit }) => omit)
  const reason = row.mode === 'discard' || omitsValues
    ? field(
        omitsValues ? '值弃用原因' : '弃用原因',
        element('input', {
          id: `${id}-reason`,
          type: 'text',
          value: row.reason,
          placeholder: '说明保留行为或弃用依据',
          oninput: (event) => updateText(row, 'reason', event.target.value),
        }),
      )
    : null
  const confirmation =
    row.mode === 'discard'
      ? element('label', { className: 'confirmation' }, [
          element('input', {
            type: 'checkbox',
            checked: row.confirmed,
            onchange: (event) => updateText(row, 'confirmed', event.target.checked),
          }),
          element('span', { text: `确认弃用此${kindLabel}` }),
        ])
      : null
  let conditions = null
  if (kind === 'props' && valueModes.includes(row.mode)) {
    if (replacesComponent && sourceValues.length) {
      conditions = renderComponentChoices(row, from, sourceValues, source)
    } else {
      conditions = renderValues(row, from, to, listedValues, source, target)
    }
  }
  const defaults = replacement ? renderReplacementDefaults(row, replacement) : null
  const details = hasDetails
    ? disclosure(
        detailsId,
        'rule-details',
        element('span', { text: detailLabels[row.mode] }),
        element('div', { className: 'rule-detail-body' }, [conditions, reason, defaults, confirmation].filter(Boolean)),
        { count: conditions && !replacesComponent && !sourceValues.length ? `${row.entries.length} 项` : undefined, open: false },
      )
    : null
  return element('li', { className: 'rule-entry', 'data-mode': row.mode }, [
    element('div', { className: 'rule-grid mapping-row' }, fields),
    ...(details ? [details] : []),
  ])
}

/** 使用同一套控件编辑常规补值和替换组件的补值。 */
const defaultFields = (row, target, defaults) => {
  const candidates = target.props.filter(supportsLiteral)
  const attributes = new Map(candidates.map((prop) => [prop.name, prop.attribute]))
  const others = defaults.filter((item) => item !== row)
  const used = new Set(others.map(({ prop }) => attributes.get(prop)))
  const prop = candidates.find(({ name }) => name === row.prop)
  const values = prop ? others.filter((item) => attributes.get(item.prop) === prop.attribute) : []
  const id = `rule-${row.key}`
  return [
    field(
      '补值目标属性',
      choice(
        `${id}-prop`,
        candidates.map(({ name, attribute }) => [name, selectedLabel(name, used.has(attribute))]),
        row.prop,
        (value) => updateRules(() => {
          row.prop = value
          row.value = ''
        }),
        '选择目标属性',
      ),
      'rule-to',
    ),
    field('补充值', literalControl(`${id}-value`, prop, row.value, (value) => updateText(row, 'value', value), {
      used: usedValueKeys(values, prop, 'value'),
    }), 'rule-value'),
  ]
}

const renderDefault = (row, target) => {
  return element('li', { className: 'rule-entry' }, [
    element('div', { className: 'rule-grid mapping-row' }, [
      ...defaultFields(row, target, state.draft.defaults),
      button('移除', () => removeRule('defaults', row), {
        className: 'button compact rule-remove',
        'aria-label': `移除补值${row.prop ? ` ${row.prop}` : ''}`,
      }),
    ]),
  ])
}

/** 为当前替换目标编辑只在命中时使用的属性补值。 */
const renderReplacementDefaults = (rule, target) => {
  const defaults = rule.defaults ?? []
  const addId = `rule-${rule.key}-add-default`
  const available = target.props.some(supportsLiteral)
  return element('div', { className: 'replacement-defaults', role: 'group', 'aria-label': '新组件属性' }, [
    element('div', { className: 'replacement-defaults-heading' }, [
      element('h3', { text: '新组件属性' }),
      button('添加属性', () => {
        const row = newRow('defaults')
        updateRules(() => (rule.defaults = [...defaults, row]), `rule-${row.key}-prop`)
      }, { id: addId, disabled: !available }),
    ]),
    ...defaults.map((row, index) => element('div', { className: 'replacement-default-row' }, [
      ...defaultFields(row, target, defaults),
      button('移除', () => {
        const next = defaults[index + 1] ?? defaults[index - 1]
        updateRules(() => (rule.defaults = defaults.filter((item) => item !== row)), next ? `rule-${next.key}-prop` : addId)
      }, { 'aria-label': `移除新组件属性${row.prop ? ` ${row.prop}` : ''}` }),
    ])),
  ])
}

/** 刷新各规则类别的配置进度，保留正在填写的输入框。 */
const renderSectionCoverage = () => {
  /** 计数和实际启用的组件对一致。 */
  const { source, target, catalog } = context()
  if (!source || !target) return
  for (const kind of Object.keys(sections)) {
    /** 只统计完成值校验的规则。 */
    const { configured, total } = ruleCoverage(kind, state.draft[kind], source, target, catalog)
    byId(`${kind}-count`).textContent = `已配置 ${configured} / ${total} 项`
  }
}

/** 绘制映射分类和各分类的草稿。 */
const renderRules = () => {
  /** 可编辑的规则由组件对的接口决定。 */
  const { source, target, catalog } = context()
  const container = byId('rule-sections')
  if (!source || !target) {
    container.replaceChildren(element('p', { className: 'muted', text: '加载组件接口后配置映射。' }))
    return
  }
  const kind = state.ruleKind
  const kindLabel = memberKinds[kind]
  const rows = state.draft[kind]
  const isDefault = kind === 'defaults'
  /** 同名候选和可新增的接口取决于当前草稿。 */
  const hints = catalog.suggestions[`${source.name}/${target.name}`]
  const suggestions = isDefault ? [] : sameNameSuggestions(kind, rows, source, target, hints)
  const available = isDefault
    ? target.props.some(supportsLiteral)
    : source[kind].some(({ name }) => kind === 'props' || !rows.some(({ from }) => from === name))
  const components = kind === 'props' ? catalog.components.filter(({ side }) => side === 'target') : []
  const categories = Object.entries(sections).map(([category, label]) => {
    const id = `rule-category-${category}`
    return element(
      'button',
      {
        id,
        type: 'button',
        className: 'rule-category',
        'aria-pressed': String(category === kind),
        'aria-controls': 'active-rules',
        onclick: () => {
          if (state.ruleKind === category) return
          state.ruleKind = category
          renderRules()
          byId(id).focus({ preventScroll: true })
        },
      },
      [element('span', { text: label }), element('span', { id: `${category}-count`, className: 'rule-coverage' })],
    )
  })
  const column = (label, position, component) =>
    element('span', { className: `rule-column ${position}` }, [
      element('span', { text: label }),
      ...(component ? [element('code', { text: component.name })] : []),
    ])
  const columns = isDefault
    ? [column('目标属性', 'rule-to', target), column('补充值', 'rule-value')]
    : [column(`源${kindLabel}`, 'rule-from', source), column('处理方式', 'rule-mode'), column(`目标${kindLabel}`, 'rule-to', target)]
  const empty = available
    ? `还没有${isDefault ? '补值' : `${kindLabel}映射`}规则。`
    : isDefault
      ? '目标组件没有可补值的属性。'
      : `源组件没有可配置的${kindLabel}。`
  container.replaceChildren(
    element('div', { className: 'rule-categories', role: 'group', 'aria-label': '规则类别' }, categories),
    element('div', { id: 'active-rules', className: 'rule-list' }, [
      element('div', { className: 'rule-actions' }, [
        button(
          isDefault ? '添加补值' : `添加${kindLabel}规则`,
          () => {
            const row = newRow(kind)
            updateRules(() => rows.unshift(row), `rule-${row.key}-${isDefault ? 'prop' : 'from'}`)
          },
          { id: 'add-rule', className: 'button compact primary', disabled: !available },
        ),
        ...(!isDefault
          ? [
              button(
                `采用同名建议${suggestions.length ? `（${suggestions.length}）` : ''}`,
                () => {
                  const additions = sameNameSuggestions(kind, rows, source, target, hints).map((row) => newRow(kind, row))
                  if (additions.length) updateRules(() => rows.unshift(...additions), `rule-${additions[0].key}-from`)
                },
                { disabled: !suggestions.length, 'aria-label': `采用${kindLabel}同名建议` },
              ),
            ]
          : []),
      ]),
      element('div', { className: 'rule-matrix', 'data-kind': kind }, [
        element('div', { className: 'rule-grid mapping-header', 'aria-hidden': 'true' }, [
          ...columns,
          column('操作', 'rule-remove'),
        ]),
        rows.length
          ? element(
              'ul',
              { className: 'rule-rows', role: 'list' },
              rows.map((row) => isDefault
                ? renderDefault(row, target)
                : renderMemberRule(kind, row, source, target, hints, components)),
            )
          : element('p', { className: 'muted rules-empty', text: empty }),
      ]),
    ]),
  )
  renderSectionCoverage()
}

/** 校验映射组并刷新示例代码和保存状态。 */
const renderOutput = () => {
  /** 预览和保存使用同一份校验通过的数据。 */
  const { source, target, catalog } = context()
  const feedback = byId('group-feedback')
  state.output = null
  if (source && target) {
    try {
      state.output = serializeGroup(state.draft, catalog, source, target)
      feedback.textContent = state.dirty ? '校验通过，编辑尚未保存。' : '规则校验通过。'
      feedback.dataset.state = 'ok'
    } catch (error) {
      feedback.textContent = error.message
      feedback.dataset.state = 'error'
    }
  } else {
    feedback.textContent = ''
  }
  /** 规则总数包含正在填写的草稿项。 */
  const count = Object.keys(sections).reduce((total, kind) => total + state.draft[kind].length, 0)
  byId('rule-count').textContent = source && target ? `${count} 条规则` : ''
  renderWorkspaceControls()

  /** 指定组件对的示例可在同一目录中独立切换。 */
  const examples = (catalog?.examples ?? []).filter((sample) => sample.source === source?.name && sample.target === target?.name)
  const replacementConditions = state.output?.props.filter(({ mode }) => mode === 'component') ?? []
  if (replacementConditions.length) {
    examples.unshift({
      label: '命中组件替换条件',
      props: Object.fromEntries(replacementConditions.map(({ from, values }) => [from, values[0]])),
    })
  }
  const replacements = state.output?.props.filter(({ mode }) => mode === 'replace') ?? []
  if (replacements.length) {
    if (!examples.length) examples.push({ label: '未传入条件属性' })
    examples.unshift(...replacements.flatMap(({ from, values, target }) => values.map((value) => ({
      label: `${from}=${JSON.stringify(value)} → ${target}`,
      props: { [from]: value },
    }))))
  }
  /** 恢复浏览时，当前目录可能已经更新了示例。 */
  if (state.sample < 0 || state.sample >= examples.length) state.sample = 0
  const sample = byId('preview-example')
  fillSelect(
    sample,
    examples.map(({ label }, index) => [String(index), label]),
    examples.length ? String(state.sample) : '',
    examples.length ? undefined : '通用接口示例',
  )
  sample.disabled = examples.length < 2

  /** 草稿有错误时保留提示，待补齐字段后显示结果。 */
  const preview = state.output ? previewExample(state.output, source, target, examples[state.sample], catalog) : null
  byId('before-code').textContent = preview?.before ?? '等待配置映射规则'
  byId('after-code').textContent = preview?.after ?? '通过校验后显示示例'
  byId('json-preview').textContent = state.output ? JSON.stringify(state.output, null, 2) : '通过校验后显示映射 JSON'
  byId('preview-issues').hidden = !preview?.issues.length
  byId('preview-issue-list').replaceChildren(...(preview?.issues ?? []).map((text) => element('li', { text })))
}

/** 同步选择区、组件对照、规则和预览。 */
const render = () => {
  renderSelection()
  renderInterfaces()
  renderRules()
  renderOutput()
  renderFileList()
  renderLegacyList()
}

/**
 * 从静态地址读取一个版本化的接口目录。
 * @param url 组件接口快照地址。
 * @param optional 是否允许本机生成的目录尚不存在。
 * @returns 可加入目录列表的组件接口。
 */
const readCatalog = async (url, optional = false) => {
  /** 刷新时重新验证快照，获取站点刚发布的版本。 */
  const response = await fetch(url, { cache: 'no-cache' })
  if (optional && response.status === 404) return null
  if (!response.ok) throw new Error(`无法读取 ${url.pathname.split('/').at(-1)}。`)
  /** 页面只使用通过校验的组件契约。 */
  const catalog = normalizeCatalog(await response.json())
  return {
    catalog,
    title: catalog.label || url.pathname.split('/').at(-1),
    origin: optional ? `本机全量目录 · ${catalog.components.length} 个组件` : catalog.demo ? '示例接口目录' : '已发布的接口目录',
  }
}

/**
 * 从站点自己的目录读取已发布的接口快照。
 */
const loadPublishedCatalogs = async () => {
  /** 相对路径支持 GitHub Pages 的项目子目录。 */
  const directory = new URL('../catalogs/', import.meta.url)
  if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    try {
      /** 默认使用本机安装包生成的全量接口。 */
      const installed = await readCatalog(new URL('installed.local.json', directory), true)
      if (installed) state.catalogs.push(installed)
    } catch (error) {
      catalogFeedback(`本机全量接口无法读取。 ${error.message}`, true)
    }
  }
  try {
    /** 清单固定列出可发布的快照文件。 */
    const response = await fetch(new URL('index.json', directory), { cache: 'no-cache' })
    if (!response.ok) throw new Error('无法读取已发布的接口清单。')
    const files = await response.json()
    if (!Array.isArray(files) || files.some((file) => typeof file !== 'string' || !/^[\w.-]+\.json$/.test(file))) {
      throw new Error('站点接口清单格式无效。')
    }

    /** 单个快照变更或缺失时仍可用其它版本。 */
    const results = await Promise.allSettled(files.map((file) => readCatalog(new URL(file, directory))))
    for (const result of results) {
      if (result.status === 'fulfilled') state.catalogs.push(result.value)
    }
    if (results.some((result) => result.status === 'rejected'))
      catalogFeedback('部分已发布的接口无法读取，可加载本地 JSON。', true)
  } catch (error) {
    catalogFeedback(error.message, true)
  }
  if (state.catalogIndex < 0 && state.catalogs.length) selectCatalog(0)
  else renderSelection()
}

/**
 * 在侧栏报告本地目录操作结果。
 * @param message 简短反馈。
 * @param error 是否为错误。
 * @param results 批量操作的逐项结果。
 */
const directoryFeedback = (message, error = false, results = []) => {
  /** 列表状态与组件接口导入分开展示。 */
  const feedback = byId('directory-feedback')
  feedback.textContent = message
  feedback.hidden = !message
  feedback.dataset.state = error ? 'error' : 'ok'
  const list = byId('operation-results')
  list.replaceChildren(...results.map((text) => element('li', { text })))
  list.hidden = !results.length
}

/** 同步目录权限、保存状态和正在运行的本地操作。 */
const renderWorkspaceControls = () => {
  /** 目录写入能力取决于浏览器和当前站点上下文。 */
  const supported = supportsRuleDirectory()
  const { directory, directoryLoading, readAccess, writeAccess, busy } = state
  const directoryBusy = busy || directoryLoading
  const name = byId('directory-name')
  name.textContent = directory
    ? `${directory.name}${writeAccess ? '' : ' · 待授权'}${state.directoryRemembered ? '' : ' · 仅本次可用'}`
    : '未选择保存目录'
  const choose = byId('choose-directory')
  choose.textContent = directory ? '更换目录' : '选择目录'
  choose.disabled = directoryBusy || !supported
  byId('authorize-directory').hidden = !directory || writeAccess
  byId('authorize-directory').disabled = directoryBusy
  byId('refresh-files').disabled = directoryBusy || !readAccess
  byId('save-group').disabled = directoryBusy || !supported || !state.output
  byId('import-rules').disabled = directoryBusy || !supported
  byId('load-catalog').disabled = busy
  byId('new-group').disabled = busy || state.catalogIndex < 0
  byId('migrate-legacy').disabled = directoryBusy || !supported
  /** 文件操作完成前不接受同时编辑同一草稿。 */
  byId('catalog-panel').inert = busy
  byId('rules-panel').inert = busy
  for (const control of document.querySelectorAll('button.file-entry')) control.disabled = busy
  const activeName = state.activeFile?.name ?? (state.activeLegacy ? '旧草稿' : '新建规则')
  byId('active-file').textContent = `${activeName}${state.dirty ? ' · 未保存' : ''}`
}

/** 展示实际目录中的文件，每份文件都可以独立打开。 */
const renderFileList = () => {
  /** 文件名作为身份，同组件对也能存在多份规则。 */
  const items = state.files.map((file) => {
    const details = file.error ?? `${file.group.label} · ${file.group.source} → ${file.group.target}`
    const contents = [
      element('span', { className: 'file-entry-name', text: file.name }),
      element('span', { className: 'file-entry-details', text: details }),
    ]
    const item = file.error
      ? element('div', { className: 'file-entry' }, contents)
      : element(
          'button',
          {
            type: 'button',
            className: 'file-entry',
            disabled: state.busy,
            'aria-current': String(state.activeFile?.name === file.name),
            onclick: () => runWorkspaceAction(() => openSavedFile(file.name)),
          },
          contents,
        )
    return element('li', {}, [item])
  })

  /** 目录为空或尚未授权时提示对应的操作。 */
  const placeholder = !supportsRuleDirectory()
    ? '请用支持目录授权的桌面 Chrome 或 Edge 打开 HTTPS 或 localhost 页面。'
    : state.directoryLoading
      ? '正在恢复保存目录。'
      : !state.directory
        ? '选择目录后会显示其中的规则文件。'
        : state.readAccess
          ? '此目录暂无规则文件。'
          : '重新授权后可读取文件列表。'
  byId('saved-files').replaceChildren(...(items.length ? items : [element('li', { className: 'muted', text: placeholder })]))
}

/** 保留尚未写入文件的旧稿，供手动恢复。 */
const renderLegacyList = () => {
  byId('legacy-panel').hidden = !state.legacy.length
  byId('legacy-files').replaceChildren(
    ...state.legacy.map((entry) =>
      element('li', {}, [
        element(
          'button',
          {
            className: 'file-entry',
            type: 'button',
            disabled: state.busy,
            onclick: () => runWorkspaceAction(() => openLegacyDraft(entry)),
          },
          [
            element('span', {
              className: 'file-entry-name',
              text: entry.group.draft.label || entry.group.draft.id || '未命名草稿',
            }),
            element('span', {
              className: 'file-entry-details',
              text: `${entry.group.source} → ${entry.group.target} · 编辑后可保存`,
            }),
          ],
        ),
      ]),
    ),
  )
}

/**
 * 展示一次需要做出选择的本地操作。
 * @param title 对话框标题。
 * @param description 对话框说明。
 * @param choices 从左到右的操作选项。
 * @param cancelValue 按 Escape 时返回的安全选项。
 * @returns 用户选中的选项值。
 */
const askWorkspace = (title, description, choices, cancelValue) => {
  /** 对话框使用原生焦点约束，按钮保留用户交互授权。 */
  const dialog = byId('workspace-dialog')
  byId('dialog-title').textContent = title
  byId('dialog-description').textContent = description
  return new Promise((resolve) => {
    /** 点击后立即回到发起操作，保留目录授权所需的用户激活。 */
    const finish = (value) => {
      dialog.oncancel = null
      dialog.close()
      resolve(value)
    }
    byId('dialog-actions').replaceChildren(
      ...choices.map(([value, text]) => button(text, () => finish(value), { autofocus: value === cancelValue })),
    )
    dialog.oncancel = (event) => {
      event.preventDefault()
      finish(cancelValue)
    }
    dialog.showModal()
  })
}

/**
 * 串行处理本地文件和草稿切换，共享错误反馈。
 * @param action 本次操作。
 */
const runWorkspaceAction = async (action) => {
  if (state.busy) return
  state.busy = true
  renderWorkspaceControls()
  try {
    await action()
  } catch (error) {
    if (error.name !== 'AbortError') directoryFeedback(error.message, true)
  } finally {
    state.busy = false
    renderWorkspaceControls()
  }
}

/**
 * 读取所选目录的权限和当前文件，供打开、刷新及启动恢复共用。
 * @param directory 目录句柄。
 * @returns 跟随此目录的文件列表和授权状态。
 */
const inspectDirectory = async (directory) => {
  const readAccess = (await directory.queryPermission({ mode: 'read' })) === 'granted'
  const writeAccess = (await directory.queryPermission({ mode: 'readwrite' })) === 'granted'
  return { directory, readAccess, writeAccess, files: readAccess ? await listRuleFiles(directory) : [] }
}

/** 重新读取当前目录，更新文件列表中显示的磁盘内容。 */
const refreshFiles = async () => {
  if (!state.directory) return
  Object.assign(state, await inspectDirectory(state.directory))
  renderFileList()
  renderWorkspaceControls()
}

/**
 * 使用用户选中的目录句柄，并记住它供下次打开网页。
 * @param directory 已选择的目录。
 */
const adoptDirectory = async (directory) => {
  Object.assign(state, await inspectDirectory(directory))
  state.legacyOffered = false
  renderFileList()
  try {
    await directorySetting(directory)
    state.directoryRemembered = true
  } catch {
    state.directoryRemembered = false
  }
  renderWorkspaceControls()
}

/** 恢复上次选择的目录，权限失效时由用户重新授权。 */
const restoreDirectory = async () => {
  try {
    if (!supportsRuleDirectory()) return
    const directory = await directorySetting()
    if (!directory) return
    Object.assign(state, await inspectDirectory(directory))
    /** 恢复已选目录后，继续通过侧栏处理遗留草稿。 */
    state.legacyOffered = true
  } catch (error) {
    directoryFeedback(`无法打开上次的目录。 ${error.message}`, true)
  } finally {
    state.directoryLoading = false
    renderFileList()
    renderWorkspaceControls()
  }
}

/**
 * 更新侧栏并报告已经完成的写入，列表刷新失败时也保留写入结果。
 * @param message 写入结果。
 * @param error 批处理内是否有错误。
 * @param results 批量操作明细。
 */
const reportFileWrites = async (message, error = false, results = []) => {
  try {
    await refreshFiles()
    directoryFeedback(message, error, results)
  } catch (failure) {
    directoryFeedback(`${message} 文件列表刷新失败。 ${failure.message}`, true, results)
  }
}

/** 在用户触发的保存、导入或授权操作中取得可写目录。 */
const writableDirectory = async () => {
  if (!supportsRuleDirectory()) throw new Error('文件保存需要支持目录授权的桌面 Chrome 或 Edge。')
  /** 首次授权通过目录选择器，此后使用已有的同一目录句柄。 */
  if (!state.directory) {
    await adoptDirectory(await pickRuleDirectory())
    if (state.writeAccess) return state.directory
  }
  if ((await state.directory.requestPermission({ mode: 'readwrite' })) !== 'granted') {
    await refreshFiles()
    throw new Error('保存目录需要读写权限。')
  }
  state.readAccess = true
  state.writeAccess = true
  return state.directory
}

/**
 * 查找版本和组件身份都符合的接口目录。
 * @param sourceName 源组件名。
 * @param targetName 目标组件名。
 * @param tsVersion TS UI 版本。
 * @param tdVersion TD UI 版本。
 * @param demo 旧版草稿原来使用的目录类别。
 * @returns 可以解析此规则的候选目录。
 */
const matchingContexts = (sourceName, targetName, tsVersion, tdVersion, demo = false) =>
  state.catalogs
    .flatMap(({ catalog }, index) => {
      if (catalog.versions[packages.source] !== tsVersion || catalog.versions[packages.target] !== tdVersion) return []
      /** 规则也可能来自只发布部分组件的快照。 */
      const source = catalog.components.find(({ name, side }) => name === sourceName && side === 'source')
      const target = catalog.components.find(({ name, side }) => name === targetName && side === 'target')
      return source && target ? [{ catalog, index, source, target }] : []
    })
    .sort(
      (left, right) =>
        Number(left.catalog.demo !== demo) - Number(right.catalog.demo !== demo) ||
        right.catalog.components.length - left.catalog.components.length,
    )

/**
 * 在目录中找到并校验可用的规则组。
 * @param group 已解析的规则。
 * @returns 编辑草稿和组件目录，缺少对应目录时返回 null。
 */
const prepareRule = (group) => {
  /** 同版本的不同快照可能包含不同的接口范围。 */
  let failure
  for (const entry of matchingContexts(
    group.source,
    group.target,
    group.versions[packages.source],
    group.versions[packages.target],
  )) {
    try {
      const { draft } = restoreMappingGroup(group, entry.catalog, entry.source, entry.target)
      return { ...entry, draft }
    } catch (error) {
      failure ??= error
    }
  }
  if (failure) throw failure
  return null
}

/**
 * 为缺少接口的规则文件说明需要加载的版本。
 * @param group 规则组数据。
 * @returns 可显示的错误。
 */
const missingCatalog = (group) =>
  new Error(
    `请先加载包含 ${group.source}、${group.target} 的接口目录，版本为 TS UI ${group.versions[packages.source]}、TD UI ${group.versions[packages.target]}。`,
  )

/**
 * 将已校验的文件内容置入编辑器。
 * @param file 磁盘上的文件内容及规则组。
 * @param prepared 已匹配的目录与草稿。
 */
const editSavedFile = (file, prepared) => {
  state.catalogIndex = prepared.index
  state.selection = { source: prepared.source.name, target: prepared.target.name }
  beginDraft({ draft: prepared.draft, file })
}

/**
 * 读取文件的完整规则，并使用与它匹配的组件版本。
 * @param name 当前目录中的规则文件名。
 * @returns 文件和已匹配的规则草稿。
 */
const readPreparedFile = async (name) => {
  /** 以磁盘上的当前内容为准。 */
  const file = await readRuleFile(state.directory, name)
  if (!file) {
    await refreshFiles()
    throw new Error(`文件 ${name} 已不存在。`)
  }
  const group = parseRuleFile(file.text)
  if (name !== `${group.id}.json`) throw new Error('文件名与规则标识不一致，可通过导入规则保存为正确的名称。')
  const prepared = prepareRule(group)
  if (!prepared) throw missingCatalog(group)
  return { file: { name, text: file.text, group }, prepared }
}

/**
 * 将新建或导入的规则写入目录，并处理同名文件。
 * @param directory 保存目录。
 * @param group 要写入的规则。
 * @returns 写入的文件，跳过时返回 null。
 */
const placeRule = async (directory, group) => {
  /** 副本只更改本次保存的数据。 */
  let candidate = group
  while (true) {
    const name = `${candidate.id}.json`
    const current = await readRuleFile(directory, name)
    /** 文件系统可能将大小写不同的名称解析到同一个文件。 */
    const differentName = current && current.name !== name
    /** 导入覆盖当前文件时也保护尚未保存的编辑。 */
    const editing = state.activeFile?.name === name && state.dirty
    if (current || editing) {
      const choice = await askWorkspace(
        '同名规则文件',
        `${current?.name ?? name} 已在当前目录使用。${editing ? '覆盖会放弃当前文件未保存的修改。' : ''}`,
        [...(differentName ? [] : [['overwrite', '覆盖']]), ['copy', '另存为副本'], ['skip', '跳过']],
        'skip',
      )
      if (choice === 'skip') return null
      if (choice === 'copy') {
        candidate = { ...candidate, id: await nextCopyId(directory, group.id) }
        continue
      }
    }
    /** 确认期间出现新的磁盘变化时重新检查冲突。 */
    const saved = await writeRuleFile(directory, candidate, current?.text ?? null)
    if (saved) return saved
  }
}

/**
 * 保存当前已打开的文件，并保护工作台外发生的磁盘改动。
 * @param directory 保存目录。
 * @param group 当前编辑的规则组。
 * @returns 保存后的文件，取消或重新加载时返回 null。
 */
const saveOpenedFile = async (directory, group) => {
  const { name, text } = state.activeFile
  while (true) {
    const current = await readRuleFile(directory, name)
    if (current && current.name !== name) throw new Error(`磁盘文件已更名为 ${current.name}，请核对文件名后刷新列表。`)
    const expected = current?.text ?? null
    if (expected !== text) {
      const choice = await askWorkspace(
        '文件已在外部更改',
        current ? `${name} 的磁盘内容与打开时不同。` : `${name} 已不在目录中，可以重新保存。`,
        [...(current ? [['reload', '重新加载']] : []), ['overwrite', current ? '确认覆盖' : '重新保存'], ['cancel', '继续编辑']],
        'cancel',
      )
      if (choice === 'cancel') return null
      if (choice === 'reload') {
        const { file, prepared } = await readPreparedFile(name)
        editSavedFile(file, prepared)
        directoryFeedback(`已重新加载 ${name}。`)
        return null
      }
    }
    const saved = await writeRuleFile(directory, group, expected)
    if (saved) return saved
  }
}

/**
 * 尝试清理已落盘的旧缓存，并刷新待恢复列表。
 * @param entry 旧草稿条目。
 * @returns 清理后该条目是否已移除。
 */
const clearMigratedDraft = (entry) => {
  try {
    removeLegacyDraft(entry)
  } catch {
    return false
  }
  state.legacy = readLegacyDrafts()
  renderLegacyList()
  return !state.legacy.some(({ key }) => key === entry.key)
}

/** 将当前通过校验的草稿保存到实际文件。 */
const saveCurrent = async () => {
  if (!state.output) throw new Error('请先补全规则中的校验项。')
  /** 在用户点击保存的操作里获取目录权限。 */
  const directory = await writableDirectory()
  const group = state.output
  const saved = state.activeFile ? await saveOpenedFile(directory, group) : await placeRule(directory, group)
  if (!saved) return false

  /** 只有文件落盘后才清除未保存状态。 */
  state.activeFile = saved
  state.draft.id = saved.group.id
  byId('group-id').value = saved.group.id
  state.dirty = false
  const cleared = !state.activeLegacy || clearMigratedDraft(state.activeLegacy)
  state.activeLegacy = null
  renderSelection()
  renderOutput()
  await reportFileWrites(`已保存 ${saved.name}。${cleared ? '' : '旧草稿仍可在待迁移列表中查看。'}`, !cleared)
  return true
}

/** 离开当前编辑时，保留选择继续编辑和先保存的机会。 */
const allowWorkspaceChange = async () => {
  if (!state.dirty) return true
  const choice = await askWorkspace(
    '有未保存的修改',
    '先保存当前规则，或放弃修改后继续切换。',
    [
      ['discard', '放弃修改'],
      ['save', '保存并切换'],
      ['stay', '继续编辑'],
    ],
    'stay',
  )
  if (choice === 'save') return saveCurrent()
  return choice === 'discard'
}

/**
 * 从文件导航打开准确的一份规则。
 * @param name 文件名。
 */
const openSavedFile = async (name) => {
  if (state.activeFile?.name === name) return
  await publishedCatalogs
  const initial = await readPreparedFile(name)
  const checkAgain = state.dirty
  if (!(await allowWorkspaceChange())) return
  const { file, prepared } = checkAgain ? await readPreparedFile(name) : initial
  editSavedFile(file, prepared)
  directoryFeedback(`已打开 ${name}。`)
}

/**
 * 选择旧草稿的版本目录，保留不完整的规则供继续填写。
 * @param entry 旧版记录。
 */
const openLegacyDraft = async (entry) => {
  await publishedCatalogs
  const { source, target, draft } = entry.group
  const [prepared] = matchingContexts(source, target, entry.tsVersion, entry.tdVersion, entry.demo)
  if (!prepared) throw new Error(`请先加载包含 ${source}、${target} 的旧草稿对应版本目录。`)
  if (!(await allowWorkspaceChange())) return
  state.catalogIndex = prepared.index
  state.selection = { source, target }
  beginDraft({ draft, legacy: entry })
  directoryFeedback('已打开旧草稿。保存成功后会清理对应的旧记录。')
}

/**
 * 保存后更新被导入覆盖的活动文件。
 * @param saved 导入或迁移的文件写入结果。
 */
const syncReplacedFile = (saved) => {
  if (saved.name !== state.activeFile?.name) return
  const prepared = prepareRule(saved.group)
  if (prepared) editSavedFile(saved, prepared)
  else beginDraft()
}

/**
 * 将选中的映射组复制到目录，分别报告每个结果。
 * @param files 文件输入控件选中的规则文件。
 */
const importRules = async (files) => {
  /** 用户还未选目录时通过另一个点击完成系统授权。 */
  const granted = state.directory && (await state.directory.queryPermission({ mode: 'readwrite' })) === 'granted'
  if (!granted) {
    const choice = await askWorkspace(
      '导入到保存目录',
      '选择或授权保存目录后，将所选规则复制到该目录。',
      [
        ['continue', state.directory ? '授权并导入' : '选择目录并导入'],
        ['cancel', '取消'],
      ],
      'cancel',
    )
    if (choice === 'cancel') return
  }
  const directory = await writableDirectory()
  await publishedCatalogs

  /** 每个条目独立校验和写入，失败时继续处理下一份。 */
  const results = []
  let imported = 0
  let skipped = 0
  let failed = 0
  for (const file of files) {
    try {
      const group = parseRuleFile(await file.text())
      /** 已加载相应版本时，复用组件契约校验。 */
      prepareRule(group)
      const saved = await placeRule(directory, group)
      if (!saved) {
        skipped++
        results.push(`${file.name} · 已跳过`)
        continue
      }
      syncReplacedFile(saved)
      results.push(`${file.name} · 已保存为 ${saved.name}`)
      imported++
    } catch (error) {
      failed++
      results.push(`${file.name} · ${error.message}`)
    }
  }
  await reportFileWrites(`已导入 ${imported} 份规则，跳过 ${skipped} 份，${failed} 份有错误。`, failed > 0, results)
  await offerLegacyMigration()
}

/**
 * 根据旧记录生成能用现有迁移器读取的规则。
 * @param entry 旧草稿记录。
 * @returns 通过校验的映射组。
 */
const serializeLegacy = (entry) => {
  const { source, target, draft } = entry.group
  /** 优先用原来的目录类型，也支持同版本的全量目录。 */
  let failure
  for (const candidate of matchingContexts(source, target, entry.tsVersion, entry.tdVersion, entry.demo)) {
    try {
      return serializeGroup(draft, candidate.catalog, candidate.source, candidate.target)
    } catch (error) {
      failure ??= error
    }
  }
  if (failure) throw failure
  throw new Error(`请先加载包含 ${source}、${target} 的旧草稿对应版本目录。`)
}

/** 批量迁移已确认的旧草稿，保留仍需完善的记录。 */
const migrateLegacyDrafts = async () => {
  const directory = await writableDirectory()
  await publishedCatalogs
  const results = []
  let migrated = 0
  let failed = 0
  for (const entry of [...state.legacy]) {
    const name = entry.group.draft.label || entry.group.draft.id || '未命名草稿'
    try {
      const saved = await placeRule(directory, serializeLegacy(entry))
      if (!saved) {
        results.push(`${name} · 已跳过`)
        continue
      }
      syncReplacedFile(saved)
      const cleared = clearMigratedDraft(entry)
      if (cleared) migrated++
      else failed++
      if (state.activeLegacy?.key === entry.key) state.activeLegacy = null
      results.push(`${name} · 已保存为 ${saved.name}${cleared ? '' : '，旧记录仍待清理'}`)
    } catch (error) {
      failed++
      results.push(`${name} · 待完善。 ${error.message}`)
    }
  }
  renderLegacyList()
  await reportFileWrites(`已迁移 ${migrated} 份草稿，尚有 ${state.legacy.length} 份待处理。`, failed > 0, results)
}

/**
 * 目录首次授权或手动迁移时，先确认如何处理旧草稿。
 * @param manual 是否为用户主动发起的迁移。
 */
const offerLegacyMigration = async (manual = false) => {
  if (!state.legacy.length || (!manual && (!state.writeAccess || state.legacyOffered))) return
  state.legacyOffered = true
  const action = await askWorkspace(
    '迁移旧草稿',
    `浏览器里还有 ${state.legacy.length} 份旧草稿。确认后会将已完成的规则写入保存目录。`,
    [
      ['migrate', '迁移旧草稿'],
      ['later', '稍后'],
    ],
    'later',
  )
  if (action === 'migrate') await migrateLegacyDrafts()
}

/**
 * 导入接口目录，已编辑的规则可继续在当前目录中使用。
 * @param file 浏览器文件选择器返回的文件。
 */
const importCatalog = async (file) => {
  if (!file) return
  try {
    const catalog = normalizeCatalog(JSON.parse(await file.text()))
    state.catalogs.push({ catalog, title: catalog.label || file.name, origin: `本地文件 · ${file.name}` })
    if (!state.activeFile && !state.dirty) selectCatalog(state.catalogs.length - 1)
    else renderSelection()
    catalogFeedback(`已加载 ${catalog.components.length} 个组件。`)
  } catch (error) {
    catalogFeedback(error instanceof SyntaxError ? '接口文件的 JSON 格式无效。' : error.message, true)
  }
}

byId('load-catalog').addEventListener('click', () => byId('catalog-file').click())
byId('catalog-file').addEventListener('change', (event) => {
  const file = event.target.files[0]
  event.target.value = ''
  return runWorkspaceAction(() => importCatalog(file))
})
byId('import-rules').addEventListener('click', () => byId('rule-file-input').click())
byId('rule-file-input').addEventListener('change', (event) => {
  const files = [...event.target.files]
  event.target.value = ''
  if (files.length) return runWorkspaceAction(() => importRules(files))
})
byId('save-group').addEventListener('click', () =>
  runWorkspaceAction(async () => {
    if (await saveCurrent()) await offerLegacyMigration()
  }),
)
byId('choose-directory').addEventListener('click', () =>
  runWorkspaceAction(async () => {
    /** 取消选择时保留原先选中的文件和草稿。 */
    const changing = Boolean(state.directory)
    if (changing && !(await allowWorkspaceChange())) return
    await adoptDirectory(await pickRuleDirectory())
    if (changing) beginDraft()
    directoryFeedback(`已选择目录 ${state.directory.name}。`)
    await offerLegacyMigration()
  }),
)
byId('authorize-directory').addEventListener('click', () =>
  runWorkspaceAction(async () => {
    await writableDirectory()
    await refreshFiles()
    directoryFeedback(`已授权目录 ${state.directory.name}。`)
    await offerLegacyMigration()
  }),
)
byId('refresh-files').addEventListener('click', () =>
  runWorkspaceAction(async () => {
    await refreshFiles()
    directoryFeedback('已更新文件列表。')
  }),
)
byId('migrate-legacy').addEventListener('click', () => runWorkspaceAction(() => offerLegacyMigration(true)))
byId('new-group').addEventListener('click', () =>
  runWorkspaceAction(async () => {
    if (await allowWorkspaceChange()) beginDraft()
  }),
)
byId('reset-group').addEventListener('click', () =>
  runWorkspaceAction(async () => {
    if (!(await allowWorkspaceChange())) return
    if (state.activeFile) {
      const { file, prepared } = await readPreparedFile(state.activeFile.name)
      editSavedFile(file, prepared)
    } else beginDraft()
  }),
)
byId('catalog-select').addEventListener('change', (event) => {
  const next = Number(event.target.value)
  event.target.value = String(state.catalogIndex)
  return runWorkspaceAction(async () => {
    if (await allowWorkspaceChange()) {
      selectCatalog(next)
      catalogFeedback('')
    }
  })
})
for (const side of ['source', 'target', 'reference']) {
  byId(`${side}-filter`).addEventListener('input', () => renderComponentSelect(side))
}
for (const side of ['source', 'target']) {
  byId(`${side}-component`).addEventListener('change', (event) => {
    const next = event.target.value
    event.target.value = state.selection[side]
    if (!next) return
    return runWorkspaceAction(async () => {
      if (!(await allowWorkspaceChange())) return
      state.selection[side] = next
      if (side === 'source') {
        const { catalog } = context()
        state.selection.target = targetForSource(catalog, next)
      }
      beginDraft()
      catalogFeedback('')
    })
  })
}
byId('reference-component').addEventListener('change', (event) => {
  updateText(state.draft, 'reference', event.target.value)
  renderInterfaces()
})
byId('interface-tabs').addEventListener('click', (event) => {
  const kind = event.target.closest('[data-kind]')?.dataset.kind
  if (!kind) return
  state.kind = kind
  renderInterfaces()
})
for (const key of ['label', 'id']) {
  byId(`group-${key}`).addEventListener('input', (event) => updateText(state.draft, key, event.target.value))
}
byId('preview-example').addEventListener('change', (event) => {
  state.sample = Number(event.target.value)
  renderOutput()
})
window.addEventListener('beforeunload', (event) => {
  if (!state.dirty) return
  event.preventDefault()
  event.returnValue = ''
})
beginDraft()
/** 规则文件打开前等待已发布的接口和本机目录就绪。 */
const publishedCatalogs = loadPublishedCatalogs()
await Promise.all([publishedCatalogs, restoreDirectory()])
