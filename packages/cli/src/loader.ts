import { statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { type DefinedReflex, isDefinedReflex } from '@reflex/runtime';
import { distFile } from './env.ts';

let registered = false;

/**
 * Scripts import `@aadharsh21/reflex/runtime`, but they live in the user's repo where that
 * package is not installed. A synchronous resolve hook points the import at the runtime bundle
 * shipped with the plugin, so scripts run with no install step. Node strips TypeScript types
 * itself (ADR 0002).
 */
export function registerRuntimeAlias(
  runtimeFile = distFile('runtime.mjs'),
  kitFile = distFile('kit.mjs'),
): void {
  if (registered) return;
  registered = true;
  const url = pathToFileURL(runtimeFile).href;
  const kit = pathToFileURL(kitFile).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@aadharsh21/reflex/runtime' || specifier === '@aadharsh21/reflex') {
        return { url, format: 'module', shortCircuit: true };
      }
      if (specifier === '@aadharsh21/reflex/kit')
        return { url: kit, format: 'module', shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
}

export async function loadScript(file: string): Promise<DefinedReflex> {
  registerRuntimeAlias();
  const url = `${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`;
  const mod = (await import(url)) as { default?: unknown };
  if (!isDefinedReflex(mod.default)) {
    throw new Error(`${file} must \`export default defineReflex({...})\``);
  }
  return mod.default;
}
