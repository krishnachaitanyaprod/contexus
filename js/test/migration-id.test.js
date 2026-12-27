// The id of a database migration starts with the time it was made (20231026091055_Outbox). One such time in ten passes
// the check that card numbers pass, and the id was then shown as [masked]_Outbox and sorted after every other migration.
// It is kept when it is written as such an id; digits that are not are masked as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as redact from '../dist/redact.js';

const Mark = '[masked]';

test('a migration id whose time passes the card check is kept, in a value, a name and a path', () => {
  for (const id of ['20231026091055_Outbox', 'Migrations/20231026091055_Outbox.Designer.cs', 'migration 20231026091055_AddOrders applied']) {
    assert.equal(redact.value(id), id);
    assert.equal(redact.inName(id), id);
  }
});

test('digits that are not the front of a migration id are masked as before', () => {
  for (const v of ['20231026091055', '20231026091055-Outbox', '20231026091055_7', '2023 1026 0910 55_Outbox', '4111111111111111_Visa', '30569309025904_Diners', '4111 1111 1111 1111']) {
    assert.ok(redact.value(v).includes(Mark), v);
    assert.ok(redact.inName(v).includes(Mark), v);
  }
});
