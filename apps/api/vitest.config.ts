import { defineConfig } from 'vitest/config'
// One shared test database, so test files run one after another.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 30_000 } })
