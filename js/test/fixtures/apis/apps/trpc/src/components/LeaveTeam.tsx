'use client';
import { leaveTeam } from '../app/teams/actions';

export function LeaveTeam({ id }: { id: string }) {
  return <form action={() => leaveTeam(id)}><button>Leave</button></form>;
}
