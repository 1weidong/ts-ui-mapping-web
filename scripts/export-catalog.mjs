import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { normalizeCatalog, referenceCandidates } from '../src/catalog.js'

/**
 * 将 TypeScript 打印的绝对导入路径转换为包名及包内路径。
 * @param type 类型或签名文本。
 * @param member 组件及成员名称，用于定位无法转换的引用。
 * @returns 可跨安装目录使用的类型文本。
 */
const rewriteTypeImports = (type, member) =>
  type.replace(/\bimport\(\s*(["'])([^"'\r\n]+)\1\s*\)/g, (expression, quote, specifier) => {
    /** TypeScript 可在类型文本中使用不同系统的路径分隔符。 */
    const path = specifier.replace(/\\+/g, '/')
    if (!/^(?:\/|[a-z]:\/|file:\/\/)/i.test(path)) return expression

    /** pnpm 等布局可能包含多层 node_modules，以最内层的包路径为准。 */
    const marker = '/node_modules/'
    const start = path.lastIndexOf(marker)
    if (start < 0) throw new Error(member + ' 的类型引用缺少组件包内路径。')
    return 'import(' + quote + path.slice(start + marker.length) + quote + ')'
  })

/**
 * 处理发布版目录中的属性类型、插槽签名和事件签名。
 * @param snapshot 已通过格式校验的组件快照。
 */
const preparePublicSnapshot = (snapshot) => {
  /** 属性和具名接口使用不同字段保存类型声明。 */
  const typeFields = [
    ['props', 'type'],
    ['slots', 'signature'],
    ['events', 'signature'],
  ]
  for (const component of snapshot.components) {
    for (const [kind, field] of typeFields) {
      for (const member of component[kind]) {
        member[field] = rewriteTypeImports(member[field], component.name + '.' + member.name)
      }
    }
  }
}

/**
 * 在已安装组件库的开发环境中生成可交给设计师的接口快照。
 * @param args 命令行参数。
 */
const run = async (args) => {
  /** 可指定少量组件，便于按迁移计划分发接口数据。 */
  const { values } = parseArgs({
    args,
    options: {
      migrator: { type: 'string' },
      'project-root': { type: 'string' },
      output: { type: 'string' },
      source: { type: 'string', multiple: true },
      target: { type: 'string', multiple: true },
      reference: { type: 'string', multiple: true },
      'all-references': { type: 'boolean' },
      public: { type: 'boolean' },
      replace: { type: 'boolean' },
      label: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log('用法 npm run export:catalog -- --migrator 迁移工具目录 --project-root Vue项目目录 --output 接口文件.json')
    console.log('可选 --source TsAlert --target TdAlert --reference ElAlert --label 提示条，组件参数可重复。')
    console.log('--all-references 导出全部 Element Plus 组件，--replace 更新指定的快照。')
    console.log('--public 使用组件包内路径生成发布版接口快照。')
    return
  }
  if (!values.migrator || !values['project-root'] || !values.output?.endsWith('.json')) {
    throw new Error('请提供 --migrator、--project-root 和 .json 输出路径。')
  }

  /** 仅生成快照时调用已有的本地组件解析器。 */
  const entry = pathToFileURL(resolve(values.migrator, 'src/index.mjs'))
  const { createComponentCatalog } = await import(entry.href)
  /** 推荐数据与目录使用同一份组件契约和安装版本。 */
  const adviceEntry = pathToFileURL(resolve(values.migrator, 'src/ts-ui-migration-recommendations.mjs'))
  const { recommendMembers, recommendTargetComponent } = await import(adviceEntry.href)
  /** 组件的版本和实际接口来自待迁移项目。 */
  const catalog = createComponentCatalog(resolve(values['project-root']))
  /**
   * 按所选组件名解析该库的公开接口。
   * @param names 要导出的组件名。
   * @param available 组件库中的有效名称。
   * @param label 用于提示的组件库名。
   * @returns 已解析的组件声明。
   */
  const readComponents = (names, available, label) => {
    /** 先构建索引，批量校验组件是否来自指定库。 */
    const allowed = new Set(available)
    return [...new Set(names)].map((name) => {
      if (!allowed.has(name)) throw new Error(`${label} 库中未找到组件 ${name}。`)
      return catalog.getComponent(name)
    })
  }

  /** 默认从当前项目提取两套库的迁移组件。 */
  const sources = values.source ?? catalog.sources
  const targets = values.target ?? catalog.targets
  /** 源码引用和同名关系都来自这次实际导出的组件。 */
  const components = [...readComponents(sources, catalog.sources, 'TS UI'), ...readComponents(targets, catalog.targets, 'TD UI')]
  /** 可显式限制对照范围，也可由发布组件的关系推导。 */
  const references =
    values.reference ??
    (values['all-references']
      ? catalog.references
      : components.flatMap((component) => referenceCandidates(component).filter((name) => catalog.references.includes(name))))
  components.push(...readComponents(references, catalog.references, 'Element Plus'))

  /** 导出选中组件对及已知对应组件的推荐，避免遍历所有组合。 */
  const suggestions = Object.fromEntries(
    [...new Set(sources)].flatMap((name) => {
      /** 显式选择一个目标时以该配对为准。 */
      const target = targets.length === 1 ? targets[0] : recommendTargetComponent(name, catalog)?.name
      return targets.includes(target) ? [[`${name}/${target}`, recommendMembers(name, target, catalog)]] : []
    }),
  )

  /** 统一快照格式，去掉运行时状态和安装位置。 */
  const snapshot = normalizeCatalog({
    schemaVersion: 1,
    label: values.label,
    versions: catalog.versions,
    referenceVersion: catalog.referenceVersion,
    components,
    suggestions,
  })
  if (values.public) preparePublicSnapshot(snapshot)

  /** 由调用者明确选择文件位置。 */
  const output = resolve(values.output)
  /** 更新同一快照时原子替换，页面随时都能读取完整数据。 */
  const content = `${JSON.stringify(snapshot, null, 2)}\n`
  if (values.replace) {
    /** 在相同目录中生成临时文件。 */
    const temporary = `${output}.${randomUUID()}.tmp`
    await writeFile(temporary, content, { flag: 'wx' })
    try {
      await rename(temporary, output)
    } finally {
      await rm(temporary, { force: true })
    }
  } else {
    await writeFile(output, content, { flag: 'wx' })
  }
  console.log(`已导出 ${snapshot.components.length} 个组件 · ${output}`)
}

try {
  await run(process.argv.slice(2))
} catch (error) {
  console.error(`导出失败 · ${error.message}`)
  process.exitCode = 1
}
