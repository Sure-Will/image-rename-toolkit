/* TODOs:
 * - [x] check name existence when saving
 * - [x] imageNameKey in frontmatter
 * - [x] after renaming, cursor should be placed after the image file link
 * - [x] handle image insert from drag'n drop
 * - [ ] select text when opening the renaming modal, make this an option
 * - [ ] add button for use the current file name, imageNameKey, last input name,
 *       segments of last input name
 * - [x] batch rename all pasted images in a file
 * - [ ] add rules for moving matched images to destination folder
 */
import {
  App,
  HeadingCache,
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TAbstractFile,
  TFile,
} from 'obsidian';

import { ImageBatchRenameModal } from './batch';
import { renderTemplate } from './template';
import {
  createElementTree,
  DEBUG,
  debugLog,
  escapeRegExp,
  lockInputMethodComposition,
  NameObj,
  path,
  sanitizer,
} from './utils';

type SettingsLanguage = 'zh' | 'en'

interface PluginSettings {
	// {{imageNameKey}}-{{DATE:YYYYMMDD}}
	language: SettingsLanguage
	imageNamePattern: string
	dupNumberAtStart: boolean
	dupNumberDelimiter: string
	dupNumberMinDigits: number
	dupNumberAlways: boolean
	autoRename: boolean
	handleAllAttachments: boolean
	excludeExtensionPattern: string
	disableRenameNotice: boolean
}

const DEFAULT_SETTINGS: PluginSettings = {
	language: 'zh',
	imageNamePattern: '{{fileName}}',
	dupNumberAtStart: false,
	dupNumberDelimiter: '-',
	dupNumberMinDigits: 1,
	dupNumberAlways: false,
	autoRename: false,
	handleAllAttachments: false,
	excludeExtensionPattern: '',
	disableRenameNotice: false,
}

const PASTED_IMAGE_PREFIX = 'Pasted image '
const DUP_NUMBER_MIN_DIGITS_MIN = 1
const DUP_NUMBER_MIN_DIGITS_MAX = 10

function sanitizeDupNumberMinDigits(value: unknown): number {
	if (typeof value !== 'number' && typeof value !== 'string') {
		return DEFAULT_SETTINGS.dupNumberMinDigits
	}
	const parsed = typeof value === 'number' ? value : parseInt(value, 10)
	if (Number.isNaN(parsed)) return DEFAULT_SETTINGS.dupNumberMinDigits
	return Math.min(DUP_NUMBER_MIN_DIGITS_MAX, Math.max(DUP_NUMBER_MIN_DIGITS_MIN, parsed))
}

function sanitizeSettingsLanguage(value: unknown): SettingsLanguage {
	return value === 'en' ? 'en' : 'zh'
}


export default class PasteImageRenamePlugin extends Plugin {
	settings: PluginSettings
	modals: Modal[] = []
	excludeExtensionRegex: RegExp

	async onload() {
		await this.loadSettings();

		this.registerEvent(
			this.app.vault.on('create', (file) => {
				// debugLog('file created', file)
				if (!(file instanceof TFile))
					return
				const timeGapMs = (new Date().getTime()) - file.stat.ctime
				// if the file is created more than 1 second ago, the event is most likely be fired on vault initialization when starting Obsidian app, ignore it
				if (timeGapMs > 1000)
					return
				// always ignore markdown file creation
				if (isMarkdownFile(file))
					return
					if (isPastedImage(file)) {
						debugLog('pasted image created', file)
						this.startRenameProcess(file, this.settings.autoRename)
					} else {
						if (this.settings.handleAllAttachments) {
							debugLog('handleAllAttachments for file', file)
							if (this.testExcludeExtension(file)) {
								debugLog('excluded file by ext', file)
								return
							}
							this.startRenameProcess(file, this.settings.autoRename)
						}
					}
				})
			)

		const startBatchRenameProcess = () => {
			this.openBatchRenameModal()
		}
		this.addCommand({
			id: 'batch-rename-embeded-files',
			name: 'Batch rename embedded files (in the current file)',
			callback: startBatchRenameProcess,
		})
		if (DEBUG) {
			this.addRibbonIcon('wand-glyph', 'Batch rename embedded files', startBatchRenameProcess)
		}

		const batchRenameAllImages = () => {
			void this.batchRenameAllImages()
		}
		this.addCommand({
			id: 'batch-rename-all-images',
			name: 'Batch rename all images instantly (in the current file)',
			callback: batchRenameAllImages,
		})
		if (DEBUG) {
			this.addRibbonIcon('wand-glyph', 'Batch rename all images instantly (in the current file)', batchRenameAllImages)
		}

		// add settings tab
		this.addSettingTab(new SettingTab(this.app, this));

	}

	startRenameProcess(file: TFile, autoRename = false) {
		// get active file first
		const activeFile = this.getActiveFile()
		if (!activeFile) {
			new Notice('No active file found.')
			return
		}

		const { stem, newName, isMeaningful }= this.generateNewName(file, activeFile)
		debugLog('generated newName:', newName, isMeaningful)

		if (!isMeaningful || !autoRename) {
			this.openRenameModal(file, isMeaningful ? stem : '', activeFile.path)
			return
		}
		void this.renameFile(file, newName, activeFile.path, true)
	}

	async renameFile(file: TFile, inputNewName: string, sourcePath: string, replaceCurrentLine?: boolean) {
		// deduplicate name
		const { name:newName } = await this.deduplicateNewName(inputNewName, file)
		debugLog('deduplicated newName:', newName)
		const originName = file.name

		// generate linkText using Obsidian API, linkText is either  ![](filename.png) or ![[filename.png]] according to the "Use [[Wikilinks]]" setting.
		const linkText = this.app.fileManager.generateMarkdownLink(file, sourcePath)

		// file system operation: rename the file
		const newPath = path.join(file.parent.path, newName)
		try {
			await this.app.fileManager.renameFile(file, newPath)
		} catch (err) {
			new Notice(`Failed to rename ${newName}: ${err}`)
			throw err
		}

		if (!replaceCurrentLine) {
			return
		}

		// in case fileManager.renameFile may not update the internal link in the active file,
		// we manually replace the current line by manipulating the editor

		const newLinkText = this.app.fileManager.generateMarkdownLink(file, sourcePath)
		debugLog('replace text', linkText, newLinkText)

		const editor = this.getActiveEditor()
		if (!editor) {
			new Notice(`Failed to rename ${newName}: no active editor`)
			return
		}

		const cursor = editor.getCursor()
		const line = editor.getLine(cursor.line)
		const replacedLine = line.replace(linkText, newLinkText)
		debugLog('current line -> replaced line', line, replacedLine)
			editor.transaction({
			changes: [
				{
					from: {...cursor, ch: 0},
					to: {...cursor, ch: line.length},
					text: replacedLine,
				}
			]
		})

		if (!this.settings.disableRenameNotice) {
			new Notice(`Renamed ${originName} to ${newName}`)
		}
	}

	openRenameModal(file: TFile, newName: string, sourcePath: string) {
		const modal = new ImageRenameModal(
			this.app, file, newName,
			(confirmedName: string) => {
				debugLog('confirmedName:', confirmedName)
				void this.renameFile(file, confirmedName, sourcePath, true)
			},
			() => {
				this.modals.splice(this.modals.indexOf(modal), 1)
			}
		)
		this.modals.push(modal)
		modal.open()
		debugLog('modals count', this.modals.length)
	}

	openBatchRenameModal() {
		const activeFile = this.getActiveFile()
		if (!activeFile) {
			new Notice('No active file found.')
			return
		}
		const modal = new ImageBatchRenameModal(
			this.app,
			activeFile,
			(file: TFile, name: string) => this.renameFile(file, name, activeFile.path),
			() => {
				this.modals.splice(this.modals.indexOf(modal), 1)
			}
		)
		this.modals.push(modal)
		modal.open()
	}

	async batchRenameAllImages() {
		const activeFile = this.getActiveFile()
		if (!activeFile) {
			new Notice('No active file found.')
			return
		}
		const fileCache = this.app.metadataCache.getFileCache(activeFile)
		if (!fileCache || !fileCache.embeds) return
		const extPatternRegex = /jpe?g|png|gif|tiff|webp/i

		for (const embed of fileCache.embeds) {
			const file = this.app.metadataCache.getFirstLinkpathDest(embed.link, activeFile.path)
			if (!file) {
				console.warn('file not found', embed.link)
				return
			}
			// match ext
			const m0 = extPatternRegex.exec(file.extension)
			if (!m0) return

			// rename
			const { newName, isMeaningful }= this.generateNewName(file, activeFile)
			debugLog('generated newName:', newName, isMeaningful)
			if (!isMeaningful) {
				new Notice('Failed to batch rename images: the generated name is not meaningful')
				break;
			}

			await this.renameFile(file, newName, activeFile.path, false)
		}
	}

	// returns a new name for the input file, with extension
	generateNewName(file: TFile, activeFile: TFile) {
		let imageNameKey = ''
		let firstHeading = ''
		let frontmatter
		const fileCache = this.app.metadataCache.getFileCache(activeFile)
		if (fileCache) {
			debugLog('frontmatter', fileCache.frontmatter)
			frontmatter = fileCache.frontmatter
			imageNameKey = frontmatter?.imageNameKey || ''
			firstHeading = getFirstHeading(fileCache.headings)
		} else {
			console.warn('could not get file cache from active file', activeFile.name)
		}

		const stem = renderTemplate(
			this.settings.imageNamePattern,
			{
				imageNameKey,
				fileName: activeFile.basename,
				dirName: activeFile.parent.name,
				firstHeading,
			},
			frontmatter)
		const meaninglessRegex = new RegExp(`[${this.settings.dupNumberDelimiter}\\s]`, 'gm')

		return {
			stem,
			newName: stem + '.' + file.extension,
			isMeaningful: stem.replace(meaninglessRegex, '') !== '',
		}
	}

	// newName: foo.ext
	async deduplicateNewName(newName: string, file: TFile): Promise<NameObj> {
		// list files in dir
		const dir = file.parent.path
		const listed = await this.app.vault.adapter.list(dir)
		debugLog('sibling files', listed)

		// parse newName
		const newNameExt = path.extension(newName),
			newNameStem = newName.slice(0, newName.length - newNameExt.length - 1),
			newNameStemEscaped = escapeRegExp(newNameStem),
			delimiter = this.settings.dupNumberDelimiter,
			delimiterEscaped = escapeRegExp(delimiter)

		let dupNameRegex
		if (this.settings.dupNumberAtStart) {
			dupNameRegex = new RegExp(
				`^(?<number>\\d+)${delimiterEscaped}(?<name>${newNameStemEscaped})\\.${newNameExt}$`)
		} else {
			dupNameRegex = new RegExp(
				`^(?<name>${newNameStemEscaped})${delimiterEscaped}(?<number>\\d+)\\.${newNameExt}$`)
		}
		debugLog('dupNameRegex', dupNameRegex)

		const dupNameNumbers: number[] = []
		let isNewNameExist = false
		for (let sibling of listed.files) {
			sibling = path.basename(sibling)
			if (sibling == newName) {
				isNewNameExist = true
				continue
			}

			// match dupNames
			const m = dupNameRegex.exec(sibling)
			if (!m) continue
			// parse int for m.groups.number
			dupNameNumbers.push(parseInt(m.groups.number))
		}

		if (isNewNameExist || this.settings.dupNumberAlways) {
			// get max number
			const newNumber = dupNameNumbers.length > 0 ? Math.max(...dupNameNumbers) + 1 : 1
			const formattedNumber = this.formatDuplicateNumber(newNumber)
			// change newName
			if (this.settings.dupNumberAtStart) {
				newName = `${formattedNumber}${delimiter}${newNameStem}.${newNameExt}`
			} else {
				newName = `${newNameStem}${delimiter}${formattedNumber}.${newNameExt}`
			}
		}

		return {
			name: newName,
			stem: newName.slice(0, newName.length - newNameExt.length - 1),
			extension: newNameExt,
		}
	}

	getActiveFile() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView)
		const file = view?.file
		debugLog('active file', file?.path)
		return file
	}

	formatDuplicateNumber(value: number): string {
		return String(value).padStart(this.settings.dupNumberMinDigits, '0')
	}
	getActiveEditor() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView)
		return view?.editor
	}

	onunload() {
		for (const modal of this.modals) {
			modal.close()
		}
	}

	testExcludeExtension(file: TFile): boolean {
		const pattern = this.settings.excludeExtensionPattern
		if (!pattern) return false
		return new RegExp(pattern).test(file.extension)
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
		this.settings.language = sanitizeSettingsLanguage(this.settings.language)
		this.settings.dupNumberMinDigits = sanitizeDupNumberMinDigits(this.settings.dupNumberMinDigits)
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

function getFirstHeading(headings?: HeadingCache[]) {
	if (headings && headings.length > 0) {
		for (const heading of headings) {
			if (heading.level === 1) {
				return heading.heading
			}
		}
	}
	return ''
}

function isPastedImage(file: TAbstractFile): boolean {
	if (file instanceof TFile) {
		if (file.name.startsWith(PASTED_IMAGE_PREFIX)) {
			return true
		}
	}
	return false
}

function isMarkdownFile(file: TAbstractFile): boolean {
	if (file instanceof TFile) {
		if (file.extension === 'md') {
			return true
		}
	}
	return false
}

function showError(errorEl: HTMLElement, message: string) {
	errorEl.textContent = message
	errorEl.classList.remove('is-hidden')
}

function hideError(errorEl: HTMLElement) {
	errorEl.textContent = ''
	errorEl.classList.add('is-hidden')
}

class ImageRenameModal extends Modal {
	src: TFile
	stem: string
	renameFunc: (path: string) => void
	onCloseExtra: () => void

	constructor(app: App, src: TFile, stem: string, renameFunc: (path: string) => void, onClose: () => void) {
		super(app);
		this.src = src
		this.stem = stem
		this.renameFunc = renameFunc
		this.onCloseExtra = onClose
	}

	onOpen() {
		this.containerEl.addClass('image-rename-modal')
		const { contentEl, titleEl } = this;
		titleEl.setText('Rename image')

		const imageContainer = contentEl.createDiv({
			cls: 'image-container',
		})
		imageContainer.createEl('img', {
			attr: {
				src: this.app.vault.getResourcePath(this.src),
			}
		})

		let stem = this.stem
		const ext = this.src.extension
		const getNewName = (stem: string) => stem + '.' + ext
		const getNewPath = (stem: string) => path.join(this.src.parent.path, getNewName(stem))

		const infoET = createElementTree(contentEl, {
			tag: 'ul',
			cls: 'info',
			children: [
				{
					tag: 'li',
					children: [
						{
							tag: 'span',
							text: 'Origin path',
						},
						{
							tag: 'span',
							text: this.src.path,
						}
					],
				},
				{
					tag: 'li',
					children: [
						{
							tag: 'span',
							text: 'New path',
						},
						{
							tag: 'span',
							text: getNewPath(stem),
						}
					],
					}
				],
		})

		const errorEl = contentEl.createDiv({
			cls: 'error is-hidden',
		})

		const doRename = () => {
			debugLog('doRename', `stem=${stem}`)
			this.renameFunc(getNewName(stem))
		}

		const nameSetting = new Setting(contentEl)
			.setName('New name')
			.setDesc('Please input the new name for the image (without extension)')
			.addText(text => text
				.setValue(stem)
				.onChange((value) => {
					stem = sanitizer.filename(value)
					hideError(errorEl)
					infoET.children[1].children[1].el.innerText = getNewPath(stem)
				}
				))

		const nameInputEl = nameSetting.controlEl.children[0] as HTMLInputElement
		nameInputEl.focus()
		const nameInputState = lockInputMethodComposition(nameInputEl)
			nameInputEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && !nameInputState.lock) {
				e.preventDefault()
				if (!stem) {
					showError(errorEl, 'New name cannot be empty.')
					return
				}
				doRename()
				this.close()
			}
		})

		new Setting(contentEl)
			.addButton(button => {
				button
					.setButtonText('Rename')
					.onClick(() => {
						doRename()
						this.close()
					})
			})
			.addButton(button => {
				button
					.setButtonText('Cancel')
					.onClick(() => { this.close() })
			})
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
		this.onCloseExtra()
	}
}

interface SettingsTabStrings {
	settingsLanguageName: string
	settingsLanguageDesc: string
	imageNamePatternName: string
	imageNamePatternDesc: string
	dupNumberAtStartName: string
	dupNumberAtStartDesc: string
	dupNumberDelimiterName: string
	dupNumberDelimiterDesc: string
	dupNumberMinDigitsName: string
	dupNumberMinDigitsDesc: string
	dupNumberAlwaysName: string
	dupNumberAlwaysDesc: string
	autoRenameName: string
	autoRenameDesc: string
	handleAllAttachmentsName: string
	handleAllAttachmentsDesc: string
	excludeExtensionPatternName: string
	excludeExtensionPatternDesc: string
	excludeExtensionPatternPlaceholder: string
	disableRenameNoticeName: string
	disableRenameNoticeDesc: string
}

const SETTINGS_TAB_STRINGS: Record<SettingsLanguage, SettingsTabStrings> = {
	zh: {
		settingsLanguageName: '界面语言',
		settingsLanguageDesc: '切换插件设置页的显示语言。',
		imageNamePatternName: '图片命名模式',
		imageNamePatternDesc: `
	该模式用于决定新文件名如何生成。

可用变量：
- {{fileName}}：当前笔记文件名，不包含 ".md" 扩展名。
- {{dirName}}：当前笔记所在目录名；如果笔记位于库根目录，该值为空。
- {{imageNameKey}}：从当前 Markdown 文件 frontmatter 的 "imageNameKey" 字段读取。
- {{DATE:$FORMAT}}：用 "$FORMAT" 格式化当前日期，"$FORMAT" 使用 Moment.js 格式字符串，例如 {{DATE:YYYY-MM-DD}}。

示例，假设 fileName = "我的笔记"，imageNameKey = "foo"：
- {{fileName}}：我的笔记、我的笔记-1、我的笔记-2
- {{imageNameKey}}：foo、foo-1、foo-2
- {{imageNameKey}}-{{DATE:YYYYMMDD}}：foo-20220408、foo-20220408-1、foo-20220408-2
`,
		dupNumberAtStartName: '重复编号放在开头（或结尾）',
		dupNumberAtStartDesc: '开启后，重复编号会作为前缀加到文件名前；关闭时则作为后缀加到文件名后。',
		dupNumberDelimiterName: '重复编号分隔符',
		dupNumberDelimiterDesc: '用于生成重复编号前缀或后缀的分隔符。例如值为 "-" 时，后缀格式会是 "-1"、"-2"、"-3"，前缀格式会是 "1-"、"2-"、"3-"。只允许使用文件名可接受的字符。',
		dupNumberMinDigitsName: '重复编号最少位数',
		dupNumberMinDigitsDesc: '将重复编号补齐到至少这么多位。设为 2 时会得到 "-01"、"-02"、"-03"；设为 1 则保持原来的 "-1"、"-2"、"-3" 格式。',
		dupNumberAlwaysName: '始终添加重复编号',
		dupNumberAlwaysDesc: '开启后，即使文件名未重复，也会始终附加编号；关闭时只在发生重名时才附加编号。',
		autoRenameName: '自动重命名',
		autoRenameDesc: '默认情况下，插件会先弹出确认框再执行重命名。开启后，粘贴图片时会直接按规则自动重命名。',
		handleAllAttachmentsName: '处理所有附件',
		handleAllAttachmentsDesc: '默认情况下，插件只处理文件名以 "Pasted image " 开头的图片，也就是 Obsidian 粘贴内容时常见的命名方式。开启后，插件会处理库中所有新创建的附件。',
		excludeExtensionPatternName: '排除扩展名模式',
		excludeExtensionPatternDesc: '这个选项只在开启“处理所有附件”后生效。填写一个正则表达式，用来排除不需要处理的扩展名。只会读取第一行。',
		excludeExtensionPatternPlaceholder: '示例：docx?|xlsx?|pptx?|zip|rar',
		disableRenameNoticeName: '禁用重命名通知',
		disableRenameNoticeDesc: '如果你不想在重命名图片时看到插件通知，可以开启这个选项。注意：如果链接发生变化，Obsidian 自己弹出的通知不受此选项影响。',
	},
	en: {
		settingsLanguageName: 'Interface language',
		settingsLanguageDesc: 'Switch the plugin settings page language.',
		imageNamePatternName: 'Image name pattern',
		imageNamePatternDesc: `
The pattern indicates how the new name should be generated.

Available variables:
- {{fileName}}: name of the active file, without ".md" extension.
- {{dirName}}: name of the directory which contains the document (the root directory of vault results in an empty variable).
- {{imageNameKey}}: this variable is read from the markdown file's frontmatter, from the same key "imageNameKey".
- {{DATE:$FORMAT}}: use "$FORMAT" to format the current date, "$FORMAT" must be a Moment.js format string, e.g. {{DATE:YYYY-MM-DD}}.

Here are some examples from pattern to image names (repeat in sequence), variables: fileName = "My note", imageNameKey = "foo":
- {{fileName}}: My note, My note-1, My note-2
- {{imageNameKey}}: foo, foo-1, foo-2
- {{imageNameKey}}-{{DATE:YYYYMMDD}}: foo-20220408, foo-20220408-1, foo-20220408-2
`,
		dupNumberAtStartName: 'Duplicate number at start (or end)',
		dupNumberAtStartDesc: 'If enabled, duplicate number will be added at the start as prefix for the image name, otherwise it will be added at the end as suffix for the image name.',
		dupNumberDelimiterName: 'Duplicate number delimiter',
		dupNumberDelimiterDesc: 'The delimiter to generate the number prefix/suffix for duplicated names. For example, if the value is "-", the suffix will be like "-1", "-2", "-3", and the prefix will be like "1-", "2-", "3-". Only characters that are valid in file names are allowed.',
		dupNumberMinDigitsName: 'Duplicate number minimum digits',
		dupNumberMinDigitsDesc: 'Pad duplicate numbers to at least this many digits. Set it to 2 for "-01", "-02", "-03". Use 1 to keep the original "-1", "-2", "-3" format.',
		dupNumberAlwaysName: 'Always add duplicate number',
		dupNumberAlwaysDesc: 'If enabled, duplicate number will always be added to the image name. Otherwise, it will only be added when the name is duplicated.',
		autoRenameName: 'Auto rename',
		autoRenameDesc: 'By default, the rename modal will always be shown to confirm before renaming, if this option is set, the image will be auto renamed after pasting.',
		handleAllAttachmentsName: 'Handle all attachments',
		handleAllAttachmentsDesc: 'By default, the plugin only handles images that starts with "Pasted image " in name, which is the prefix Obsidian uses to create images from pasted content. If this option is set, the plugin will handle all attachments that are created in the vault.',
		excludeExtensionPatternName: 'Exclude extension pattern',
		excludeExtensionPatternDesc: 'This option is only useful when "Handle all attachments" is enabled. Write a Regex pattern to exclude certain extensions from being handled. Only the first line will be used.',
		excludeExtensionPatternPlaceholder: 'Example: docx?|xlsx?|pptx?|zip|rar',
		disableRenameNoticeName: 'Disable rename notice',
		disableRenameNoticeDesc: 'Turn off this option if you don\'t want to see the notice when renaming images. Note that Obsidian may display a notice when a link has changed, this option cannot disable that.',
	},
}

class SettingTab extends PluginSettingTab {
	plugin: PasteImageRenamePlugin;

	constructor(app: App, plugin: PasteImageRenamePlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	saveSettings() {
		void this.plugin.saveSettings()
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const strings = SETTINGS_TAB_STRINGS[this.plugin.settings.language]

		new Setting(containerEl)
			.setName(strings.settingsLanguageName)
			.setDesc(strings.settingsLanguageDesc)
			.addDropdown(dropdown => dropdown
				.addOption('zh', '中文')
				.addOption('en', 'English')
				.setValue(this.plugin.settings.language)
				.onChange((value) => {
					this.plugin.settings.language = sanitizeSettingsLanguage(value)
					this.saveSettings()
					this.display()
				}
			))

		new Setting(containerEl)
			.setName(strings.imageNamePatternName)
			.setDesc(strings.imageNamePatternDesc)
			.setClass('long-description-setting-item')
			.addText(text => text
				.setPlaceholder('{{imageNameKey}}')
				.setValue(this.plugin.settings.imageNamePattern)
				.onChange((value) => {
					this.plugin.settings.imageNamePattern = value;
					this.saveSettings();
				}
			));

		new Setting(containerEl)
			.setName(strings.dupNumberAtStartName)
			.setDesc(strings.dupNumberAtStartDesc)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.dupNumberAtStart)
				.onChange((value) => {
					this.plugin.settings.dupNumberAtStart = value
					this.saveSettings()
				}
				))

		new Setting(containerEl)
			.setName(strings.dupNumberDelimiterName)
			.setDesc(strings.dupNumberDelimiterDesc)
			.addText(text => text
				.setValue(this.plugin.settings.dupNumberDelimiter)
				.onChange((value) => {
					this.plugin.settings.dupNumberDelimiter = sanitizer.delimiter(value);
					this.saveSettings();
				}
			));

		new Setting(containerEl)
			.setName(strings.dupNumberMinDigitsName)
			.setDesc(strings.dupNumberMinDigitsDesc)
			.addText(text => text
				.setPlaceholder(String(DEFAULT_SETTINGS.dupNumberMinDigits))
				.setValue(String(this.plugin.settings.dupNumberMinDigits))
				.onChange((value) => {
					const sanitizedValue = sanitizeDupNumberMinDigits(value)
					this.plugin.settings.dupNumberMinDigits = sanitizedValue
					text.setValue(String(sanitizedValue))
					this.saveSettings()
				}
			));

		new Setting(containerEl)
			.setName(strings.dupNumberAlwaysName)
			.setDesc(strings.dupNumberAlwaysDesc)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.dupNumberAlways)
				.onChange((value) => {
					this.plugin.settings.dupNumberAlways = value
					this.saveSettings()
				}
				))

		new Setting(containerEl)
			.setName(strings.autoRenameName)
			.setDesc(strings.autoRenameDesc)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.autoRename)
				.onChange((value) => {
					this.plugin.settings.autoRename = value;
					this.saveSettings();
				}
			));

		new Setting(containerEl)
			.setName(strings.handleAllAttachmentsName)
			.setDesc(strings.handleAllAttachmentsDesc)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.handleAllAttachments)
				.onChange((value) => {
					this.plugin.settings.handleAllAttachments = value;
					this.saveSettings();
				}
			));

		new Setting(containerEl)
			.setName(strings.excludeExtensionPatternName)
			.setDesc(strings.excludeExtensionPatternDesc)
			.setClass('single-line-textarea')
			.addTextArea(text => text
				.setPlaceholder(strings.excludeExtensionPatternPlaceholder)
				.setValue(this.plugin.settings.excludeExtensionPattern)
				.onChange((value) => {
					this.plugin.settings.excludeExtensionPattern = value;
					this.saveSettings();
				}
			));

		new Setting(containerEl)
			.setName(strings.disableRenameNoticeName)
			.setDesc(strings.disableRenameNoticeDesc)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.disableRenameNotice)
				.onChange((value) => {
					this.plugin.settings.disableRenameNotice = value;
					this.saveSettings();
				}
			));
	}
}
