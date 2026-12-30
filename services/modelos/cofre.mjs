import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'

export function createVault(keyFile, url) {
  async function exchange(method, body) {
    return new Promise((resolve, reject) => {
      const req = request(url, {
        method,
        headers: { Host: 'localhost', 'X-AI-Lab': '1', 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000)
      }, async res => {
        try {
          if (res.statusCode === 409) return resolve(null)
          if (res.statusCode !== 200) throw new Error()
          let size = 0
          const chunks = []
          for await (const chunk of res) {
            size += chunk.length
            if (size > 270 * 1024) throw new Error()
            chunks.push(chunk)
          }
          resolve(JSON.parse(Buffer.concat(chunks)))
        } catch (error) {
          reject(error)
        }
      })
      req.on('error', reject)
      req.end(body)
    })
  }

  return {
    async load() {
      if (!keyFile || !url) throw new Error()
      const secret = await readFile(keyFile)
      if (secret.length === 0) throw new Error()
      const key = createHash('sha256').update(secret).digest()
      const snapshot = await exchange('GET')
      const { version, block } = snapshot
      if (!Number.isSafeInteger(version) || version < 0) throw new Error()
      if (version === 0 && block === '') return { version, key, entries: [], hidden: [] }
      if (version === 0 || typeof block !== 'string') throw new Error()
      const packed = Buffer.from(block, 'base64')
      const cipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12))
      cipher.setAuthTag(packed.subarray(12, 28))
      const saved = JSON.parse(Buffer.concat([cipher.update(packed.subarray(28)), cipher.final()]))
      const { entries, hidden } = Array.isArray(saved) ? { entries: saved, hidden: [] } : saved
      if (!Array.isArray(entries) || !Array.isArray(hidden)) throw new Error()
      return { version, key, entries, hidden }
    },
    async save({ version, key, entries, hidden }) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(hidden.length ? { entries, hidden } : entries)), cipher.final()])
      const block = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64')
      if (block.length > 256 * 1024) return 'full'
      return await exchange('PUT', JSON.stringify({ version, block })) ? 'saved' : 'conflict'
    }
  }
}
