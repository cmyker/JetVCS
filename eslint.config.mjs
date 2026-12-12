import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['.vscode-test/**', 'coverage/**'] },
    js.configs.recommended,
    {
        files: ['**/*.{js,cjs,mjs}'],
        languageOptions: { ecmaVersion: 2023 },
        linterOptions: { reportUnusedDisableDirectives: 'error' },
        rules: {
            'eqeqeq': ['error', 'always', { null: 'ignore' }],
            'no-throw-literal': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }]
        }
    },
    { files: ['lib/*.js', 'test/*.js', 'scripts/*.cjs'], languageOptions: { sourceType: 'commonjs', globals: globals.node } },
    {
        files: ['media/*.js'],
        languageOptions: { sourceType: 'script', globals: { ...globals.browser, acquireVsCodeApi: 'readonly', module: 'readonly' } }
    }
];
