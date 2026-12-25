import { defineConfig } from 'vitest/config'

// envDir: false keeps Vite from reading the bot tokens in .env.
export default defineConfig({ envDir: false, test: { include: ['test/**/*.test.ts'] } })
