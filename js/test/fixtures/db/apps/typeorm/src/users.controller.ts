import { Controller, Delete, Param } from '@nestjs/common';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly service: UsersService) {}

  @Delete(':id')
  remove(@Param('id') id: string) { return this.service.remove(+id); }
}
