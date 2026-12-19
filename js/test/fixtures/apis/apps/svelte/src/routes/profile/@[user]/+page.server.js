import { error } from '@sveltejs/kit';
import * as api from '$lib/api.js';

export async function load({ params }) {
	return { articles: await api.get(`articles?author=${params.user}`) };
}

export const actions = {
	toggleFollow: async ({ locals, params }) => {
		if (!locals.user) error(401);
		await api.post(`profiles/${params.user}/follow`);
	}
};
