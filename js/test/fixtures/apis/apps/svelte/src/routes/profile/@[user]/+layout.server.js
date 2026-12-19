import * as api from '$lib/api.js';

export async function load({ params }) {
	return { profile: await api.get(`profiles/${params.user}`) };
}
