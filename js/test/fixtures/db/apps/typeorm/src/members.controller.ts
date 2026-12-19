import { Controller, Delete, Param } from '@nestjs/common';
import { MemberEntity, WorkspaceOrmManager } from './workspace-orm';

@Controller('members')
export class MembersController {
  constructor(private readonly orm: WorkspaceOrmManager) {}

  @Delete(':id')
  async remove(@Param('id') id: string) {
    const members = this.orm.getRepositoryForWorkspace<MemberEntity>('workspaceMember');
    await members.delete({ id: +id });
  }
}
