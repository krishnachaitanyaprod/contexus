import { Repo, Mailer } from './store';
import { price } from './price';
export class OrderService {
  constructor(private repo: Repo, private mailer: Mailer) {}
  place(id: string) { this.repo.save(id); this.mailer.send(id); return price(1); }
  read(id: string) { return this.repo.find(id); }
}
export function seed() { return warm(); }
export function warm() { return 1; }
export function reset() { return 0; }
