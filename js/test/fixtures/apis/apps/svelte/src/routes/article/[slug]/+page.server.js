import { error } from '@sveltejs/kit';
import * as api from '$lib/api.js';

export const actions = {
	createComment: async ({ params, request }) => {
		const data = await request.formData();
		await api.post(`articles/${params.slug}/comments`, { body: data.get('comment') });
	},
	deleteArticle: async ({ locals, params }) => {
		if (!locals.user) error(401);
		await api.del(`articles/${params.slug}`);
	}
};
