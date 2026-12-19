const base = window.location.origin;

const request = async (endpoint, options) => {
  const { method = 'GET', area = 'content' } = options || {};
  const response = await fetch(`${base}/blog/api/${area}${endpoint}`, { method });
  return response.json();
};

export const delAdmin = (endpoint, options) => request(endpoint, { area: 'admin', method: 'DELETE', ...options });

export const deletePost = (id) => delAdmin(`/posts/${id}`, {});
