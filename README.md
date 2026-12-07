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
- 「示例预览」按当前规则转换样例模板，并列出待核对的接口。可将保存目录中的 JSON 交给开发，在对应 Vue 项目中用迁移器导入。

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

GitHub Free 的项目站点公开。`catalogs/index.json` 列出随站点发布的接口快照。要发布另一份获准公开的接口数据，将对应 JSON 放到 `catalogs/` 并更新清单。本机全量快照已加入 Git 忽略列表。设计师可以通过「加载组件接口」载入团队提供的接口。目录授权和文件读写在设计师使用的桌面浏览器中完成，站点可继续通过 GitHub Pages 静态部署。
