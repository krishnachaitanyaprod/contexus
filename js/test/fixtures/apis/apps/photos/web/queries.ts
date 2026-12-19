import { deletePhotos } from '../sdk/client';

const asMutation = <A extends unknown[], R>(fn: (...args: A) => Promise<R>, options: object) => ({ fn, options });

export const deletePhotosMutation = () => asMutation(deletePhotos, { meta: { error: { toast: 'failed' } } });
