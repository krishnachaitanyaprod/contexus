import $ from 'jquery';

const apiRoot = window.config.apiRoot;

function addRoot(options) {
  options.url = apiRoot + options.url;
}

export default function request(original) {
  const options = { ...original };
  addRoot(options);
  return $.ajax({ dataType: 'json', ...options });
}
