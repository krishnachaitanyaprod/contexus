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

// The exception is for the id and nothing beside it. Each of these is a time that is not one (a month 13, an hour 25, a
// day 32, a year 2103) and passes the card check: masked. A token, a card or an address written after or beside a kept
// id is masked as it is anywhere else, and as it was when the time before it was masked.
test('the exception does not reach past the id: other digits, and a secret written after it, are masked', () => {
  for (const v of ['20231326091003_Outbox', '20231026251006_Outbox', '20231032091008_Outbox', '21031026091009_Outbox', '20231026091055__Outbox'])
    assert.ok(redact.value(v).includes(Mark), v);
  const kept = '20231026091055_', time = '20231026091055';
  for (const [v, shown] of [
    [kept + 'ghp_16C7e42F292c6912E7710c838347Ae178B4a', time + Mark],
    [kept + 'sk_' + 'live_' + 'Fake0Test1Data2Only3Xxxx', time + Mark],
    ['20231026091054_ghp_16C7e42F292c6912E7710c838347Ae178B4a', '20231026091054' + Mark],
    [kept + 'Outbox paid with 4111 1111 1111 1111', kept + 'Outbox paid with ' + Mark],
    [kept + 'outbox_4111111111111111', kept + 'outbox_' + Mark],
    [kept + 'Outbox by jane.doe@example.com', kept + 'Outbox by ' + Mark],
    [kept + 'Outbox Password=hunter2hunter2', kept + 'Outbox Password=' + Mark],
    [kept + 'AddOrderPaymentMethodIdColumnToOrdersAndBuyers', kept + 'AddOrderPaymentMethodIdColumnToOrdersAndBuyers'],
  ]) assert.equal(redact.value(v), shown, v);
});
