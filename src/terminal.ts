// readline redraws a line in several writes, so the cursor flashes at column 0. Send them as one.
// Call after createInterface: its own 'data' listener must sit between these two.
export function batchRedraws(input: NodeJS.ReadableStream, output: NodeJS.WritableStream & { cork(): void; uncork(): void }) {
  input.prependListener('data', chunk => {
    // Ctrl+C and Ctrl+D can exit inside readline's handler, which would drop corked output.
    if (!/[\x03\x04]/.test(String(chunk))) output.cork()
  })
  input.on('data', () => output.uncork())
}

// A paste arrives as one readline event per line. Join lines that land close together into one message.
export function createLineJoiner(onMessage: (text: string) => void, delayMs = 30) {
  let lines: string[] = []
  let timer: NodeJS.Timeout | undefined
  return (line: string) => {
    lines.push(line)
    clearTimeout(timer)
    timer = setTimeout(() => {
      const text = lines.join('\n')
      lines = []
      if (text.trim()) onMessage(text)
    }, delayMs)
  }
}
