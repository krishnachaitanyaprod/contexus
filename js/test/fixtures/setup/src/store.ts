export class Repo {
  find(id: string) { return rows(id); }
  save(id: string) { return audit(id); }
}
export function rows(id: string) { return [id]; }
export function audit(id: string) { return id.length; }
export class Mailer {
  send(to: string) { return format(to); }
}
export function format(to: string) { return `<${to}>`; }
