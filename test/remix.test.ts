import { expect, test } from 'vitest';
import { flatRoute } from '../src/facts/remix.js';

test('the name of a route file is an address', () => {
  const all: Array<[string, string | undefined]> = [
    ['app/routes/_index.tsx', '/'],
    ['app/routes/users.$id.tsx', '/users/{}'],
    ['app/routes/users.$id/route.tsx', '/users/{}'],
    ['app/routes/users.$id/form.tsx', undefined],
    ['app/routes/_auth.login.tsx', '/login'],
    ['app/routes/users_.$id.edit.tsx', '/users/{}/edit'],
    ['app/routes/files.$.ts', '/files/{*}'],
    ['app/routes/sitemap[.]xml.ts', '/sitemap.xml'],
    ['app/root.tsx', undefined],
  ];
  for (const [file, address] of all) expect(flatRoute(file), file).toBe(address);
});
