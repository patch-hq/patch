// Vite 5 does not list `node:sqlite` among Node's built-ins and strips the
// prefix, so tests reach it through this alias.
export const { DatabaseSync } = process.getBuiltinModule(
  'node:sqlite',
) as typeof import('node:sqlite');
