import { Controller, Delete, Param } from '@nestjs/common';
import { AppConfigService } from './app-config.service';

@Controller('stickers')
export class StickersController {
  constructor(private readonly config: AppConfigService) {}

  @Delete(':id')
  remove(@Param('id') id: string) {
    return { id, archive: this.config.get('STICKER_ARCHIVE_BUCKET') };
  }
}
