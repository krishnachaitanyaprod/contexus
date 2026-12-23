// Small checks of the core's own helpers that the C# suite held before the .NET tool became a reader alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const history = await import(pathToFileURL(join(here, '..', 'dist', 'history.js')).href);
const names = await import(pathToFileURL(join(here, '..', 'dist', 'names.js')).href);

test('a commit subject is given without where it was merged from, and with numbers of people masked', () => {
  assert.equal(history.subjectOf("Merge branch 'main' of github.com:someone/repo"), "Merge branch 'main'");
  assert.equal(history.subjectOf('Call +1 (415) 555-0123 about card 4111 1111 1111 1111'), 'Call [masked] about card [masked]');
});

test('what a .NET method takes is said the same way from its id and from what a person types', () => {
  assert.equal(names.taking('dotnet:method:P/N.C.Edit(System.Nullable{System.Int32},Shop.Models.CatalogItem)'), '(Nullable<Int32>, CatalogItem)');
  assert.equal(names.params('(int?, string)'), names.params('(System.Nullable{System.Int32},System.String)'));
});
