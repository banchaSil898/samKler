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
