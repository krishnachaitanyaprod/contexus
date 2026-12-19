type Subject = { type: string; id: string };

// The action a request needs, by its method.
export function actionForMethod(method: 'GET' | 'DELETE' | 'POST'): string {
  if (method === 'DELETE') return 'team.manage';
  if (method === 'GET') return 'team.read';
  return 'team.write';
}

// Records that a check was asked: not a check itself.
export function recordAuthorizationAsked(action: string) {
  return action.length;
}

export async function can(actor: Subject, action: string, target: Subject): Promise<boolean> {
  recordAuthorizationAsked(action);
  return actor.id !== '' && target.id !== '' && action !== '';
}
