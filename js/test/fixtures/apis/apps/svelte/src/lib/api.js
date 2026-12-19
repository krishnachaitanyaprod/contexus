const base = 'https://api.example.com/api';

async function send({ method, path, data }) {
	const opts = { method, headers: {} };
	if (data) opts.body = JSON.stringify(data);
	const res = await fetch(`${base}/${path}`, opts);
	return res.json();
}

export function post(path, data) {
	return send({ method: 'POST', path, data });
}

export function get(path) {
	return send({ method: 'GET', path });
}

export function del(path) {
	return send({ method: 'DELETE', path });
}
