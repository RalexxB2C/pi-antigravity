/**
 * Type surface for `scripts/fs-json.mjs`, the plain-JS helper the capture and
 * probe scripts share. The helper stays JS because it runs before any build
 * step, so the declaration is what lets `tsconfig.scripts.json` check its
 * consumers instead of failing with TS7016.
 */
export function authPath(): string;
export function readJson(path: string): any;
export function writeJson(path: string, value: unknown): void;
export function scriptDir(metaUrl: string): string;
