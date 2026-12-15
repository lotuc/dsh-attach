import assert from 'node:assert/strict';
import test from 'node:test';

import { accent, panelBg, setTheme } from '../lib/client/theme.js';

test('light is the default and uses dark foreground colours', () => {
  assert.equal(setTheme('light'), 'light');
  assert.match(accent('x'), /38;5;25m/);
  assert.match(panelBg('x'), /48;5;254m/);
});

test('dark can be selected explicitly', () => {
  assert.equal(setTheme('dark'), 'dark');
  assert.match(accent('x'), /38;5;111m/);
  assert.match(panelBg('x'), /48;5;235m/);
  setTheme('light');
});
