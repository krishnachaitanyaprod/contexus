import ky from 'ky';
import superagent from 'superagent';

export const pingInventory = () => ky.post('https://inventory.internal/api/ping');
export const loadStock = (sku) => superagent.get(`https://inventory.internal/api/stock/${sku}`);
