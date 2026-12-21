import { Repo } from '../src/store';

it('replaces find and leaves save', () => {
  const repo = new Repo();
  jest.spyOn(repo, 'find').mockReturnValue(['x']);
  repo.find('1');
  repo.save('1');
});
