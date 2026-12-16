import { defineConfig } from 'vitest/config'

try {
  process.loadEnvFile('.env')
} catch {
  /* .env é opcional — a integração usa DATABASE_URL_TEST */
}

export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.DATABASE_URL_TEST || '',
    },
  },
})
