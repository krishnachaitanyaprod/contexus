import { fail } from '@sveltejs/kit';
import * as api from '$lib/api.js';

export const actions = {
	default: async ({ request }) => {
		const data = await request.formData();
		const body = await api.post('users/login', { user: { email: data.get('email') } });
		if (body.errors) return fail(401, body);
		return { ok: true };
	}
};
