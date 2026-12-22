import { execFile, spawn } from 'node:child_process'
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  detectArchiveType,
  formatModeRwx,
  getImageMimeType,
  isEditableTextFile,
  isLogFilename,
  isMarkdownFile,
  isPreviewableImage,
  looksBinary
} from '../shared/file-utils.ts'
import type {
  ArchiveFormat,
  EditorFilePayload,
  FileEntry,
  ImagePreviewPayload,
  SearchResultEntry
} from '../shared/types.ts'
import { buildCompressCommand, buildExtractCommand } from './archive-commands.ts'
import type { TailHandle } from './transport-types.ts'

const execFileAsync = promisify(execFile)

export function getLocalHome(): string {
  return homedir()
}

export async function listLocalDir(targetPath?: string): Promise<{ path: string; entries: FileEntry[] }> {
  const resolved = resolve(targetPath && targetPath.trim() ? targetPath : homedir())
  const dirents = await readdir(resolved, { withFileTypes: true })

  const entries = await Promise.all(
    dirents.map(async (d): Promise<FileEntry | null> => {
      const fullPath = join(resolved, d.name)
      try {
        const lst = await lstat(fullPath)
        const isSymlink = lst.isSymbolicLink()
        let isDirectory = lst.isDirectory()
        let size = lst.size
        let mtimeMs = lst.mtimeMs
        let mode = lst.mode

        if (isSymlink) {
          try {
            const st = await stat(fullPath)
            isDirectory = st.isDirectory()
            size = st.size
            mtimeMs = st.mtimeMs
            mode = st.mode
          } catch {
            // Broken symlink: keep lstat values
          }
        }

        const archiveType = isDirectory ? null : detectArchiveType(d.name)
        return {
          name: d.name,
          path: fullPath,
          isDirectory,
          isSymlink,
          size: isDirectory ? 0 : size,
          mtimeMs,
          mode,
          permissions: formatModeRwx(mode),
          isHidden: d.name.startsWith('.'),
          isArchive: archiveType !== null,
          archiveType,
          isEditableText: !isDirectory && isEditableTextFile(d.name),
          isImage: !isDirectory && isPreviewableImage(d.name),
          isLogFile: !isDirectory && isLogFilename(d.name),
          isMarkdown: !isDirectory && isMarkdownFile(d.name)
        }
      } catch {
        return null
      }
    })
  )

  return {
    path: resolved,
    entries: entries.filter((e): e is FileEntry => e !== null)
  }
}

export async function mkdirLocal(parentPath: string, name: string): Promise<string> {
  const clean = name.trim()
  if (!clean || clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') {
    throw new Error('Nome de pasta inválido.')
  }
  const target = join(resolve(parentPath), clean)
  await mkdir(target, { recursive: true })
  return target
}

export async function createFileLocal(parentPath: string, name: string, content = ''): Promise<string> {
  const clean = name.trim()
  if (!clean || clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') {
    throw new Error('Nome de arquivo inválido.')
  }
  const target = join(resolve(parentPath), clean)
  await writeFile(target, content, 'utf8')
  return target
}

export async function renameLocal(oldPath: string, newName: string): Promise<string> {
  const clean = newName.trim()
  if (!clean || clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') {
    throw new Error('Novo nome inválido.')
  }
  const resolvedOld = resolve(oldPath)
  const target = join(dirname(resolvedOld), clean)
  await rename(resolvedOld, target)
  return target
}

export async function deleteLocal(paths: string[]): Promise<number> {
  let deleted = 0
  for (const p of paths) {
    const resolved = resolve(p)
    if (resolved === '/' || resolved === homedir()) {
      throw new Error(`Operação bloqueada por segurança para o caminho: ${resolved}`)
    }
    await rm(resolved, { recursive: true, force: true })
    deleted++
  }
  return deleted
}

export async function chmodLocal(filePath: string, modeStr: string): Promise<void> {
  if (!/^[0-7]{3,4}$/.test(modeStr.trim())) {
    throw new Error('Permissão inválida. Use formato octal como 644 ou 755.')
  }
  await chmod(resolve(filePath), Number.parseInt(modeStr.trim(), 8))
}

export async function readLocalText(
  filePath: string,
  maxBytes: number,
  forceText = false
): Promise<EditorFilePayload> {
  const resolved = resolve(filePath)
  const st = await stat(resolved)
  if (st.isDirectory()) throw new Error('Não é possível abrir uma pasta no editor.')
  if (st.size > maxBytes) {
    throw new Error(
      `Arquivo muito grande para o editor rápido (${Math.ceil(st.size / 1024)} KB > limite de ${Math.ceil(maxBytes / 1024)} KB).`
    )
  }
  const buf = await readFile(resolved)
  if (!forceText && looksBinary(buf)) {
    throw new Error('Este arquivo parece ser binário. Use "Abrir como texto" se quiser forçar a visualização.')
  }
  return {
    side: 'local',
    path: resolved,
    name: basename(resolved),
    content: buf.toString('utf8'),
    size: buf.length,
    mtimeMs: st.mtimeMs,
    encoding: 'utf-8'
  }
}

export async function writeLocalText(filePath: string, content: string): Promise<{ mtimeMs: number; size: number }> {
  const resolved = resolve(filePath)
  const buf = Buffer.from(content, 'utf8')
  await writeFile(resolved, buf)
  const st = await stat(resolved)
  return { mtimeMs: st.mtimeMs, size: st.size }
}

export async function compressLocal(
  cwd: string,
  names: string[],
  archiveName: string,
  format: ArchiveFormat
): Promise<string> {
  const plan = buildCompressCommand(resolve(cwd), names, archiveName, format)
  await execFileAsync('/bin/sh', ['-c', plan.command], { timeout: 120_000 })
  return plan.outputPath
}

export async function extractLocal(
  archivePath: string,
  destinationDir: string,
  createSubfolder = false
): Promise<string> {
  const plan = buildExtractCommand(resolve(archivePath), resolve(destinationDir), createSubfolder)
  await execFileAsync('/bin/sh', ['-c', plan.command], { timeout: 120_000 })
  return plan.destinationDir
}

export async function readLocalBytes(filePath: string, maxBytes: number): Promise<Buffer> {
  const resolved = resolve(filePath)
  const st = await stat(resolved)
  if (st.isDirectory()) throw new Error('O caminho selecionado é uma pasta.')
  if (st.size > maxBytes) {
    throw new Error(`Arquivo muito grande (${Math.ceil(st.size / 1024)} KB > limite de ${Math.ceil(maxBytes / 1024)} KB).`)
  }
  return readFile(resolved)
}

export async function readLocalImage(filePath: string, maxBytes = 650 * 1024): Promise<ImagePreviewPayload> {
  const resolved = resolve(filePath)
  const name = basename(resolved)
  const mimeType = getImageMimeType(name)
  if (!mimeType) throw new Error(`Formato de imagem não suportado: ${name}`)
  const buf = await readLocalBytes(resolved, maxBytes)
  return {
    side: 'local',
    path: resolved,
    name,
    mimeType,
    dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
    size: buf.length
  }
}

export async function searchLocalRecursive(
  rootPath: string,
  query: string,
  maxResults = 100
): Promise<{ results: SearchResultEntry[]; truncated: boolean }> {
  const q = query.trim().toLowerCase()
  if (!q) return { results: [], truncated: false }
  const root = resolve(rootPath)
  const results: SearchResultEntry[] = []
  let truncated = false
  const skipDirs = new Set(['node_modules', '.git', '.orca'])
  const deadline = Date.now() + 4500

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || truncated || Date.now() > deadline) return
    let dirents
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of dirents) {
      if (results.length >= maxResults) {
        truncated = true
        return
      }
      const full = join(dir, d.name)
      const isDir = d.isDirectory()
      if (d.name.toLowerCase().includes(q)) {
        results.push({
          name: d.name,
          path: full,
          relativePath: relative(root, full) || d.name,
          parentDir: dirname(full),
          isDirectory: isDir,
          isEditableText: !isDir && isEditableTextFile(d.name),
          isImage: !isDir && isPreviewableImage(d.name)
        })
      }
      if (isDir && !d.isSymbolicLink() && !skipDirs.has(d.name)) {
        await walk(full, depth + 1)
      }
    }
  }

  await walk(root, 0)
  return { results, truncated }
}

export function startLocalTail(
  filePath: string,
  lines: number,
  onChunk: (chunk: string) => void,
  onClose: (reason?: string) => void
): TailHandle {
  const resolved = resolve(filePath)
  const proc = spawn('tail', ['-n', String(Math.max(10, Math.min(2000, lines))), '-F', resolved], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  proc.stdout.on('data', (d: Buffer) => onChunk(d.toString('utf8')))
  proc.stderr.on('data', (d: Buffer) => onChunk(d.toString('utf8')))
  proc.on('error', (err) => onClose(err.message))
  proc.on('close', (code) => onClose(code ? `tail encerrado (${code})` : undefined))
  return {
    stop: () => {
      if (!proc.killed) proc.kill('SIGTERM')
    }
  }
}

export function resolveRevealCommand(
  targetPath: string,
  targetKind: 'directory' | 'file',
  platform: NodeJS.Platform = process.platform
): { command: string; args: string[] } {
  if (platform === 'win32') {
    return {
      command: 'explorer.exe',
      args: targetKind === 'directory' ? [targetPath] : [`/select,${targetPath}`]
    }
  }
  if (platform === 'darwin') {
    return {
      command: 'open',
      args: targetKind === 'directory' ? [targetPath] : ['-R', targetPath]
    }
  }
  return {
    command: 'xdg-open',
    args: [targetKind === 'directory' ? targetPath : dirname(targetPath)]
  }
}

export async function revealLocalPath(targetPath: string, isDirectoryHint?: boolean): Promise<void> {
  if (!targetPath || !targetPath.trim()) {
    throw new Error('本地路径为空，无法打开文件夹。')
  }
  const resolved = resolve(targetPath)
  let openTarget = resolved
  let targetKind: 'directory' | 'file' = isDirectoryHint ? 'directory' : 'file'

  try {
    const st = await stat(resolved)
    targetKind = st.isDirectory() ? 'directory' : 'file'
  } catch {
    const parent = dirname(resolved)
    try {
      const parentStat = await stat(parent)
      if (!parentStat.isDirectory()) {
        throw new Error('目标路径不存在。')
      }
      openTarget = parent
      targetKind = 'directory'
    } catch {
      throw new Error(`目标路径不存在：${resolved}`)
    }
  }

  const { command, args } = resolveRevealCommand(openTarget, targetKind)
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  })
  child.unref()
}

async function pickWin32Directories(options: {
  initialPath: string
  title: string
  multiselect: boolean
}): Promise<string[]> {
  const wpfScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName PresentationFramework',
    '$dialog = New-Object Microsoft.Win32.OpenFolderDialog',
    '$dialog.Title = $env:SFTP_PICK_TITLE',
    `$dialog.Multiselect = ${options.multiselect ? '$true' : '$false'}`,
    'if ($env:SFTP_PICK_INITIAL_PATH -and (Test-Path -LiteralPath $env:SFTP_PICK_INITIAL_PATH -PathType Container)) {',
    '  $dialog.InitialDirectory = $env:SFTP_PICK_INITIAL_PATH',
    '}',
    'if ($dialog.ShowDialog() -eq $true) {',
    options.multiselect
      ? '  if ($dialog.FolderNames) { [Console]::Out.Write(($dialog.FolderNames -join "`n")) }'
      : '  if ($dialog.FolderName) { [Console]::Out.Write($dialog.FolderName) }',
    '}'
  ].join('\n')

  const env = {
    ...process.env,
    SFTP_PICK_INITIAL_PATH: options.initialPath,
    SFTP_PICK_TITLE: options.title
  }

  try {
    const { stdout } = await execFileAsync(
      'pwsh.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-Command', wpfScript],
      { env, windowsHide: true, timeout: 115_000 }
    )
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (code !== 'ENOENT') throw err
  }

  // Fallback for Windows machines without PowerShell 7 (pwsh.exe)
  const fallbackScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.ShowInTaskbar = $false',
    '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dialog.Description = $env:SFTP_PICK_TITLE',
    '$dialog.UseDescriptionForTitle = $true',
    '$dialog.ShowNewFolderButton = $true',
    'if ($env:SFTP_PICK_INITIAL_PATH -and (Test-Path -LiteralPath $env:SFTP_PICK_INITIAL_PATH -PathType Container)) {',
    '  $dialog.SelectedPath = $env:SFTP_PICK_INITIAL_PATH',
    '}',
    '$result = $dialog.ShowDialog($owner)',
    '$owner.Dispose()',
    'if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {',
    '  [Console]::Out.Write($dialog.SelectedPath)',
    '}'
  ].join('\n')
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-Command', fallbackScript],
    { env, windowsHide: true, timeout: 115_000 }
  )
  const selected = stdout.trim()
  return selected ? [selected] : []
}

export async function pickLocalDirectories(options?: {
  initialPath?: string
  title?: string
  multiselect?: boolean
}): Promise<string[]> {
  const initialPath = options?.initialPath?.trim() ? resolve(options.initialPath) : homedir()
  const multiselect = Boolean(options?.multiselect)
  const title = options?.title?.trim() || (multiselect ? '选择文件夹（可多选）' : '选择目标文件夹')

  if (process.platform === 'win32') {
    return pickWin32Directories({ initialPath, title, multiselect })
  }

  if (process.platform === 'darwin') {
    const script = [
      'on run argv',
      '  set promptText to item 1 of argv',
      '  set defaultDir to item 2 of argv',
      '  try',
      multiselect
        ? '    set chosen to choose folder with prompt promptText default location (POSIX file defaultDir) with multiple selections allowed'
        : '    set chosen to {choose folder with prompt promptText default location (POSIX file defaultDir)}',
      '    set outLines to {}',
      '    repeat with f in chosen',
      '      set end of outLines to POSIX path of f',
      '    end repeat',
      "    set AppleScript's text item delimiters to linefeed",
      '    return outLines as text',
      '  on error number -128',
      '    return ""',
      '  end try',
      'end run'
    ].join('\n')
    const { stdout } = await execFileAsync('osascript', ['-e', script, '--', title, initialPath], {
      timeout: 115_000
    })
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .map((s) => (s === '/' ? '/' : s.replace(/\/+$/, '')))
      .filter(Boolean)
  }

  try {
    const args = ['--file-selection', '--directory', `--title=${title}`, `--filename=${initialPath}/`]
    if (multiselect) args.push('--multiple', '--separator=\n')
    const { stdout } = await execFileAsync('zenity', args, { timeout: 115_000 })
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  } catch (err) {
    const code = (err as { code?: number | string } | null)?.code
    if (code === 1) return []
    try {
      const { stdout } = await execFileAsync(
        'kdialog',
        ['--getexistingdirectory', initialPath, '--title', title],
        { timeout: 115_000 }
      )
      const selected = stdout.trim()
      return selected ? [selected] : []
    } catch (err2) {
      const code2 = (err2 as { code?: number | string } | null)?.code
      if (code2 === 1) return []
      throw new Error('无法打开系统文件夹选择器（需要 zenity 或 kdialog）。')
    }
  }
}

export async function pickLocalDirectory(options?: {
  initialPath?: string
  title?: string
}): Promise<string | null> {
  const dirs = await pickLocalDirectories({ ...options, multiselect: false })
  return dirs[0] || null
}

export async function statLocalFileEntry(targetPath: string): Promise<FileEntry | null> {
  const fullPath = resolve(targetPath)
  try {
    const lst = await lstat(fullPath)
    const isSymlink = lst.isSymbolicLink()
    let isDirectory = lst.isDirectory()
    let size = lst.size
    let mtimeMs = lst.mtimeMs
    let mode = lst.mode

    if (isSymlink) {
      try {
        const st = await stat(fullPath)
        isDirectory = st.isDirectory()
        size = st.size
        mtimeMs = st.mtimeMs
        mode = st.mode
      } catch {
        // Broken symlink: keep lstat values
      }
    }

    const name = basename(fullPath) || fullPath
    const archiveType = isDirectory ? null : detectArchiveType(name)
    return {
      name,
      path: fullPath,
      isDirectory,
      isSymlink,
      size: isDirectory ? 0 : size,
      mtimeMs,
      mode,
      permissions: formatModeRwx(mode),
      isHidden: name.startsWith('.'),
      isArchive: archiveType !== null,
      archiveType,
      isEditableText: !isDirectory && isEditableTextFile(name),
      isImage: !isDirectory && isPreviewableImage(name),
      isLogFile: !isDirectory && isLogFilename(name),
      isMarkdown: !isDirectory && isMarkdownFile(name)
    }
  } catch {
    return null
  }
}

export async function pickLocalFiles(options?: {
  initialPath?: string
  title?: string
}): Promise<string[]> {
  const initialPath = options?.initialPath?.trim() ? resolve(options.initialPath) : homedir()
  const title = options?.title?.trim() || '选择要上传的文件（可多选）'

  if (process.platform === 'win32') {
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.ShowInTaskbar = $false',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      '$dialog.Title = $env:SFTP_PICK_TITLE',
      "$dialog.Filter = 'All Files (*.*)|*.*'",
      '$dialog.Multiselect = $true',
      '$dialog.CheckFileExists = $true',
      'if ($env:SFTP_PICK_INITIAL_PATH -and (Test-Path -LiteralPath $env:SFTP_PICK_INITIAL_PATH -PathType Container)) {',
      '  $dialog.InitialDirectory = $env:SFTP_PICK_INITIAL_PATH',
      '}',
      '$result = $dialog.ShowDialog($owner)',
      '$owner.Dispose()',
      'if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.FileNames) {',
      '  [Console]::Out.Write(($dialog.FileNames -join "`n"))',
      '}'
    ].join('\n')
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-Command', psScript],
      {
        env: {
          ...process.env,
          SFTP_PICK_INITIAL_PATH: initialPath,
          SFTP_PICK_TITLE: title
        },
        windowsHide: true,
        timeout: 115_000
      }
    )
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  if (process.platform === 'darwin') {
    const script = [
      'on run argv',
      '  set promptText to item 1 of argv',
      '  set defaultDir to item 2 of argv',
      '  try',
      '    set chosen to choose file with prompt promptText default location (POSIX file defaultDir) with multiple selections allowed',
      '    set outLines to {}',
      '    repeat with f in chosen',
      '      set end of outLines to POSIX path of f',
      '    end repeat',
      '    set AppleScript\'s text item delimiters to linefeed',
      '    return outLines as text',
      '  on error number -128',
      '    return ""',
      '  end try',
      'end run'
    ].join('\n')
    const { stdout } = await execFileAsync('osascript', ['-e', script, '--', title, initialPath], {
      timeout: 115_000
    })
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  try {
    const { stdout } = await execFileAsync(
      'zenity',
      ['--file-selection', '--multiple', '--separator=\n', `--title=${title}`, `--filename=${initialPath}/`],
      { timeout: 115_000 }
    )
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  } catch (err) {
    const code = (err as { code?: number | string } | null)?.code
    if (code === 1) return []
    try {
      const { stdout } = await execFileAsync(
        'kdialog',
        ['--getopenfilename', initialPath, '--multiple', '--separate-output', '--title', title],
        { timeout: 115_000 }
      )
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    } catch (err2) {
      const code2 = (err2 as { code?: number | string } | null)?.code
      if (code2 === 1) return []
      throw new Error('无法打开系统文件选择器（需要 zenity 或 kdialog）。')
    }
  }
}

export async function pickLocalEntries(options: {
  mode: 'files' | 'directory'
  initialPath?: string
  title?: string
}): Promise<FileEntry[]> {
  let paths: string[] = []
  if (options.mode === 'directory') {
    paths = await pickLocalDirectories({
      initialPath: options.initialPath,
      title: options.title,
      multiselect: true
    })
  } else {
    paths = await pickLocalFiles({ initialPath: options.initialPath, title: options.title })
  }
  const entries = await Promise.all(paths.map((p) => statLocalFileEntry(p)))
  return entries.filter((e): e is FileEntry => e !== null)
}
