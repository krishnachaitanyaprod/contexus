import $ from 'jquery';
import request from './ajax';

export function reserve(id) {
  return request({ url: `/stock/${id}/reserve`, method: 'POST' });
}

export function levels() {
  return $.getJSON('/stock/levels');
}

export function remove(id) {
  return $.ajax(`/stock/${id}`, { type: 'DELETE' });
}
