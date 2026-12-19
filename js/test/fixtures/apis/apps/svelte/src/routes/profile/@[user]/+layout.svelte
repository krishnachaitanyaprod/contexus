<script>
	import { enhance } from '$app/forms';
	export let data;
</script>

<form
	method="POST"
	action="/profile/@{data.profile.username}?/toggleFollow"
	use:enhance={() => {
		return ({ update }) => update();
	}}
>
	<button>Follow</button>
</form>
<slot />
