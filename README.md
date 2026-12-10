# 组件映射工作台

独立的静态网页。设计师在这里对照 TS UI、TD UI 和可选的 Element Plus 接口，配置规则并将 JSON 直接保存到本地目录。开发在目标 Vue 项目里用 `ts-ui-migrator` 导入规则、预览文件并执行替换。

## 本机打开

从本项目根目录启动静态服务，再用桌面 Chrome 或 Edge 打开 `http://127.0.0.1:4173/`。

```bash
python3 -m http.server 4173 --bind 127.0.0.1
```

本机打开时会优先加载 `catalogs/installed.local.json`。源组件、目标组件和 Element Plus 对照可以按名称搜索，也可以直接展开下拉框选择。页面另带一份 `TsAlert → TdAlert` 示例目录，附带 `ElAlert` 对照。

## 保存和编辑规则文件

- 首次点击「保存」时选择本地目录。保存后生成 `<规则标识>.json`，再次保存更新当前打开的文件。检测到文件已被外部修改时，可重新加载或确认覆盖。
- 「已保存文件」列出该目录里的规则文件。点击文件会按记录的组件和版本打开映射。同一个组件对可以用不同的标识保存多份规则。
- 切换文件、更换目录或新建规则时，未保存的编辑可先保存、放弃或继续编辑。编辑内容在点击「保存」后才写入文件。
- 浏览器在 IndexedDB 中记住目录句柄。刷新或再次打开同一站点时，沿用该目录。浏览器收回访问权限时，点击「重新授权」。
- 源属性、插槽和事件也会列出从 TS UI 包装层确认继承或转发的 Element Plus 接口，并标注底层组件。对照组件可以用于查看完整接口。

「示例预览」按当前规则转换样例模板，并列出待核对的接口。可将保存目录中的 JSON 交给开发，在对应 Vue 项目中用迁移器导入。

在「按值映射」中，目标值可选「弃用」，并填写弃用原因。同一条规则可为其他源值配置目标值，所有已配置的值都弃用时可将目标属性留空。混合映射保存为格式版本 5 的 JSON。

### 按源值替换整个组件

在页面上方选择常规目标组件，再添加属性规则并选择「映射到新组件」。例如在 `TsInput → TdInput` 的映射组里，可以为 `type="textarea"` 选择 `TdTextarea`，再添加一条 `type="number"` 选择 `TdNumberInput`。每条规则右侧都可以指定目标组件，同一源属性的每个值最多对应一个替换目标。

已在其他规则或条件中选择的属性和值会标记「已选」，仍可再次选择。在该规则的「新组件属性」中可添加只对选中组件生效的补值，例如为 `TdTextarea` 添加 `autoGrow=true`。实例缺少该目标属性时，优先使用这条替换规则的补值，再使用通用补值。

未匹配任何替换规则时应用常规映射。格式版本 4 支持新组件补值，可以交给兼容的迁移器通过 `--rules` 加载。

## 批量导入和迁移旧草稿

点击「导入规则」可多选 JSON 文件。网页按每份规则内部的标识命名，并复制到保存目录。同名时可覆盖、另存为副本或跳过。逐项结果显示在文件导航上方。

打开规则时如果缺少匹配版本，使用「加载组件接口」载入对应的接口 JSON，再从文件导航打开规则。选好目录后可确认迁移旧草稿。成功写入文件的旧记录会清理，待完善或跳过的草稿可从「待迁移草稿」继续编辑。

## 使用项目的组件接口

使用 Node 20 或更新版本，从本项目已安装的三套库生成或更新本机全量目录。

```bash
node scripts/export-catalog.mjs \
  --migrator /Users/zhangweidong/workspace/ts-ui-migrator \
  --project-root . --all-references --replace \
  --label '本机全量组件' --output catalogs/installed.local.json
```

也可从其它 Vue 项目导出少量接口。下面以 Tapstitch 为例。

```bash
node scripts/export-catalog.mjs \
  --migrator /Users/zhangweidong/workspace/ts-ui-migrator \
  --project-root /Users/zhangweidong/workspace/tapstitch2/tapstitch \
  --source TsAlert --target TdAlert --reference ElAlert \
  --output /private/tmp/tapstitch-alert-catalog.json
```

`--source`、`--target` 和 `--reference` 可以分别重复使用。省略前两项会导出对应组件库的全部组件。省略 `--reference` 时，会根据导出组件的源码引用和同名关系，自动带上已安装的 Element Plus 对照组件。网页选择组件后会优先展示源码关联的对照，也可以手动更换。网页的「加载组件接口」接受该脚本生成的接口格式，也支持包含 `versions` 和 `components` 的旧版快照。网页在当前浏览器中读取所选文件。

接口快照的 `versions` 来自目标项目实际安装的组件包。保存的映射组会带上这组版本。开发在对应的 Vue 项目中使用本地编辑器导入，再核对实际页面上的效果和未匹配原因。

## GitHub Pages

将代码提交到独立仓库，在 **Settings → Pages** 选择 **Deploy from a branch**，来源选 **main** 和 **/(root)**。项目地址形如 `https://<账号>.github.io/ts-ui-mapping-web/`。网页资源和接口清单均使用相对路径。

线上默认加载发布清单第一项 `catalogs/full.json`。该目录包括 TS UI、TD UI 和 Element Plus 的全量接口。示例目录可从「组件接口目录」切换。本机预览优先使用 `catalogs/installed.local.json`。

组件库升级后，从项目根目录重新生成发布版，并把 `--migrator` 指向本机的迁移工具。

```bash
node scripts/export-catalog.mjs \
  --migrator /path/to/ts-ui-migrator \
  --project-root . --all-references --public --replace \
  --label '全量组件' --output catalogs/full.json
```

`--public` 将类型签名里的绝对路径改为包名及包内路径。确认接口数据可以公开后，将更新后的快照提交到发布分支。GitHub Pages 的访客可以下载站点中的接口 JSON。
