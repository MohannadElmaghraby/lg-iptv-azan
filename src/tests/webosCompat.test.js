import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '..');

function collectFiles(dir, exts) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.name === 'tests' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe('LG webOS 4.0 (Chromium 53) Static Compatibility Guard', () => {
  it('contains no unsupported Chromium 53 CSS properties in src/**/*.css', () => {
    const cssFiles = collectFiles(SRC_ROOT, ['.css']);
    expect(cssFiles.length).toBeGreaterThan(0);

    const forbiddenCss = [
      { name: 'display: grid', re: /display\s*:\s*grid\b/i },
      { name: 'flex/grid gap', re: /(?:^|[{;\s])(?:row-|column-)?gap\s*:/i },
      { name: 'aspect-ratio', re: /\baspect-ratio\s*:/i },
      { name: 'inset shorthand', re: /(?:^|[{;\s])inset\s*:/i },
      { name: 'clamp()', re: /\bclamp\s*\(/i },
      { name: ':focus-visible', re: /:focus-visible\b/i },
    ];

    const violations = [];
    for (const file of cssFiles) {
      const text = fs.readFileSync(file, 'utf8');
      // Strip block comments before scanning
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '');
      const rel = path.relative(SRC_ROOT, file);
      for (const rule of forbiddenCss) {
        if (rule.re.test(stripped)) {
          violations.push(`${rel}: forbidden CSS "${rule.name}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('contains no unsupported Chromium 53 runtime APIs or speechSynthesis in src/**/*.{js,jsx}', () => {
    const jsFiles = collectFiles(SRC_ROOT, ['.js', '.jsx']);
    expect(jsFiles.length).toBeGreaterThan(0);

    const forbiddenJs = [
      { name: 'window.speechSynthesis', re: /\bspeechSynthesis\b/ },
      { name: 'String.prototype.replaceAll', re: /\.replaceAll\s*\(/ },
      { name: 'Array.prototype.at', re: /\.at\s*\(\s*-?\d/ },
      { name: 'Object.fromEntries', re: /\bObject\.fromEntries\b/ },
    ];

    const violations = [];
    for (const file of jsFiles) {
      const text = fs.readFileSync(file, 'utf8');
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const rel = path.relative(SRC_ROOT, file);
      for (const rule of forbiddenJs) {
        if (rule.name === 'window.speechSynthesis' && rel === path.join('utils', 'kidsGreeting.js')) {
          continue;
        }
        if (rule.re.test(stripped)) {
          violations.push(`${rel}: forbidden JS "${rule.name}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
