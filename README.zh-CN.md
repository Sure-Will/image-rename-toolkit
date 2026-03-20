# Image Rename Toolkit

[English README](./README.md)

> 基于 Paste image rename 的独立发布版本，新增了重复编号补零和中英文设置界面。

Image Rename Toolkit 是在 [`reorx/obsidian-paste-image-rename`](https://github.com/reorx/obsidian-paste-image-rename) 基础上修改并独立发布的版本，并非原作者的官方更新。

## 这版新增了什么

- 支持重复编号补零，可以生成 `image-01`、`image-02`、`image-03`
- 支持设置页中英文切换
- 使用新的插件 ID 和发布身份，便于独立分发

## 上游与许可

- 上游项目：[`reorx/obsidian-paste-image-rename`](https://github.com/reorx/obsidian-paste-image-rename)
- 原作者：`Reorx`
- 许可证：`MIT`
- 本仓库保留原许可证，并在相同许可证下发布新增修改

## 安装

### 社区插件安装

如果后续通过了 Obsidian 社区插件审核，可以直接在社区插件市场里安装。

### 手动安装

将 release 中的以下文件复制到你的 vault 插件目录：

- `main.js`
- `manifest.json`
- `styles.css`

目标目录：

`.obsidian/plugins/image-rename-toolkit/`

## 使用方式

### 基础用法

安装插件后，在任意笔记中粘贴图片，就会出现重命名输入框。

- 输入新名字后点击 `Rename`
- 或者直接按回车

插件会重命名附件文件，并自动更新笔记中的内部链接。

如果你把设置中的 `Image name pattern` 设成 `{{fileName}}`，新文件名会默认使用当前笔记的文件名。

### 使用 `imageNameKey` frontmatter

如果你在同一篇笔记里需要插入很多图片，可以在 frontmatter 里设置：

```yaml
---
imageNameKey: my-blog
---
```

之后再粘贴图片时，`New name` 会自动用这个值作为基础名称。

### 重复名称编号

当目标目录里已经存在同名文件时，插件会自动追加编号。

默认格式类似：

- `my-blog-1.png`
- `my-blog-2.png`
- `my-blog-3.png`

如果把 `Duplicate number minimum digits` 设为 `2`，就会变成：

- `my-blog-01.png`
- `my-blog-02.png`
- `my-blog-03.png`

### 批量重命名

插件保留了上游已有的两类批量能力：

- `Batch rename embedded files (in the current file)`
- `Batch rename all images instantly (in the current file)`

前者适合按规则批量替换当前文档中的附件名，后者适合按当前设置直接批量整理图片。

### 处理所有附件

默认情况下，插件主要处理 Obsidian 粘贴时生成的图片附件。

如果开启 `Handle all attachments`：

- 新增的非图片附件也能被纳入处理范围
- 可以配合 `Exclude extension pattern` 排除不想处理的扩展名

## 主要设置

### 图片命名模式

用于控制新文件名如何生成。

可用变量：

- `{{fileName}}`：当前笔记文件名，不包含 `.md`
- `{{dirName}}`：当前笔记所在目录名
- `{{imageNameKey}}`：从 frontmatter 的 `imageNameKey` 读取
- `{{DATE:$FORMAT}}`：按 Moment.js 格式生成日期

示例：

- `{{fileName}}`
- `{{imageNameKey}}`
- `{{imageNameKey}}-{{DATE:YYYYMMDD}}`

### 重复编号放在开头或结尾

开启后编号会变成前缀，例如：

- `01-image`

关闭时编号在后面，例如：

- `image-01`

### 重复编号分隔符

控制编号和文件名之间的分隔符，例如 `-`、`_`。

### 重复编号最少位数

控制编号是否补零：

- `1`：`image-1`
- `2`：`image-01`
- `3`：`image-001`

### 始终添加重复编号

开启后，即使没有重名，也会追加编号。

### 自动重命名

开启后，粘贴图片时不再弹出确认框，而是直接按规则改名。

### 禁用重命名通知

如果你不想看到插件自己的重命名提示，可以开启这个选项。

注意：Obsidian 自己因为链接变化弹出的通知不受这个开关影响。

## 常见问题

### 粘贴图片后没有弹出重命名框

常见原因包括：

- 当前附件不是以 Obsidian 默认的粘贴方式创建
- 你是在系统文件管理器里直接复制文件
- 需要开启 `Handle all attachments`

## 说明

这个版本的目标是保留原插件成熟的工作流，同时补齐更适合中文用户和顺序命名习惯的能力。
