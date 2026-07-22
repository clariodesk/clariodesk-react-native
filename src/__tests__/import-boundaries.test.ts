import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The core engine must NEVER import the prebuilt UI layer (`src/ui/**`). Keeping
 * that dependency direction one-way (ui → core, never core → ui) is what makes
 * promoting the UI into a separate package a folder move rather than a refactor.
 * This is the CI guard for that boundary —
 * it runs in plain jest alongside the unit suites, so no extra lint infra is
 * needed yet.
 */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

// Matches an import specifier whose path has a `ui` segment: `ui`, `./ui`,
// `../ui/foo`, etc. — but not incidental substrings like `building`.
const UI_SEGMENT = /(^|\/)ui(\/|$)/;
const IMPORT_FROM = /\bfrom\s+['"]([^'"]+)['"]/g;

describe('module boundaries', () => {
  it('core/** never imports the ui/ layer', () => {
    const coreDir = join(__dirname, '..', 'core');
    const offenders: string[] = [];
    for (const file of walk(coreDir)) {
      const src = readFileSync(file, 'utf8');
      for (const match of src.matchAll(IMPORT_FROM)) {
        const spec = match[1]!;
        if (UI_SEGMENT.test(spec)) offenders.push(`${file} → ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
