import { randomBytes, timingSafeEqual } from 'node:crypto'
import { access, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TICKET_TIMEOUT_MS = 30_000

export function assertAskpassPassword(password: string): void {
  if (typeof password !== 'string' || !password || /[\r\n\0]/.test(password)) {
    throw new Error('SSH 密码不能为空，也不能含换行或空字符。')
  }
  if (Buffer.byteLength(password, 'utf8') > 1023) {
    throw new Error('SSH 密码超过 OpenSSH askpass 支持的 1023 字节。')
  }
}

export async function createAskpassTicket(password: string, timeoutMs = TICKET_TIMEOUT_MS) {
  assertAskpassPassword(password)
  const token = randomBytes(32).toString('hex')
  const expected = Buffer.from(token)
  let secret: string | undefined = password
  let timer: ReturnType<typeof setTimeout>
  const server = createServer({ requestTimeout: timeoutMs, headersTimeout: timeoutMs }, (req, res) => {
    const supplied = Buffer.from(req.headers.authorization || '')
    const prefix = Buffer.from('Bearer ')
    const valid = supplied.length === prefix.length + expected.length
      && supplied.subarray(0, prefix.length).equals(prefix)
      && timingSafeEqual(supplied.subarray(prefix.length), expected)
    res.setHeader('Connection', 'close')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'GET' || req.url !== '/password' || !valid || secret === undefined) {
      res.writeHead(403).end()
      return
    }
    const body = secret
    secret = undefined
    server.close()
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(body, 'utf8')
  })
  const close = () => {
    secret = undefined
    server.close()
    server.closeAllConnections()
  }
  const closed = new Promise<void>((resolve) => server.once('close', () => {
    clearTimeout(timer)
    resolve()
  }))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  timer = setTimeout(close, timeoutMs)
  timer.unref()
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') {
    close()
    throw new Error('无法启动本地 SSH 密码票据服务。')
  }
  return { url: `http://127.0.0.1:${address.port}/password`, token, close, closed }
}

const POSIX_HELPER = [
  '#!/bin/sh',
  'test -z "${SSH_ASKPASS_PROMPT:-}" || exit 1',
  'exec curl -q --noproxy "*" --max-time 5 --fail --silent --config - "$SFTP_ASKPASS_URL" <<EOF',
  'header = "Authorization: Bearer $SFTP_ASKPASS_TOKEN"',
  'EOF',
  ''
].join('\n')

export async function startSshAskpass(password: string, windowsHelper?: string) {
  if (windowsHelper) {
    await access(windowsHelper).catch(() => {
      throw new Error('找不到 Windows SSH 密码助手，请重新构建或安装 SFTP Bridge。')
    })
    const ticket = await createAskpassTicket(password)
    return { ...ticket, file: windowsHelper, disposed: ticket.closed }
  }

  const directory = await mkdtemp(join(tmpdir(), 'sftp-bridge-askpass-'))
  const file = join(directory, 'askpass.sh')
  const clean = async () => {
    await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rmdir(directory)
  }
  try {
    await writeFile(file, POSIX_HELPER, { flag: 'wx', mode: 0o700 })
    const ticket = await createAskpassTicket(password)
    return { ...ticket, file, disposed: ticket.closed.then(clean) }
  } catch (error) {
    await clean()
    throw error
  }
}
