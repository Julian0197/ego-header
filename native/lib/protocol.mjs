import { Buffer } from 'node:buffer'

/**
 * Chrome Native Messaging 4-byte little-endian length-prefixed JSON framing
 */
export function encodeNativeMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32LE(payload.length, 0)
  return Buffer.concat([header, payload])
}

export function writeNativeMessage(stream, obj) {
  return stream.write(encodeNativeMessage(obj))
}

export function createNativeMessageReader(stream, onMessage, onEnd) {
  let buf = Buffer.alloc(0)
  stream.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0)
      if (len > 10 * 1024 * 1024) {
        buf = Buffer.alloc(0)
        return
      }
      if (buf.length < 4 + len) break
      const raw = buf.subarray(4, 4 + len).toString('utf8')
      buf = buf.subarray(4 + len)
      try {
        onMessage(JSON.parse(raw))
      } catch {
        // ignore malformed frame
      }
    }
  })
  stream.on('end', () => onEnd?.())
  stream.on('close', () => onEnd?.())
}

/**
 * Simple NDJSON line reader for local Unix socket IPC
 */
export function attachJsonLineReader(socket, onMessage) {
  let pending = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    pending += chunk
    let idx = pending.indexOf('\n')
    while (idx !== -1) {
      const line = pending.slice(0, idx).trim()
      pending = pending.slice(idx + 1)
      if (line) {
        try {
          onMessage(JSON.parse(line))
        } catch {
          // ignore malformed line
        }
      }
      idx = pending.indexOf('\n')
    }
  })
}

export function writeJsonLine(socket, obj) {
  if (!socket.destroyed && socket.writable) {
    socket.write(`${JSON.stringify(obj)}\n`)
  }
}
