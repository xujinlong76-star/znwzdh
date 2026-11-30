/**
 * 后端 ESLint 配置（方案 P1-8；W1-03 扩到 @navhub/core）。
 *
 * 与 `apps/api` 同款三规则：只锁「空 catch / 未用变量 / 裸 console」，
 * 规则意图与升 error 的原因见 `apps/api/eslint.config.mjs` 文件头。
 */
import tseslint from 'typescript-eslint'

export default [
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaVersion: 2023, sourceType: 'module' },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 与 apps/api 同口径：warn/error/info 是正常日志，调试残留的 console.log 判错。
      'no-console': ['error', { allow: ['warn', 'error', 'info'] }],
    },
  },
]
