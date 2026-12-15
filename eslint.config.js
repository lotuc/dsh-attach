import globals from 'globals';

const rules = {
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
};

export default [
  {
    ignores: ['plugins/session-organizer/client.js'],
  },
  {
    files: ['lib/**/*.js', 'bin/**/*.js', 'scripts/**/*.mjs', 'test/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules,
  },
  {
    files: [
      'plugins/session-organizer/**/*.js',
      'plugins/session-organizer/**/*.jsx',
      'plugins/session-organizer/**/*.mjs',
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    rules,
  },
  {
    files: [
      'plugins/session-organizer/index.js',
      'plugins/session-organizer/scripts/**/*.mjs',
      'plugins/session-organizer/src/shared/**/*.js',
      'plugins/session-organizer/test/**/*.js',
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    files: [
      'plugins/session-organizer/src/client/**/*.js',
      'plugins/session-organizer/src/client/**/*.jsx',
    ],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
];
