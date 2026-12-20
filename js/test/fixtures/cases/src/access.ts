import knex from 'knex';
const db = knex({ client: 'pg' });

export enum Permission { AlbumRead = 'album.read', AlbumShare = 'album.share', AssetDelete = 'asset.delete' }
type AccessRequest = { permission: Permission; ids: string[] };

export const requireAccess = async (request: AccessRequest) => {
  const allowed = await checkAccess(request);
  if (allowed.length !== request.ids.length) throw new Error('no access');
};

const checkAccess = async ({ permission, ids }: AccessRequest) => checkOther({ permission, ids });

const checkOther = async (request: AccessRequest) => {
  const { permission, ids } = request;
  switch (permission) {
    case Permission.AlbumRead:
    case Permission.AlbumShare: {
      return await ownedAlbums(ids);
    }
    case Permission.AssetDelete: {
      return await partnerAssets(ids);
    }
    default:
      return await publicLinks(ids);
  }
};

const ownedAlbums = (ids: string[]) => db('albums').whereIn('id', ids);
const partnerAssets = (ids: string[]) => db('partners').whereIn('id', ids);
const publicLinks = (ids: string[]) => db('shared_links').whereIn('id', ids);
