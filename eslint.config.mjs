import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';

export default [
    { ignores: ['dist/**', '.vscode-test/**', 'coverage/**'] },
    js.configs.recommended,
    ...ts.configs.recommended.map(config => ({ ...config, files: ['src/**/*.ts'] })),
    {
        files: ['**/*.{js,cjs,mjs,ts}'],
        languageOptions: { ecmaVersion: 2023 },
        linterOptions: { reportUnusedDisableDirectives: 'error' },
        rules: {
            'eqeqeq': ['error', 'always', { null: 'ignore' }],
            'no-throw-literal': 'error',
            'no-var': 'error',
            'prefer-const': 'error'
        }
    },
    {
        files: ['**/*.{js,cjs,mjs}'],
        rules: {
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }]
        }
    },
    {
        files: ['src/**/*.ts'],
        rules: {
            'no-empty': ['error', { allowEmptyCatch: true }],
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }]
        }
    },
    { files: ['test/*.js', 'scripts/*.cjs'], languageOptions: { sourceType: 'commonjs', globals: globals.node } },
    { files: ['src/media/*.ts'], languageOptions: { sourceType: 'script', globals: globals.browser } }
];
